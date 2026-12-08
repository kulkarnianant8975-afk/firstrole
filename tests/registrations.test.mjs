import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { handleAPI } from "../server/api.mjs";
import { sendRegistrationNotices } from "../server/registrations.mjs";
import { POLICY_VERSION } from "../server/legal.mjs";

function db() {
  const sql = new DatabaseSync(":memory:");
  for (const file of readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort())
    sql.exec(readFileSync("drizzle/" + file, "utf8"));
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
const req = (path, owner, email, name) => new Request("https://firstrole.test/api" + path, {
  headers: { "oai-authenticated-user-id": owner, "oai-authenticated-user-email": email,
    ...(name ? { "oai-authenticated-user-name": name } : {}) },
});
const env = (d, extra = {}) => ({ DB: d, FIRSTROLE_STAFF_EMAILS: "staff@institute.test", ...extra });

test("each student sign-in is recorded once and only staff can list them", async () => {
  const d = db();
  await handleAPI(req("/state", "google:1", "Priya@Example.com", "Priya Patil"), env(d));
  await handleAPI(req("/state", "google:1", "priya@example.com", "Priya Patil"), env(d));
  await handleAPI(req("/state", "google:2", "rahul@example.com", "Rahul Jadhav"), env(d));
  await handleAPI(req("/state", "google:9", "staff@institute.test", "Staff"), env(d));

  assert.equal((await handleAPI(req("/students", "google:1", "priya@example.com"), env(d))).status, 428);
  d.sql.prepare("UPDATE students SET accepted_version=? WHERE owner='google:1'").run(POLICY_VERSION);
  const denied = await handleAPI(req("/students", "google:1", "priya@example.com"), env(d));
  assert.equal(denied.status, 403);
  const listed = await (await handleAPI(req("/students", "google:9", "staff@institute.test"), env(d))).json();
  assert.deepEqual(listed.students.map((s) => [s.name, s.email, s.visits]).sort(),
    [["Priya Patil", "priya@example.com", 2], ["Rahul Jadhav", "rahul@example.com", 1]]);
  assert.equal(listed.notices, false);
});

test("staff get one email listing new students, and each student only once", async () => {
  const d = db();
  await handleAPI(req("/state", "google:1", "priya@example.com", "Priya <Patil>"), env(d));
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return new Response("{}"); };
  try {
    const config = env(d, { RESEND_API_KEY: "k", FIRSTROLE_ALERT_FROM: "FirstRole <jobs@example.com>" });
    assert.deepEqual(await sendRegistrationNotices(d, config), { sent: 1 });
    assert.deepEqual(await sendRegistrationNotices(d, config), { sent: 0 });
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].body.to, ["staff@institute.test"]);
    assert.match(sent[0].body.subject, /1 new student/);
    assert.match(sent[0].body.html, /Priya &lt;Patil&gt;/);
    assert.match(sent[0].body.text, /priya@example.com/);
    assert.deepEqual(await sendRegistrationNotices(d, { DB: d }), { skipped: true });
  } finally {
    globalThis.fetch = realFetch;
  }
});
