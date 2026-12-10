import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { handleAPI } from "../server/api.mjs";
import { sendDailyAlerts, handleUnsubscribe } from "../server/job-alerts.mjs";
import { acceptPolicies } from "./consent-helper.mjs";

function db() {
  const sql = new DatabaseSync(":memory:");
  for (const file of readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort())
    sql.exec(readFileSync("drizzle/" + file, "utf8"));
  acceptPolicies(sql);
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
function req(path, body, owner = "student", { type = "application/json", email = "student@example.com", method } = {}) {
  const raw = body instanceof Uint8Array ? body : body === undefined ? undefined : JSON.stringify(body);
  return new Request("https://firstrole.test/api" + path, {
    method: method || (body === undefined ? "GET" : "POST"),
    headers: {
      ...(owner ? { "oai-authenticated-user-id": owner } : {}),
      ...(email ? { "oai-authenticated-user-email": email } : {}),
      origin: "https://firstrole.test",
      "content-type": type,
      ...(raw ? { "content-length": String(raw.length) } : {}),
    },
    ...(raw === undefined ? {} : { body: raw }),
  });
}
const verified = (id, fields = {}) => ({ id, title: "Java Developer", company: "Example", track: "Java Developer",
  location: "Pune", description: "Full-time. Freshers are welcome. No prior experience is required.", employment: "Full-time",
  official: true, sourceLinked: true, independentCheck: true, active: true, checkedAt: Date.now(),
  staffReviewed: true, indiaEligible: true, status: "verified", quote: "Freshers are welcome", ...fields });
function addJob(d, job) {
  d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)").run(job.id, job.status, job.checkedAt, JSON.stringify(job));
}

test("free trial opens the feed to every signed-in student; without it the paywall stays", async () => {
  const d = db();
  addJob(d, verified("j1"));
  const closed = await (await handleAPI(req("/state"), { DB: d })).json();
  assert.equal(closed.paywall, true);
  const open = await (await handleAPI(req("/state"), { DB: d, FIRSTROLE_FREE_TRIAL: "1" })).json();
  assert.equal(open.paywall, undefined);
  assert.equal(open.subscription.trial, true);
  assert.deepEqual(open.jobs.map((j) => j.id), ["j1"]);
  assert.deepEqual(open.applications, []);
  assert.equal(open.resume, null);
  assert.equal(open.alertsAvailable, false);
});

test("the public stats need no sign-in and carry counts only", async () => {
  const d = db();
  addJob(d, verified("j1"));
  const response = await handleAPI(new Request("https://firstrole.test/api/public-stats"), { DB: d });
  assert.equal(response.status, 200);
  const stats = await response.json();
  assert.equal(stats.liveJobs, 1);
  assert.deepEqual(Object.keys(stats).sort(), ["blockedThisWeek", "checkedThisWeek", "companiesWatched", "liveJobs"]);
});

test("the tracker moves a job through stages, keeps history and notes, and stays private", async () => {
  const d = db();
  addJob(d, verified("j1"));
  addJob(d, { ...verified("hidden"), status: "review" });
  const env = { DB: d, FIRSTROLE_FREE_TRIAL: "1" };
  assert.equal((await handleAPI(req("/applications", { jobId: "hidden", stage: "saved" }), env)).status, 409);
  assert.equal((await handleAPI(req("/applications", { jobId: "j1", stage: "maybe" }), env)).status, 400);
  await handleAPI(req("/applications", { jobId: "j1", stage: "saved" }), env);
  const moved = await (await handleAPI(req("/applications", { jobId: "j1", stage: "applied", notes: "Sent resume on portal" }), env)).json();
  assert.deepEqual(moved.history.map((h) => h.stage), ["saved", "applied"]);
  assert.equal(moved.job.title, "Java Developer");
  const mine = await (await handleAPI(req("/applications"), env)).json();
  assert.deepEqual(mine.applications.map((a) => [a.jobId, a.stage, a.notes]), [["j1", "applied", "Sent resume on portal"]]);
  const other = await (await handleAPI(req("/applications", undefined, "someone-else"), env)).json();
  assert.deepEqual(other.applications, []);
  await handleAPI(req("/applications", { jobId: "j1", stage: null }), env);
  assert.deepEqual((await (await handleAPI(req("/applications"), env)).json()).applications, []);
});

