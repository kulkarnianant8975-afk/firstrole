import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { handleAPI } from "../server/api.mjs";
import { POLICY_VERSION } from "../server/legal.mjs";
import { notify, notifyNewJobs, notifyClosedSaved, deliverPush, pruneNotifications } from "../server/notifications.mjs";
import { deleteAccount } from "../server/account.mjs";

function db() {
  const sql = new DatabaseSync(":memory:");
  for (const file of readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort())
    sql.exec(readFileSync("drizzle/" + file, "utf8"));
  const accept = sql.prepare(`INSERT INTO students (owner, email, name, first_seen, last_seen, visits, accepted_version, accepted_at)
    VALUES (?, ?, ?, 0, 0, 1, ?, 0)`);
  for (const owner of ["s1", "s2", "s3"]) accept.run(owner, owner + "@example.com", owner, POLICY_VERSION);
  return {
    sql,
    prepare(q) {
      let args = [];
      const s = {
        bind(...v) { args = v; return s; },
        async all() { return { results: sql.prepare(q).all(...args) }; },
        async first() { return sql.prepare(q).get(...args) || null; },
        async run() { return { meta: { changes: sql.prepare(q).run(...args).changes } }; },
      };
      return s;
    },
  };
}
function req(path, body, owner = "s1", email = owner + "@example.com") {
  const raw = body === undefined ? undefined : JSON.stringify(body);
  return new Request("https://firstrole.test/api" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "oai-authenticated-user-id": owner, "oai-authenticated-user-email": email, origin: "https://firstrole.test",
      "content-type": "application/json", ...(raw ? { "content-length": String(raw.length) } : {}) },
    ...(raw === undefined ? {} : { body: raw }),
  });
}
const call = async (env, ...args) => {
  const response = await handleAPI(req(...args), env);
  return { status: response.status, body: await response.json() };
};
const PUSH = { VAPID_PUBLIC_KEY: "pub", VAPID_PRIVATE_KEY: "priv", VAPID_SUBJECT: "mailto:team@example.com" };
const subscription = (host = "fcm.googleapis.com") => ({
  endpoint: `https://${host}/fcm/send/abc123`,
  keys: { p256dh: "B" + "A".repeat(86), auth: "c".repeat(22) },
});
// 10:00 India time.
const MORNING = Date.parse("2026-12-09T04:30:00Z");

test("each student sees and marks only their own notifications, and can turn kinds off", async () => {
  const d = db();
  const env = { DB: d, FIRSTROLE_FREE_TRIAL: "1" };
  await notify(d, "s1", { kind: "notices", title: "Drive on Friday", body: "Bring your resume", link: "#jobs" });
  const other = await notify(d, "s2", { kind: "notices", title: "Only for s2" });
  const mine = await call(env, "/notifications");
  assert.deepEqual(mine.body.items.map((i) => i.title), ["Drive on Friday"]);
  assert.equal(mine.body.unread, 1);
  assert.equal((await call(env, "/state")).body.notificationsUnread, 1);

  await call(env, "/notifications/read", { id: other });
  assert.equal(d.sql.prepare("SELECT read_at FROM notifications WHERE id=?").get(other).read_at, null);
  assert.equal((await call(env, "/notifications/read", { all: true })).body.unread, 0);

  assert.deepEqual((await call(env, "/notifications/settings", { notices: false, jobs: "no" })).body.settings,
    { jobs: true, tracked: true, notices: false });
  assert.equal(await notify(d, "s1", { kind: "notices", title: "Skipped" }), null);
  // Payment problems cannot be turned off.
  assert.ok(await notify(d, "s1", { kind: "account", title: "Payment failed" }));
  // Only in-app or https links survive.
  const id = await notify(d, "s1", { kind: "account", title: "x", link: "javascript:alert(1)" });
  assert.equal(d.sql.prepare("SELECT link FROM notifications WHERE id=?").get(id).link, null);
});

test("notifications need the policy accepted, and staff cannot read a student's", async () => {
  const d = db();
  d.sql.prepare("UPDATE students SET accepted_version='old' WHERE owner='s1'").run();
  assert.equal((await call({ DB: d }, "/notifications")).status, 428);
  const staff = await call({ DB: d, FIRSTROLE_STAFF_IDS: "s2" }, "/notifications", undefined, "s2");
  assert.equal(staff.status, 404);
});

