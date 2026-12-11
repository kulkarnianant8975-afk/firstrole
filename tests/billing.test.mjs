import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { handleAPI } from "../server/api.mjs";
import { handleRazorpayWebhook, hmacHex } from "../server/billing.mjs";
import { notifyNewJobs } from "../server/notifications.mjs";
import { POLICY_VERSION } from "../server/legal.mjs";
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
        bind(...v) {
          args = v;
          return s;
        },
        async all() {
          return { results: sql.prepare(q).all(...args) };
        },
        async first() {
          return sql.prepare(q).get(...args) || null;
        },
        async run() {
          return { meta: { changes: sql.prepare(q).run(...args).changes } };
        },
      };
      return s;
    },
  };
}
function req(path, body, owner = "student") {
  return new Request("https://firstrole.test/api" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "oai-authenticated-user-id": owner,
      origin: "https://firstrole.test",
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const billing = {
  FIRSTROLE_STAFF_IDS: "staff",
  RAZORPAY_KEY_ID: "rzp_test_key",
  RAZORPAY_KEY_SECRET: "rzp_test_secret",
  RAZORPAY_PLAN_ID: "plan_firstrole99",
  RAZORPAY_WEBHOOK_SECRET: "webhook_secret",
};
const verifiedJob = {
  id: "verified", title: "Python Developer", company: "Example", track: "Python Developer",
  description: "Full-time. Freshers are welcome. No prior experience is required.", employment: "Full-time",
  official: true, sourceLinked: true, independentCheck: true, active: true, checkedAt: Date.now(),
  staffReviewed: true, indiaEligible: true, status: "verified",
};
function withJob(d) {
  d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)")
    .run(verifiedJob.id, "verified", verifiedJob.checkedAt, JSON.stringify(verifiedJob));
}
function mockRazorpay(t, subscription = {}) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, method: init.method || "GET", body: init.body });
    assert.ok(url.startsWith("https://api.razorpay.com/v1/"));
    assert.equal(init.headers.Authorization, "Basic " + btoa("rzp_test_key:rzp_test_secret"));
    if (url.endsWith("/subscriptions") && init.method === "POST")
      return Response.json({ id: "sub_NEW123456", status: "created", plan_id: "plan_firstrole99" });
    if (url.endsWith("/cancel"))
      return Response.json({ id: "sub_NEW123456", status: "cancelled", plan_id: "plan_firstrole99" });
    return Response.json({ id: "sub_NEW123456", status: "active", plan_id: "plan_firstrole99", ...subscription });
  });
  return calls;
}

test("an unpaid student sees only the paywall, never jobs or contacts", async () => {
  const d = db();
  withJob(d);
  d.sql.prepare("INSERT INTO contacts VALUES (?,?)").run("c1", JSON.stringify({ company: "Example", email: "hr@example.com" }));
  const env = { DB: d, ...billing };
  const state = await (await handleAPI(req("/state"), env)).json();
  assert.equal(state.paywall, true);
  assert.equal(state.subscription.active, false);
  assert.equal(state.subscription.configured, true);
  assert.equal(state.subscription.priceInr, 49);
  assert.deepEqual(state.jobs, []);
  assert.deepEqual(state.contacts, []);
  assert.equal((await handleAPI(req("/jobs"), env)).status, 402);
  assert.equal((await handleAPI(req("/saved", { jobId: "verified", saved: true }), env)).status, 402);
  // Staff are never behind the paywall.
  const staff = await (await handleAPI(req("/state", undefined, "staff"), env)).json();
  assert.equal(staff.paywall, undefined);
  assert.deepEqual(staff.jobs.map((job) => job.id), ["verified"]);
});

