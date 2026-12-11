// Student notifications. Only four kinds exist, each for something a student
// needs to act on:
//   jobs     new jobs that match their profile, at most one note a day
//   tracked  a job they saved but have not applied to is no longer listed
//   notices  a short notice from the 1St-Role team
//   account  a payment problem (always on)
// Every note is kept in the app for 30 days. Students who turn on browser
// notifications also get it as a Web Push message: end-to-end encrypted, sent
// only to known push services, never between 21:00 and 08:00 India time, at
// most three a day, and carrying a title, a short line and an in-app link only.
import { visible, TRACKS } from "./policy.mjs";
import { notYetAnnounced, withAnnounced } from "./job-alerts.mjs";
import { foundingCutoff, openTrial } from "./billing.mjs";

const IST = 330 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 30;
const PUSH_PER_DAY = 3;
const QUIET_FROM = 21;
const QUIET_UNTIL = 8;
const NOTICES_PER_DAY = 3;
const MAX_DEVICES = 5;
export const KINDS = ["jobs", "tracked", "notices", "account"];
const OPTIONAL = ["jobs", "tracked", "notices"];
// Web Push services of Chrome/Android, Firefox, Safari/iOS and Edge. The server
// only ever sends to these, so a subscription cannot point it at another host.
const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/;