test("push subscriptions accept only real push services and are removed with the account", async () => {
  const d = db();
  const env = { DB: d, ...PUSH };
  assert.equal((await call({ DB: d }, "/push/subscribe", subscription())).status, 503);
  for (const bad of ["evil.example.com", "localhost", "169.254.169.254", "fcm.googleapis.com.evil.com"])
    assert.equal((await call(env, "/push/subscribe", subscription(bad))).status, 400, bad);
  assert.equal((await call(env, "/push/subscribe", { ...subscription(), endpoint: "http://fcm.googleapis.com/x" })).status, 400);
  assert.equal((await call(env, "/push/subscribe", subscription())).status, 200);
  assert.equal((await call(env, "/push/subscribe", subscription("updates.push.services.mozilla.com"))).status, 200);
  assert.equal((await call(env, "/notifications")).body.push.devices, 2);
  await call(env, "/push/unsubscribe", { endpoint: subscription().endpoint });
  assert.equal((await call(env, "/notifications")).body.push.devices, 1);
  await deleteAccount(d, "s1");
  assert.equal(d.sql.prepare("SELECT COUNT(*) n FROM push_subscriptions").get().n, 0);
});

test("push respects quiet hours and three a day, carries no personal data, and drops dead devices", async () => {
  const d = db();
  const env = { DB: d, ...PUSH };
  await call(env, "/push/subscribe", subscription());
  await call(env, "/push/subscribe", subscription("web.push.apple.com"), "s2");
  for (let i = 0; i < 4; i++) await notify(d, "s1", { kind: "notices", title: `Notice ${i}`, link: "#jobs" }, MORNING - 1000 + i);
  await notify(d, "s2", { kind: "notices", title: "For s2" }, MORNING);
  const sent = [];
  const send = async (_env, device, payload) => {
    if (device.endpoint.includes("apple")) throw Object.assign(new Error("gone"), { statusCode: 410 });
    sent.push(JSON.parse(payload));
  };
  assert.equal((await deliverPush(d, env, { now: Date.parse("2026-12-08T17:00:00Z"), send })).reason, "quiet hours");
  const result = await deliverPush(d, env, { now: MORNING, send });
  assert.deepEqual(sent.map((p) => p.title), ["Notice 0", "Notice 1", "Notice 2"]);
  assert.equal(result.capped, 1);
  assert.equal(result.removed, 1);
  assert.deepEqual(Object.keys(sent[0]).sort(), ["body", "tag", "title", "url"]);
  assert.equal(sent[0].url, "/#jobs");
  assert.equal(JSON.stringify(sent).includes("@example.com"), false);
  assert.equal(d.sql.prepare("SELECT COUNT(*) n FROM push_subscriptions WHERE owner='s2'").get().n, 0);
  // Nothing is sent twice.
  sent.length = 0;
  await deliverPush(d, env, { now: MORNING + 60_000, send });
  assert.equal(sent.length, 0);
});

test("one daily note for new matching jobs, and a note when a saved job leaves the feed", async () => {
  const d = db();
  const env = { DB: d, FIRSTROLE_FREE_TRIAL: "1" };
  d.sql.prepare("INSERT INTO preferences VALUES (?,?,?)").run("s1", JSON.stringify({ track: "Java Developer", location: "Pune" }), 0);
  const job = (id, fields = {}) => ({ id, title: "Java Developer", company: "Acme", track: "Java Developer", location: "Pune",
    description: "Freshers welcome. No experience required.", employment: "Full-time", official: true, sourceLinked: true,
    independentCheck: true, active: true, checkedAt: MORNING - 3600_000, staffReviewed: true, indiaEligible: true,
    status: "verified", quote: "Freshers welcome", ...fields });
  for (const j of [job("a"), job("b", { company: "Beta" }), job("c", { track: "Data Analyst", title: "Data Analyst" })])
    d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)").run(j.id, j.status, j.checkedAt, JSON.stringify(j));

  assert.equal((await notifyNewJobs(d, env, { now: MORNING, policyVersion: POLICY_VERSION })).sent, 3);
  assert.equal((await notifyNewJobs(d, env, { now: MORNING + 3600_000, policyVersion: POLICY_VERSION })).sent, 0);
  const note = d.sql.prepare("SELECT * FROM notifications WHERE owner='s1'").get();
  assert.equal(note.title, "2 new jobs match your profile");
  assert.match(note.body, /Java Developer at (Acme|Beta)/);
  assert.equal(d.sql.prepare("SELECT COUNT(*) n FROM notifications WHERE owner<>'s1' AND kind='jobs'").get().n, 2);

  d.sql.prepare("INSERT INTO applications VALUES (?,?,?,?,?,?)").run("ap1", "s1", "a", "saved", 1,
    JSON.stringify({ job: { title: "Java Developer", company: "Acme" } }));
  d.sql.prepare("INSERT INTO applications VALUES (?,?,?,?,?,?)").run("ap2", "s1", "b", "applied", 1,
    JSON.stringify({ job: { title: "Java Developer", company: "Beta" } }));
  assert.equal((await notifyClosedSaved(d, { now: MORNING })).sent, 0);
  d.sql.prepare("UPDATE jobs SET status='rejected'").run();
  assert.equal((await notifyClosedSaved(d, { now: MORNING })).sent, 1);
  assert.equal((await notifyClosedSaved(d, { now: MORNING })).sent, 0);
  assert.match(d.sql.prepare("SELECT title FROM notifications WHERE kind='tracked'").get().title, /Acme/);

  await pruneNotifications(d, MORNING + 31 * 86400_000);
  assert.equal(d.sql.prepare("SELECT COUNT(*) n FROM notifications").get().n, 0);
});