test("founding members stay free; the open trial ends for new students once payments open", async () => {
  const cutoff = Date.parse("2026-12-11T18:30:00Z");
  const d = db();
  withJob(d);
  d.sql.prepare("UPDATE students SET first_seen=? WHERE owner='student'").run(cutoff - 1);
  d.sql.prepare("UPDATE students SET first_seen=? WHERE owner='other'").run(cutoff + 1);
  const open = (owner, env) => handleAPI(req("/state", undefined, owner), env).then((r) => r.json());
  // Before payments are configured, the trial keeps everyone in.
  let env = { DB: d, FIRSTROLE_STAFF_IDS: "staff", FIRSTROLE_FREE_TRIAL: "1", FIRSTROLE_FREE_JOINED_BEFORE: "2026-12-11T18:30:00Z" };
  assert.equal((await open("other", env)).subscription.trial, true);
  assert.equal((await open("student", env)).subscription.founding, true);
  // Once Razorpay is configured, a new student must pay; a founding member never does.
  env = { ...env, ...billing };
  const founder = await open("student", env);
  assert.equal(founder.paywall, undefined);
  assert.deepEqual(founder.jobs.map((job) => job.id), ["verified"]);
  assert.equal((await handleAPI(req("/jobs", undefined, "student"), env)).status, 200);
  const newcomer = await open("other", env);
  assert.equal(newcomer.paywall, true);
  assert.equal(newcomer.subscription.trial, false);
  assert.equal((await handleAPI(req("/jobs", undefined, "other"), env)).status, 402);
  // The daily job note follows the same rule as the app.
  d.sql.prepare("DELETE FROM students WHERE owner NOT IN ('student','other')").run();
  const morning = Date.parse("2026-12-14T04:00:00Z");
  d.sql.prepare("UPDATE jobs SET checked_at=?, payload=json_set(payload,'$.checkedAt',?)").run(morning - 3600_000, morning - 3600_000);
  assert.equal((await notifyNewJobs(d, env, { now: morning, policyVersion: POLICY_VERSION })).sent, 1);
  assert.equal(d.sql.prepare("SELECT owner FROM notifications").get().owner, "student");
});

test("subscriptions stay closed until Razorpay is configured", async () => {
  const env = { DB: db(), FIRSTROLE_STAFF_IDS: "staff" };
  const state = await (await handleAPI(req("/state"), env)).json();
  assert.equal(state.paywall, true);
  assert.equal(state.subscription.configured, false);
  assert.equal((await handleAPI(req("/billing/subscribe", {}), env)).status, 503);
});

test("checkout signature unlocks jobs once and cannot be replayed or used by another student", async (t) => {
  const d = db();
  withJob(d);
  const env = { DB: d, ...billing };
  const currentEnd = Math.floor(Date.now() / 1000) + 30 * 86400;
  const calls = mockRazorpay(t, { current_end: currentEnd });
  const started = await (await handleAPI(req("/billing/subscribe", {}), env)).json();
  assert.equal(started.subscriptionId, "sub_NEW123456");
  assert.equal(started.keyId, "rzp_test_key");
  const created = JSON.parse(calls[0].body);
  assert.equal(created.plan_id, "plan_firstrole99");
  assert.equal(created.notes.firstrole_owner, "student");

  const payment = { razorpay_payment_id: "pay_ABC123456", razorpay_subscription_id: "sub_NEW123456" };
  const forged = await handleAPI(req("/billing/verify", { ...payment, razorpay_signature: "0".repeat(64) }), env);
  assert.equal(forged.status, 400);
  assert.equal((await (await handleAPI(req("/state"), env)).json()).paywall, true);

  const signature = await hmacHex("rzp_test_secret", "pay_ABC123456|sub_NEW123456");
  const other = await handleAPI(req("/billing/verify", { ...payment, razorpay_signature: signature }, "other-student"), env);
  assert.equal(other.status, 404);

  const verified = await (await handleAPI(req("/billing/verify", { ...payment, razorpay_signature: signature }), env)).json();
  assert.equal(verified.active, true);
  assert.equal(verified.paidUntil, currentEnd * 1000);
  const state = await (await handleAPI(req("/state"), env)).json();
  assert.equal(state.paywall, undefined);
  assert.deepEqual(state.jobs.map((job) => job.id), ["verified"]);
  assert.equal((await handleAPI(req("/billing/subscribe", {}), env)).status, 409);

  // Replaying the same signed payment later does not add time.
  const again = await (await handleAPI(req("/billing/verify", { ...payment, razorpay_signature: signature }), env)).json();
  assert.equal(again.paidUntil, currentEnd * 1000);
});

