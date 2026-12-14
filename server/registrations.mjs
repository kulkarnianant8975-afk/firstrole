// Who has signed up. Every student sign-in is recorded with the Google name and
// email; staff can list them, and once an hour the worker emails staff the
// students who joined since the last email. Sending needs the same Resend key
// and sending address as job alerts; until then new students simply wait in
// the list and go out in the first email after it is set up.

import { POLICY_VERSION } from "./legal.mjs";

const escape = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const MAX_PER_EMAIL = 200;

export function adminEmails(env) {
  return String(env.FIRSTROLE_ADMIN_EMAILS || env.FIRSTROLE_STAFF_EMAILS || "")
    .split(",").map((value) => value.trim().toLowerCase()).filter((value) => /^[^@\s]+@[^@\s]+$/.test(value));
}

export function registrationNoticesConfigured(env) {
  return Boolean(env.RESEND_API_KEY && env.FIRSTROLE_ALERT_FROM && adminEmails(env).length);
}

// Returns true the first time this student is seen.
export async function recordStudent(db, { owner, email, name }, now = Date.now()) {
  if (!owner) return false;
  const known = await db.prepare("SELECT owner FROM students WHERE owner=?").bind(owner).first();
  await db.prepare(`INSERT INTO students (owner, email, name, first_seen, last_seen, visits) VALUES (?, ?, ?, ?, ?, 1)
    ON CONFLICT(owner) DO UPDATE SET email=excluded.email, name=excluded.name, last_seen=excluded.last_seen, visits=visits+1`)
    .bind(owner, String(email || "").toLowerCase().slice(0, 200), String(name || email || "Student").slice(0, 80), now, now).run();
  return !known;
}

export async function listStudents(db) {
  const rows = (await db.prepare(`SELECT s.owner, s.email, s.name, s.first_seen, s.last_seen, s.visits, s.accepted_version, s.accepted_at, p.payload,
      (SELECT COUNT(*) FROM applications a WHERE a.owner=s.owner) AS tracked,
      (SELECT COUNT(*) FROM applications a WHERE a.owner=s.owner AND a.stage<>'saved') AS applied,
      EXISTS(SELECT 1 FROM resumes r WHERE r.owner=s.owner) AS resume
    FROM students s LEFT JOIN preferences p ON p.owner=s.owner ORDER BY s.first_seen DESC LIMIT 2000`).bind().all()).results;
  return rows.map((row) => {
    const prefs = row.payload ? JSON.parse(row.payload) : {};
    return {
      name: row.name,
      email: row.email,
      joinedAt: row.first_seen,
      lastSeenAt: row.last_seen,
      visits: row.visits,
      acceptedAt: row.accepted_version === POLICY_VERSION ? row.accepted_at : null,
      track: prefs.track || "",
      city: prefs.location || "",
      degree: prefs.degree || "",
      college: prefs.college || "",
      graduationYear: prefs.graduationYear || "",
      tracked: row.tracked,
      applied: row.applied,
      resume: Boolean(row.resume),
    };
  });
}

export async function sendRegistrationNotices(db, env, { now = Date.now() } = {}) {
  if (!registrationNoticesConfigured(env)) return { skipped: true };
  const fresh = (await db.prepare("SELECT owner, email, name, first_seen FROM students WHERE notified_at IS NULL ORDER BY first_seen LIMIT ?")
    .bind(MAX_PER_EMAIL).all()).results;
  if (!fresh.length) return { sent: 0 };
  const site = (env.FIRSTROLE_PUBLIC_ORIGIN || "https://firstrole.pioneersdma.in").replace(/\/$/, "");
  const when = (time) => new Date(time).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
  const count = `${fresh.length} new ${fresh.length === 1 ? "student" : "students"}`;
  const rows = fresh.map((s) => `<tr><td style="padding:10px 12px 10px 0;border-bottom:1px solid #e7ebe4"><b>${escape(s.name)}</b></td>
    <td style="padding:10px 12px 10px 0;border-bottom:1px solid #e7ebe4"><a href="mailto:${escape(s.email)}" style="color:#155e4d">${escape(s.email)}</a></td>
    <td style="padding:10px 0;border-bottom:1px solid #e7ebe4;color:#6b7a73;white-space:nowrap">${escape(when(s.first_seen))}</td></tr>`).join("");
  const html = `<div style="font-family:Arial,sans-serif;max-width:620px;margin:auto;color:#1f2a24">
    <p style="font-size:15px">${count} signed up on 1St-Role.</p>
    <table cellspacing="0" cellpadding="0" style="font-size:14px;width:100%"><tr style="text-align:left;color:#6b7a73;font-size:12px">
      <th style="padding-bottom:6px">Name</th><th style="padding-bottom:6px">Email</th><th style="padding-bottom:6px">Joined (IST)</th></tr>${rows}</table>
    <p style="margin-top:20px"><a href="${escape(site)}" style="color:#155e4d">Open the Students list in 1St-Role</a></p></div>`;
  const text = `${count} signed up on 1St-Role.\n\n` +
    fresh.map((s) => `${s.name} <${s.email}> — joined ${when(s.first_seen)}`).join("\n") + `\n\n${site}\n`;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.FIRSTROLE_ALERT_FROM, to: adminEmails(env), subject: `1St-Role: ${count}`, html, text }),
    signal: AbortSignal.timeout(15000),
  }).catch(() => null);
  if (!response?.ok) return { sent: 0, failed: fresh.length };
  for (const s of fresh) await db.prepare("UPDATE students SET notified_at=? WHERE owner=?").bind(now, s.owner).run();
  return { sent: fresh.length };
}
