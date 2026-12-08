import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, utimesSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleAPI } from "../server/api.mjs";
import { handleAuth } from "../server/auth.mjs";
import { POLICY_VERSION } from "../server/legal.mjs";
import { backupDaily } from "../scripts/backup.mjs";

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
function req(path, body, owner = "google:7") {
  const raw = body === undefined ? undefined : JSON.stringify(body);
  return new Request("https://firstrole.test/api" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "oai-authenticated-user-id": owner,
      "oai-authenticated-user-email": "asha@example.com",
      "oai-authenticated-user-name": "Asha More",
      origin: "https://firstrole.test",
      "content-type": "application/json",
      ...(raw ? { "content-length": String(raw.length) } : {}),
    },
    ...(raw === undefined ? {} : { body: raw }),
  });
}
const call = async (env, ...args) => {
  const response = await handleAPI(req(...args), env);
  return { status: response.status, body: await response.json() };
};

test("a student must accept the current policies before seeing or changing anything", async () => {
  const d = db();
  const env = { DB: d, FIRSTROLE_FREE_TRIAL: "1" };
  const first = await call(env, "/state");
  assert.equal(first.body.consentRequired, true);
  assert.equal(first.body.consent.version, POLICY_VERSION);
  assert.deepEqual(first.body.jobs, []);
  assert.equal((await call(env, "/jobs")).status, 428);
  assert.equal((await call(env, "/profile", { track: "Java Developer" })).status, 428);
  assert.equal((await call(env, "/applications")).status, 428);

  assert.equal((await call(env, "/consent", { version: POLICY_VERSION, agree: true, adult: false })).status, 400);
  assert.equal((await call(env, "/consent", { version: "2020-01-01", agree: true, adult: true })).status, 409);
  const accepted = await call(env, "/consent", { version: POLICY_VERSION, agree: true, adult: true });
  assert.equal(accepted.body.accepted, true);
  const after = await call(env, "/state");
  assert.equal(after.body.consentRequired, undefined);
  assert.equal(after.body.consent.accepted, true);
  assert.equal((await call(env, "/jobs")).status, 200);

  // A new policy version asks everyone again.
  d.sql.prepare("UPDATE students SET accepted_version='2026-01-01'").run();
  assert.equal((await call(env, "/state")).body.consentRequired, true);
});

test("a student can download all their data and delete it, without touching anyone else", async () => {
  const d = db();
  const env = { DB: d, FIRSTROLE_FREE_TRIAL: "1" };
  for (const owner of ["google:7", "google:8"]) {
    await call(env, "/state", undefined, owner);
    await call(env, "/consent", { version: POLICY_VERSION, agree: true, adult: true }, owner);
    await call(env, "/profile", { track: "Java Developer", location: "Pune", remote: false, college: "Shivaji College" }, owner);
    d.sql.prepare("INSERT INTO saved (id, owner, job_id, created_at) VALUES (?,?,?,?)").run("s-" + owner, owner, "job-1", 1);
    d.sql.prepare("INSERT INTO applications VALUES (?,?,?,?,?,?)").run("a-" + owner, owner, "job-1", "applied", 2,
      JSON.stringify({ notes: "Called HR" }));
    d.sql.prepare("INSERT INTO resumes VALUES (?,?,?,?,?)").run(owner, "cv.pdf", 5, 3, new Uint8Array([37, 80, 68, 70, 45]));
  }
  const exported = await handleAPI(req("/account/export"), env);
  assert.match(exported.headers.get("content-disposition"), /attachment/);
  const data = await exported.json();
  assert.equal(data.account.email, "asha@example.com");
  assert.equal(data.account.acceptedPolicyVersion, POLICY_VERSION);
  assert.equal(data.profile.college, "Shivaji College");
  assert.equal(data.applications[0].notes, "Called HR");
  assert.equal(data.savedJobs.length, 1);
  assert.equal(data.resume.fileName, "cv.pdf");

  assert.equal((await call(env, "/account/delete", { confirm: "delete" })).status, 400);
  const gone = await call(env, "/account/delete", { confirm: "DELETE" });
  assert.equal(gone.body.deleted, true);
  for (const table of ["students", "preferences", "saved", "applications", "resumes"]) {
    assert.equal(d.sql.prepare(`SELECT COUNT(*) n FROM ${table} WHERE owner='google:7'`).get().n, 0, table);
    assert.equal(d.sql.prepare(`SELECT COUNT(*) n FROM ${table} WHERE owner='google:8'`).get().n, 1, table);
  }
  // Signing in again starts over as a new student who must accept again.
  assert.equal((await call(env, "/state")).body.consentRequired, true);
});

test("deleting an account first stops a renewing subscription", async () => {
  const d = db();
  const env = { DB: d };
  await call(env, "/state");
  d.sql.prepare("INSERT INTO subscriptions VALUES (?,?,?,?,?,?,?)").run("sub_1", "google:7", "active", Date.now() + 1e9, 1, 1, "{}");
  // Billing keys are missing, so the subscription cannot be stopped and nothing is deleted.
  assert.equal((await call(env, "/account/delete", { confirm: "DELETE" })).status, 503);
  assert.equal(d.sql.prepare("SELECT COUNT(*) n FROM students").get().n, 1);
});

test("policy pages are public and the backup job removes old pre-deploy copies", async () => {
  for (const path of ["/privacy", "/terms", "/refunds", "/contact"]) {
    const page = await handleAuth(new Request("https://firstrole.test" + path), {});
    assert.equal(page.status, 200, path);
    assert.match(await page.text(), /FirstRole/);
  }
  const dir = mkdtempSync(join(tmpdir(), "firstrole-backup-"));
  const dbPath = join(dir, "firstrole.sqlite");
  const live = new DatabaseSync(dbPath);
  live.exec("CREATE TABLE jobs (id TEXT)");
  live.close();
  const now = Date.now();
  writeFileSync(join(dir, "pre-deploy-old.sqlite"), "x");
  writeFileSync(join(dir, "pre-deploy-new.sqlite"), "x");
  utimesSync(join(dir, "pre-deploy-old.sqlite"), new Date(now - 40 * 86400000), new Date(now - 40 * 86400000));
  await backupDaily({ dbPath, now });
  assert.equal(existsSync(join(dir, "pre-deploy-old.sqlite")), false);
  assert.equal(existsSync(join(dir, "pre-deploy-new.sqlite")), true);
});
