// Daily job-alert emails. Once a day after 8:00 India time, each student who
// turned alerts on gets the new verified jobs that match their track and city.
// Sending needs a Resend key and a verified sending address; without them this
// does nothing. Every email carries a signed one-click unsubscribe link.
import { visible, trackFits } from "./policy.mjs";
import { hmacHex } from "./billing.mjs";

const IST = 330 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const SEND_AFTER_HOUR = 8;
const MAX_JOBS = 12;

export function alertsConfigured(env) {
  return Boolean(env.RESEND_API_KEY && env.FIRSTROLE_ALERT_FROM && env.FIRSTROLE_SESSION_SECRET);
}

const indiaDay = (now) => new Date(now + IST).toISOString().slice(0, 10);

export function matchesProfile(job, prefs) {
  if (!trackFits(job.track, prefs.track)) return false;
  const location = String(job.location || "").toLowerCase();
  if (/\bremote\b/.test(location)) return Boolean(prefs.remote) && job.indiaEligible === true;
  return !prefs.location || location.includes(String(prefs.location).toLowerCase());
}

// A job is announced to a student once. Its daily recheck refreshes checkedAt, so
// "checked since the last message" would announce the same jobs every day; instead
// each student keeps a list of the jobs already announced (short ids, newest last).
const TOLD_LIMIT = 300;
const shortId = (job) => String(job.id).slice(0, 16);
export function notYetAnnounced(jobs, prefs, told = []) {
  const known = new Set(told);
  return jobs.filter((job) => !known.has(shortId(job)) && matchesProfile(job, prefs));
}
export function withAnnounced(told = [], fresh = []) {
  return [...new Set([...told, ...fresh.map(shortId)])].slice(-TOLD_LIMIT);
}

export async function unsubscribeToken(env, owner) {
  return (await hmacHex(env.FIRSTROLE_SESSION_SECRET, "alerts-unsubscribe:" + owner)).slice(0, 32);
}

const escape = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function emailBody(jobs, unsubscribeUrl, siteUrl) {
  const rows = jobs.map((job) => `<tr><td style="padding:14px 0;border-bottom:1px solid #e7ebe4">
    <a href="${escape(siteUrl)}" style="color:#155e4d;font-weight:600;font-size:16px;text-decoration:none">${escape(job.title)}</a>
    <div style="color:#4b5b55;font-size:14px;margin-top:2px">${escape(job.company)} · ${escape(job.location)}</div>
    ${job.quote ? `<div style="color:#6b7a73;font-size:13px;font-style:italic;margin-top:4px">“${escape(job.quote)}”</div>` : ""}
  </td></tr>`).join("");
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#1f2a24">
    <p style="font-size:15px">${jobs.length} new fresher ${jobs.length === 1 ? "job matches" : "jobs match"} your profile today.</p>
    <table width="100%" cellspacing="0" cellpadding="0">${rows}</table>
    <p style="margin-top:20px"><a href="${escape(siteUrl)}" style="background:#155e4d;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Open 1St-Role</a></p>
    <p style="color:#8a958f;font-size:12px;margin-top:28px">You get this because you turned on daily alerts in 1St-Role.
      <a href="${escape(unsubscribeUrl)}" style="color:#8a958f">Stop these emails</a>.</p></div>`;
  const text = `${jobs.length} new fresher jobs match your profile today.\n\n` +
    jobs.map((job) => `${job.title} — ${job.company}, ${job.location}`).join("\n") +
    `\n\nOpen 1St-Role: ${siteUrl}\nStop these emails: ${unsubscribeUrl}\n`;
  return { html, text };
}

export async function sendDailyAlerts(db, env, { now = Date.now() } = {}) {
  if (!alertsConfigured(env)) return { skipped: true };
  if (new Date(now + IST).getUTCHours() < SEND_AFTER_HOUR) return { skipped: true, reason: "before 8:00 IST" };
  const today = indiaDay(now);
  const site = (env.FIRSTROLE_PUBLIC_ORIGIN || "https://firstrole.pioneersdma.in").replace(/\/$/, "");
  const jobs = (await db.prepare("SELECT status, payload FROM jobs WHERE status='verified' AND checked_at>=?")
    .bind(now - 7 * DAY).all()).results
    .map((row) => ({ ...JSON.parse(row.payload), status: row.status }))
    .filter((job) => visible(job, now));
  const counts = { students: 0, sent: 0, empty: 0, failed: 0 };
  for (const row of (await db.prepare("SELECT owner, payload FROM preferences").bind().all()).results) {
    const prefs = JSON.parse(row.payload);
    if (!prefs.alerts?.daily || !prefs.alertEmail || prefs.alertsLastSentDay === today) continue;
    counts.students++;
    const fresh = notYetAnnounced(jobs, prefs, prefs.alertsTold).slice(0, MAX_JOBS);
    let sentAt = prefs.alertsLastSentAt || null;
    let told = prefs.alertsTold || [];
    if (!fresh.length) counts.empty++;
    else {
      const token = await unsubscribeToken(env, row.owner);
      const unsubscribeUrl = `${site}/alerts/unsubscribe?u=${encodeURIComponent(row.owner)}&t=${token}`;
      const { html, text } = emailBody(fresh, unsubscribeUrl, site);
      try {
        const response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            from: env.FIRSTROLE_ALERT_FROM,
            to: [prefs.alertEmail],
            subject: `${fresh.length} new fresher ${fresh.length === 1 ? "job" : "jobs"} for you`,
            html,
            text,
            headers: { "List-Unsubscribe": `<${unsubscribeUrl}>` },
          }),
          signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) throw new Error(`Resend returned HTTP ${response.status}.`);
        counts.sent++;
        sentAt = now;
        told = withAnnounced(told, fresh);
      } catch {
        counts.failed++;
        continue;
      }
    }
    // Recorded on the stored row so a profile save in between is kept.
    await db.prepare(`UPDATE preferences SET payload=json_set(payload,'$.alertsLastSentDay',?,'$.alertsLastSentAt',?,'$.alertsTold',json(?))
      WHERE owner=?`).bind(today, sentAt, JSON.stringify(told), row.owner).run();
  }
  return counts;
}

export async function handleUnsubscribe(request, env) {
  const url = new URL(request.url);
  const owner = url.searchParams.get("u") || "";
  const page = (message) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>1St-Role alerts</title><body style="font-family:Arial,sans-serif;max-width:480px;margin:15vh auto;padding:0 16px;color:#1f2a24">
    <h1 style="font-size:22px">1St-Role alerts</h1><p>${message}</p></body>`,
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  if (!env.FIRSTROLE_SESSION_SECRET || !owner || url.searchParams.get("t") !== await unsubscribeToken(env, owner))
    return page("This link is not valid. You can turn alerts off in your 1St-Role profile.");
  await env.DB.prepare(`UPDATE preferences SET payload=json_set(payload,'$.alerts.daily',json('false')) WHERE owner=?`)
    .bind(owner).run();
  return page("Daily job alerts are off. You can turn them on again in your 1St-Role profile.");
}