test("resumes: PDFs up to 2 MB only, private to their owner, and removable", async () => {
  const d = db();
  const env = { DB: d, FIRSTROLE_FREE_TRIAL: "1" };
  const pdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj << >> endobj\n%%EOF");
  const upload = (bytes, type = "application/pdf", owner = "student") =>
    handleAPI(req("/resume?name=" + encodeURIComponent("My CV (final).pdf"), bytes, owner, { type }), env);
  assert.equal((await upload(new TextEncoder().encode("hello"))).status, 415);
  assert.equal((await upload(pdf, "text/plain")).status, 415);
  const big = new Uint8Array(2 * 1024 * 1024 + 10);
  big.set(new TextEncoder().encode("%PDF-"));
  assert.equal((await upload(big)).status, 413);
  const saved = await (await upload(pdf)).json();
  assert.deepEqual([saved.fileName, saved.size], ["My CV final.pdf", pdf.length]);
  const download = await handleAPI(req("/resume"), env);
  assert.equal(download.headers.get("content-type"), "application/pdf");
  assert.deepEqual(new Uint8Array(await download.arrayBuffer()), pdf);
  assert.equal((await handleAPI(req("/resume", undefined, "someone-else"), env)).status, 404);
  assert.equal((await (await handleAPI(req("/state"), env)).json()).resume.fileName, "My CV final.pdf");
  await handleAPI(req("/resume/delete", {}), env);
  assert.equal((await handleAPI(req("/resume"), env)).status, 404);
});

test("daily alerts go once a day to the signed-in address, with matching jobs and a working unsubscribe", async (t) => {
  const d = db();
  const morning = Date.parse("2026-12-08T03:00:00Z");
  addJob(d, verified("pune-java", { checkedAt: morning - 3600000 }));
  addJob(d, verified("mumbai-python", { track: "Python Developer", location: "Mumbai", title: "Python Developer",
    checkedAt: morning - 3600000 }));
  const env = { DB: d, FIRSTROLE_FREE_TRIAL: "1", RESEND_API_KEY: "re_test", FIRSTROLE_ALERT_FROM: "FirstRole <jobs@firstrole.test>",
    FIRSTROLE_SESSION_SECRET: "secret-0123456789abcdef0123456789", FIRSTROLE_PUBLIC_ORIGIN: "https://firstrole.test" };
  const profile = { track: "Java Developer", location: "Pune", remote: false, alerts: { daily: true }, alertEmail: "attacker@evil.test" };
  const saved = await (await handleAPI(req("/profile", profile), env)).json();
  assert.equal(saved.alertEmail, "student@example.com");
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(String(url), "https://api.resend.com/emails");
    sent.push(JSON.parse(init.body));
    return Response.json({ id: "email_1" });
  });
  assert.equal((await sendDailyAlerts(d, env, { now: Date.parse("2026-12-08T01:00:00Z") })).reason, "before 8:00 IST");
  assert.equal((await sendDailyAlerts(d, env, { now: morning })).sent, 1);
  assert.equal((await sendDailyAlerts(d, env, { now: morning + 3600000 })).sent, 0);
  // Next morning the same job was rechecked overnight: it is not emailed again, even after a profile save.
  await handleAPI(req("/profile", profile), env);
  d.sql.prepare("UPDATE jobs SET checked_at=?, payload=json_set(payload,'$.checkedAt',?) WHERE id='pune-java'")
    .run(morning + 86400000 - 3600000, morning + 86400000 - 3600000);
  assert.equal((await sendDailyAlerts(d, env, { now: morning + 86400000 })).sent, 0);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to, ["student@example.com"]);
  assert.match(sent[0].text, /Java Developer — Example, Pune/);
  assert.equal(sent[0].text.includes("Python Developer"), false);
  const link = sent[0].headers["List-Unsubscribe"].slice(1, -1);
  assert.match((await (await handleUnsubscribe(new Request(link.replace("t=", "t=bad")), env)).text()), /not valid/);
  assert.match((await (await handleUnsubscribe(new Request(link), env)).text()), /alerts are off/);
  const after = await (await handleAPI(req("/profile"), env)).json();
  assert.equal(after.alerts.daily, false);
});
