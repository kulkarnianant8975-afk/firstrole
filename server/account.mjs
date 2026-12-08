// A student's consent and their own data. Students must accept the current
// Terms and Privacy Policy before anything else; they can download everything
// stored about them and delete their account, which removes it from the live
// database at once (backups roll off within BACKUP_DAYS).
import { POLICY_VERSION } from "./legal.mjs";

// Every table that holds a student's data, keyed by the Google owner id.
const OWNER_TABLES = ["saved", "referrals", "preferences", "applications", "resumes", "subscriptions", "notifications",
  "push_subscriptions", "students"];

const err = (message, status = 400) => Object.assign(new Error(message), { status });
const json = (data, init = {}) => Response.json(data, { ...init, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...init.headers } });

export async function consentFor(db, owner) {
  const row = await db.prepare("SELECT accepted_version, accepted_at FROM students WHERE owner=?").bind(owner).first();
  return {
    version: POLICY_VERSION,
    acceptedVersion: row?.accepted_version || null,
    acceptedAt: row?.accepted_at || null,
    accepted: row?.accepted_version === POLICY_VERSION,
  };
}

async function exportData(db, owner) {
  const rows = async (sql) => (await db.prepare(sql).bind(owner).all()).results;
  const student = await db.prepare("SELECT email, name, first_seen, last_seen, visits, accepted_version, accepted_at, notify FROM students WHERE owner=?")
    .bind(owner).first();
  const profile = await db.prepare("SELECT payload, updated_at FROM preferences WHERE owner=?").bind(owner).first();
  const resume = await db.prepare("SELECT file_name, size, uploaded_at FROM resumes WHERE owner=?").bind(owner).first();
  return {
    exportedAt: new Date().toISOString(),
    account: student && {
      name: student.name,
      email: student.email,
      firstSignIn: new Date(student.first_seen).toISOString(),
      lastSignIn: new Date(student.last_seen).toISOString(),
      visits: student.visits,
      acceptedPolicyVersion: student.accepted_version,
      acceptedAt: student.accepted_at ? new Date(student.accepted_at).toISOString() : null,
    },
    profile: profile ? JSON.parse(profile.payload) : null,
    resume: resume ? { fileName: resume.file_name, size: resume.size, uploadedAt: new Date(resume.uploaded_at).toISOString(),
      note: "Download the file itself from your FirstRole profile." } : null,
    applications: (await rows("SELECT job_id, stage, updated_at, payload FROM applications WHERE owner=? ORDER BY updated_at DESC"))
      .map((row) => ({ jobId: row.job_id, stage: row.stage, updatedAt: new Date(row.updated_at).toISOString(), ...JSON.parse(row.payload) })),
    savedJobs: (await rows("SELECT job_id, created_at FROM saved WHERE owner=?"))
      .map((row) => ({ jobId: row.job_id, savedAt: new Date(row.created_at).toISOString() })),
    peopleSearches: (await rows("SELECT created_at, payload FROM referrals WHERE owner=? ORDER BY created_at DESC"))
      .map((row) => ({ at: new Date(row.created_at).toISOString(), ...JSON.parse(row.payload) })),
    notifications: (await rows("SELECT kind, title, body, link, created_at, read_at FROM notifications WHERE owner=? ORDER BY created_at DESC"))
      .map((row) => ({ kind: row.kind, title: row.title, body: row.body, link: row.link,
        at: new Date(row.created_at).toISOString(), read: row.read_at != null })),
    notificationSettings: student?.notify ? JSON.parse(student.notify) : null,
    browserNotificationDevices: (await rows("SELECT COUNT(*) AS n FROM push_subscriptions WHERE owner=?"))[0].n,
    subscriptions: (await rows("SELECT status, paid_until, created_at FROM subscriptions WHERE owner=?"))
      .map((row) => ({ status: row.status, paidUntil: row.paid_until ? new Date(row.paid_until).toISOString() : null,
        startedAt: new Date(row.created_at).toISOString() })),
  };
}

export async function deleteAccount(db, owner) {
  const removed = {};
  for (const table of OWNER_TABLES)
    removed[table] = (await db.prepare(`DELETE FROM ${table} WHERE owner=?`).bind(owner).run()).meta?.changes ?? 0;
  return removed;
}

// Routes: POST /api/consent, GET /api/account/export, POST /api/account/delete.
// cancelBilling stops a renewing Razorpay subscription before the account goes.
export async function handleAccount(request, env, { db, owner, path, cancelBilling }) {
  if (path === "/api/consent" && request.method === "POST") {
    const body = await request.json();
    if (body.version !== POLICY_VERSION) throw err("The policy changed. Reload the page and read the new version.", 409);
    if (body.adult !== true || body.agree !== true)
      throw err("Confirm that you are 18 or older and agree to the Terms and Privacy Policy.");
    const now = Date.now();
    const done = await db.prepare("UPDATE students SET accepted_version=?, accepted_at=? WHERE owner=?")
      .bind(POLICY_VERSION, now, owner).run();
    if (!done.meta?.changes) throw err("Sign in again, then accept.", 409);
    return json(await consentFor(db, owner));
  }
  if (path === "/api/account/export" && request.method === "GET") {
    return json(await exportData(db, owner), {
      headers: { "Content-Disposition": 'attachment; filename="firstrole-my-data.json"' },
    });
  }
  if (path === "/api/account/delete" && request.method === "POST") {
    const body = await request.json();
    if (body.confirm !== "DELETE") throw err('Type DELETE to confirm.');
    await cancelBilling?.();
    return json({ deleted: true, removed: await deleteAccount(db, owner) });
  }
  throw err("Endpoint not found.", 404);
}