test("first payment is honoured even before Razorpay reports the subscription active", async (t) => {
  const d = db();
  const env = { DB: d, ...billing };
  mockRazorpay(t, { status: "authenticated" });
  await handleAPI(req("/billing/subscribe", {}), env);
  const signature = await hmacHex("rzp_test_secret", "pay_ABC123456|sub_NEW123456");
  const result = await (await handleAPI(req("/billing/verify", {
    razorpay_payment_id: "pay_ABC123456", razorpay_subscription_id: "sub_NEW123456", razorpay_signature: signature,
  }), env)).json();
  assert.equal(result.active, true);
  assert.ok(result.paidUntil > Date.now() + 30 * 86400000);
});

async function webhook(env, event, secret = billing.RAZORPAY_WEBHOOK_SECRET) {
  const body = JSON.stringify(event);
  return handleRazorpayWebhook(new Request("https://firstrole.test/billing/razorpay-webhook", {
    method: "POST",
    headers: { "x-razorpay-signature": await hmacHex(secret, body), "content-type": "application/json" },
    body,
  }), env);
}

test("signed renewal webhooks extend access; unsigned or foreign ones change nothing", async () => {
  const d = db();
  const env = { DB: d, ...billing };
  d.sql.prepare("INSERT INTO subscriptions VALUES (?,?,?,?,?,?,?)")
    .run("sub_NEW123456", "student", "active", Date.now() + 1000, Date.now(), Date.now(), "{}");
  const nextEnd = Math.floor(Date.now() / 1000) + 60 * 86400;
  const charged = { event: "subscription.charged", payload: { subscription: { entity: {
    id: "sub_NEW123456", status: "active", plan_id: "plan_firstrole99", current_end: nextEnd } } } };

  assert.equal((await webhook(env, charged, "wrong-secret")).status, 401);
  assert.ok(d.sql.prepare("SELECT paid_until FROM subscriptions").get().paid_until < nextEnd * 1000);

  assert.equal((await webhook(env, charged)).status, 200);
  assert.equal(d.sql.prepare("SELECT paid_until FROM subscriptions").get().paid_until, nextEnd * 1000);

  // A halted subscription keeps what was paid but gains nothing.
  const halted = structuredClone(charged);
  halted.event = "subscription.halted";
  Object.assign(halted.payload.subscription.entity, { status: "halted", current_end: nextEnd + 30 * 86400 });
  await webhook(env, halted);
  const row = d.sql.prepare("SELECT status, paid_until FROM subscriptions").get();
  assert.equal(row.status, "halted");
  assert.equal(row.paid_until, nextEnd * 1000);

  // Subscriptions for another plan on the same Razorpay account are ignored.
  const foreign = structuredClone(charged);
  Object.assign(foreign.payload.subscription.entity, { id: "sub_OTHER12345", plan_id: "plan_other",
    notes: { firstrole_owner: "intruder" } });
  assert.equal((await (await webhook(env, foreign)).json()).ignored, true);
  assert.equal(d.sql.prepare("SELECT COUNT(*) AS n FROM subscriptions").get().n, 1);
});

test("cancelling stops renewal but keeps the paid month", async (t) => {
  const d = db();
  const env = { DB: d, ...billing };
  const paidUntil = Date.now() + 10 * 86400000;
  d.sql.prepare("INSERT INTO subscriptions VALUES (?,?,?,?,?,?,?)")
    .run("sub_NEW123456", "student", "active", paidUntil, Date.now(), Date.now(), "{}");
  const calls = mockRazorpay(t);
  const result = await (await handleAPI(req("/billing/cancel", {}), env)).json();
  assert.ok(calls.some((call) => call.url.endsWith("/subscriptions/sub_NEW123456/cancel")));
  assert.equal(result.status, "cancelled");
  assert.equal(result.renews, false);
  assert.equal(result.active, true);
  assert.equal(result.paidUntil, paidUntil);
  assert.equal((await handleAPI(req("/billing/cancel", {}), env)).status, 409);
});