const err = (message, status = 400) => Object.assign(new Error(message), { status });
const json = (data) => Response.json(data, { headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
const indiaDay = (now) => new Date(now + IST).toISOString().slice(0, 10);
const indiaDayStart = (now) => Date.parse(indiaDay(now) + "T00:00:00Z") - IST;
const clean = (text, max) => String(text ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

export function pushConfigured(env) {
  return Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT);
}

async function settingsRow(db, owner) {
  const row = await db.prepare("SELECT notify FROM students WHERE owner=?").bind(owner).first();
  return row?.notify ? JSON.parse(row.notify) : {};
}
export function settingsFrom(stored = {}) {
  return Object.fromEntries(OPTIONAL.map((kind) => [kind, stored[kind] !== false]));
}

// Links are either an in-app page or, for staff notices, an https page.
function safeLink(link) {
  if (link == null || link === "") return null;
  if (["#jobs", "#tracker", "#profile"].includes(link)) return link;
  try {
    const url = new URL(link);
    return url.protocol === "https:" && !url.username && !url.password ? url.href.slice(0, 300) : null;
  } catch {
    return null;
  }
}

export async function notify(db, owner, { kind, title, body = "", link = null }, now = Date.now()) {
  if (!KINDS.includes(kind)) throw new Error("Unknown notification kind: " + kind);
  if (kind !== "account" && !settingsFrom(await settingsRow(db, owner))[kind]) return null;
  const id = crypto.randomUUID();
  await db.prepare("INSERT INTO notifications (id, owner, kind, title, body, link, created_at) VALUES (?,?,?,?,?,?,?)")
    .bind(id, owner, kind, clean(title, 90), clean(body, 300), safeLink(link), now).run();
  return id;
}

export async function unreadCount(db, owner, now = Date.now()) {
  return (await db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE owner=? AND read_at IS NULL AND created_at>?")
    .bind(owner, now - KEEP_DAYS * DAY).first()).n;
}

async function listFor(db, env, owner, now = Date.now()) {
  const items = (await db.prepare(`SELECT id, kind, title, body, link, created_at, read_at FROM notifications
      WHERE owner=? AND created_at>? ORDER BY created_at DESC LIMIT 50`).bind(owner, now - KEEP_DAYS * DAY).all()).results
    .map((row) => ({ id: row.id, kind: row.kind, title: row.title, body: row.body, link: row.link,
      createdAt: row.created_at, read: row.read_at != null }));
  const devices = (await db.prepare("SELECT COUNT(*) AS n FROM push_subscriptions WHERE owner=?").bind(owner).first()).n;
  return {
    items,
    unread: items.filter((item) => !item.read).length,
    settings: settingsFrom(await settingsRow(db, owner)),
    push: { available: pushConfigured(env), publicKey: pushConfigured(env) ? env.VAPID_PUBLIC_KEY : null, devices },
  };
}

function validSubscription(body) {
  const endpoint = typeof body?.endpoint === "string" ? body.endpoint : "";
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  const p256dh = body?.keys?.p256dh, auth = body?.keys?.auth;
  const b64url = (value, min, max) => typeof value === "string" && value.length >= min && value.length <= max && /^[A-Za-z0-9_-]+={0,2}$/.test(value);
  if (url.protocol !== "https:" || url.port || !PUSH_HOSTS.test(url.hostname) || endpoint.length > 1000) return null;
  if (!b64url(p256dh, 80, 100) || !b64url(auth, 16, 32)) return null;
  return { endpoint, p256dh, auth };
}
async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Student routes: GET /api/notifications, POST /api/notifications/read,
// POST /api/notifications/settings, POST /api/push/subscribe, POST /api/push/unsubscribe.
export async function handleNotifications(request, env, { db, owner, path }) {
  if (path === "/api/notifications" && request.method === "GET") return json(await listFor(db, env, owner));
  if (request.method !== "POST") throw err("Endpoint not found.", 404);
  const body = await request.json();
  if (path === "/api/notifications/read") {
    const now = Date.now();
    if (body.all === true)
      await db.prepare("UPDATE notifications SET read_at=? WHERE owner=? AND read_at IS NULL").bind(now, owner).run();
    else if (typeof body.id === "string" && body.id.length <= 64)
      await db.prepare("UPDATE notifications SET read_at=? WHERE id=? AND owner=? AND read_at IS NULL").bind(now, body.id, owner).run();
    else throw err("Choose a notification.");
    return json({ unread: await unreadCount(db, owner) });
  }
  if (path === "/api/notifications/settings") {
    const stored = await settingsRow(db, owner);
    for (const kind of OPTIONAL) if (typeof body[kind] === "boolean") stored[kind] = body[kind];
    await db.prepare("UPDATE students SET notify=? WHERE owner=?").bind(JSON.stringify(stored), owner).run();
    return json({ settings: settingsFrom(stored) });
  }
  if (path === "/api/push/subscribe") {
    if (!pushConfigured(env)) throw err("Browser notifications are not available yet.", 503);
    const subscription = validSubscription(body);
    if (!subscription) throw err("This browser's push address was not accepted.");
    const id = await sha256(subscription.endpoint);
    await db.prepare(`INSERT INTO push_subscriptions (id, owner, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET owner=excluded.owner, p256dh=excluded.p256dh, auth=excluded.auth`)
      .bind(id, owner, subscription.endpoint, subscription.p256dh, subscription.auth, Date.now()).run();
    // Keep the newest few devices only.
    await db.prepare(`DELETE FROM push_subscriptions WHERE owner=? AND id NOT IN
      (SELECT id FROM push_subscriptions WHERE owner=? ORDER BY created_at DESC LIMIT ?)`).bind(owner, owner, MAX_DEVICES).run();
    return json({ ok: true });
  }
  if (path === "/api/push/unsubscribe") {
    if (typeof body.endpoint === "string" && body.endpoint.length <= 1000)
      await db.prepare("DELETE FROM push_subscriptions WHERE id=? AND owner=?").bind(await sha256(body.endpoint), owner).run();
    else if (body.all === true) await db.prepare("DELETE FROM push_subscriptions WHERE owner=?").bind(owner).run();
    else throw err("Choose a device.");
    return json({ ok: true });
  }
  throw err("Endpoint not found.", 404);
}

// Students who accepted the current policy and may see jobs.
async function eligibleStudents(db, env, policyVersion, now) {
  // The same rule as the app: founding members, the open trial, or paid time.
  return (await db.prepare(`SELECT s.owner, s.notify, p.payload FROM students s LEFT JOIN preferences p ON p.owner=s.owner
      WHERE s.accepted_version=? AND (? OR s.first_seen<? OR EXISTS(SELECT 1 FROM subscriptions b WHERE b.owner=s.owner AND b.paid_until>?))`)
    .bind(policyVersion, openTrial(env) ? 1 : 0, foundingCutoff(env), now).all()).results;
}

function jobLine(jobs) {
  const names = jobs.slice(0, 2).map((job) => `${job.title} at ${job.company}`);
  return names.join(", ") + (jobs.length > 2 ? ` and ${jobs.length - 2} more` : "");
}

// Once a day after 08:00 India time: one note per student with new matching jobs.
export async function notifyNewJobs(db, env, { now = Date.now(), policyVersion } = {}) {
  if (new Date(now + IST).getUTCHours() < QUIET_UNTIL) return { skipped: true };
  const today = indiaDay(now);
  const jobs = (await db.prepare("SELECT status, payload FROM jobs WHERE status='verified' AND checked_at>=?")
    .bind(now - 7 * DAY).all()).results
    .map((row) => ({ ...JSON.parse(row.payload), status: row.status }))
    .filter((job) => visible(job, now));
  let sent = 0;
  for (const student of await eligibleStudents(db, env, policyVersion, now)) {
    const stored = student.notify ? JSON.parse(student.notify) : {};
    if (stored.jobs === false || stored.lastJobsDay === today) continue;
    const prefs = student.payload ? JSON.parse(student.payload) : {};
    const fresh = notYetAnnounced(jobs, prefs, stored.told)
      .sort((a, b) => (b.staffCheckedAt || b.checkedAt) - (a.staffCheckedAt || a.checkedAt));
    stored.lastJobsDay = today;
    if (fresh.length) {
      stored.lastJobsAt = now;
      stored.told = withAnnounced(stored.told, fresh);
      await notify(db, student.owner, {
        kind: "jobs",
        title: `${fresh.length} new ${fresh.length === 1 ? "job matches" : "jobs match"} your profile`,
        body: jobLine(fresh),
        link: "#jobs",
      }, now);
      sent++;
    }
    await db.prepare("UPDATE students SET notify=? WHERE owner=?").bind(JSON.stringify(stored), student.owner).run();
  }
  return { sent };
}

// A saved job that left the feed matters before the student applies; after
// they applied, it does not, so only the "saved" stage is watched.
export async function notifyClosedSaved(db, { now = Date.now() } = {}) {
  const rows = (await db.prepare(`SELECT a.id, a.owner, a.payload, j.status, j.payload AS job FROM applications a
      LEFT JOIN jobs j ON j.id=a.job_id
      WHERE a.stage='saved' AND json_extract(a.payload,'$.closedNotifiedAt') IS NULL`).bind().all()).results;
  let sent = 0;
  for (const row of rows) {
    const job = row.job ? { ...JSON.parse(row.job), status: row.status } : null;
    if (job && visible(job, now)) continue;
    const saved = JSON.parse(row.payload);
    const snapshot = saved.job || {};
    await notify(db, row.owner, {
      kind: "tracked",
      title: `A saved job is no longer listed: ${snapshot.title || "a job"}${snapshot.company ? ` at ${snapshot.company}` : ""}`,
      body: "We could not confirm it is still open for freshers. Check the company's own page before you apply.",
      link: "#tracker",
    }, now);
    await db.prepare("UPDATE applications SET payload=? WHERE id=?")
      .bind(JSON.stringify({ ...saved, closedNotifiedAt: now }), row.id).run();
    sent++;
  }
  return { sent };
}

export async function notifyPaymentProblem(db, owner, now = Date.now()) {
  return notify(db, owner, {
    kind: "account",
    title: "Your 1St-Role payment did not go through",
    body: "Open 1St-Role and update your payment to keep access. We never ask for payment details by message or phone.",
    link: "#profile",
  }, now);
}

// Staff: POST /api/notices. Plain text, an optional https link, an optional
// role, and at most three notices a day in all.
export async function sendNotice(db, env, { author, body, policyVersion, now = Date.now() }) {
  const title = clean(body.title, 80);
  const text = clean(body.body, 280);
  const track = body.track || null;
  const link = body.link ? safeLink(body.link) : null;
  if (title.length < 3) throw err("Write a short title.");
  if (!text) throw err("Write the notice.");
  if (track && !TRACKS.includes(track)) throw err("Choose a supported role.");
  if (body.link && (!link || !link.startsWith("https://"))) throw err("The link must start with https://");
  const today = (await db.prepare("SELECT COUNT(*) AS n FROM notices WHERE created_at>=?").bind(indiaDayStart(now)).first()).n;
  if (today >= NOTICES_PER_DAY) throw err("Three notices have gone out today. Students get no more until tomorrow.", 429);
  const students = (await db.prepare(`SELECT s.owner FROM students s LEFT JOIN preferences p ON p.owner=s.owner
      WHERE s.accepted_version=? AND (? IS NULL OR json_extract(p.payload,'$.track')=?)`).bind(policyVersion, track, track).all()).results;
  let recipients = 0;
  for (const { owner } of students)
    if (await notify(db, owner, { kind: "notices", title, body: text, link }, now)) recipients++;
  await db.prepare("INSERT INTO notices (id, created_at, author, track, title, body, link, recipients) VALUES (?,?,?,?,?,?,?,?)")
    .bind(crypto.randomUUID(), now, author, track, title, text, link, recipients).run();
  return { recipients };
}

export async function recentNotices(db) {
  return (await db.prepare("SELECT created_at, author, track, title, body, link, recipients FROM notices ORDER BY created_at DESC LIMIT 10")
    .bind().all()).results.map((row) => ({ createdAt: row.created_at, author: row.author, track: row.track, title: row.title,
    body: row.body, link: row.link, recipients: row.recipients }));
}

async function webPush(env, subscription, payload) {
  const webpush = (await import("web-push")).default;
  return webpush.sendNotification(
    { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
    payload,
    { TTL: 12 * 60 * 60, urgency: "normal", timeout: 10000,
      vapidDetails: { subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY } },
  );
}

// Sends unread notes from the last day to the student's devices.
export async function deliverPush(db, env, { now = Date.now(), send = webPush } = {}) {
  if (!pushConfigured(env)) return { skipped: true };
  const hour = new Date(now + IST).getUTCHours();
  if (hour >= QUIET_FROM || hour < QUIET_UNTIL) return { skipped: true, reason: "quiet hours" };
  const pending = (await db.prepare(`SELECT id, owner, kind, title, body, link FROM notifications
      WHERE pushed_at IS NULL AND read_at IS NULL AND created_at>? ORDER BY created_at LIMIT 500`).bind(now - DAY).all()).results;
  const counts = { sent: 0, capped: 0, removed: 0 };
  const dayStart = indiaDayStart(now);
  for (const note of pending) {
    const already = (await db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE owner=? AND pushed_at>=? AND pushed_at<>0")
      .bind(note.owner, dayStart).first()).n;
    const devices = (await db.prepare("SELECT * FROM push_subscriptions WHERE owner=?").bind(note.owner).all()).results;
    // 0 means "not pushed": no device, or over the daily limit. It still shows in the app.
    let pushedAt = 0;
    if (devices.length && already < PUSH_PER_DAY) {
      const payload = JSON.stringify({ title: note.title, body: note.body,
        url: "/" + (note.link?.startsWith("#") ? note.link : note.kind === "tracked" ? "#tracker" : "#jobs"), tag: note.id });
      for (const device of devices) {
        try {
          await send(env, device, payload);
          await db.prepare("UPDATE push_subscriptions SET last_sent_at=? WHERE id=?").bind(now, device.id).run();
          pushedAt = now;
        } catch (error) {
          // The browser dropped this subscription: forget it.
          if (error?.statusCode === 404 || error?.statusCode === 410) {
            await db.prepare("DELETE FROM push_subscriptions WHERE id=?").bind(device.id).run();
            counts.removed++;
          }
        }
      }
      if (pushedAt) counts.sent++;
    } else if (devices.length) counts.capped++;
    await db.prepare("UPDATE notifications SET pushed_at=? WHERE id=?").bind(pushedAt, note.id).run();
  }
  return counts;
}

export async function pruneNotifications(db, now = Date.now()) {
  await db.prepare("DELETE FROM notifications WHERE created_at<?").bind(now - KEEP_DAYS * DAY).run();
}