test("staff notices: staff only, plain text, chosen role, three a day", async () => {
  const d = db();
  d.sql.prepare("INSERT INTO preferences VALUES (?,?,?)").run("s2", JSON.stringify({ track: "Data Analyst" }), 0);
  const env = { DB: d, FIRSTROLE_STAFF_EMAILS: "tpo@institute.test" };
  const notice = { title: "Mock interviews Friday", body: "Room 4, 11 am", link: "https://example.com/form" };
  assert.equal((await call(env, "/notices", notice)).status, 403);
  assert.equal((await call(env, "/notices", { ...notice, link: "http://example.com" }, "t", "tpo@institute.test")).status, 400);
  assert.equal((await call(env, "/notices", { ...notice, track: "Data Analyst" }, "t", "tpo@institute.test")).body.recipients, 1);
  assert.equal((await call(env, "/notices", notice, "t", "tpo@institute.test")).body.recipients, 3);
  await call(env, "/notices", notice, "t", "tpo@institute.test");
  assert.equal((await call(env, "/notices", notice, "t", "tpo@institute.test")).status, 429);
  const listed = await call(env, "/students", undefined, "t", "tpo@institute.test");
  assert.equal(listed.body.sentNotices.length, 3);
  assert.equal(listed.body.sentNotices[0].author, "tpo@institute.test");
});

test("a job is announced once: its daily recheck does not make it new again", async () => {
  const d = db();
  const env = { DB: d, FIRSTROLE_FREE_TRIAL: "1" };
  const day = 86400_000;
  const job = (id, checkedAt, fields = {}) => ({ id, title: "Java Developer", company: "Acme", track: "Java Developer", location: "Pune",
    description: "Freshers welcome. No experience required.", employment: "Full-time", official: true, sourceLinked: true,
    independentCheck: true, active: true, checkedAt, staffReviewed: true, indiaEligible: true, status: "verified",
    quote: "Freshers welcome", ...fields });
  const put = (j) => d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET checked_at=excluded.checked_at, payload=excluded.payload")
    .run(j.id, j.status, j.checkedAt, JSON.stringify(j));
  put(job("a", MORNING - 3600_000));
  assert.equal((await notifyNewJobs(d, env, { now: MORNING, policyVersion: POLICY_VERSION })).sent, 3);
  // Next morning: job "a" was rechecked overnight, and one new job "n" appeared.
  put(job("a", MORNING + day - 3600_000));
  put(job("n", MORNING + day - 3600_000, { title: "Python Developer", track: "Python Developer", company: "Newco" }));
  assert.equal((await notifyNewJobs(d, env, { now: MORNING + day, policyVersion: POLICY_VERSION })).sent, 3);
  const second = d.sql.prepare("SELECT title, body FROM notifications WHERE owner='s1' ORDER BY created_at DESC").get();
  assert.equal(second.title, "1 new job matches your profile");
  assert.equal(second.body, "Python Developer at Newco");
  // The morning after, nothing new: no note at all.
  put(job("a", MORNING + 2 * day - 3600_000));
  put(job("n", MORNING + 2 * day - 3600_000, { title: "Python Developer", track: "Python Developer", company: "Newco" }));
  assert.equal((await notifyNewJobs(d, env, { now: MORNING + 2 * day, policyVersion: POLICY_VERSION })).sent, 0);
  // Changing notification settings keeps the record of what was announced.
  await call(env, "/notifications/settings", { notices: false });
  assert.ok(JSON.parse(d.sql.prepare("SELECT notify FROM students WHERE owner='s1'").get().notify).told.length === 2);
});
