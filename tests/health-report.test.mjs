import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sendHealthReport, healthProblems } from "../scripts/health-report.mjs";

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
// 10:00 India time.
const now = Date.parse("2026-12-14T04:30:00Z");
const env = { RESEND_API_KEY: "test", FIRSTROLE_ALERT_FROM: "1St-Role <alerts@example.com>", FIRSTROLE_STAFF_EMAILS: "owner@example.com" };

test("the daily health email goes out once a day and lists what needs attention", async () => {
  const d = db();
  const home = mkdtempSync(join(tmpdir(), "health-"));
  mkdirSync(join(home, "backups"));
  writeFileSync(join(home, "backups", "firstrole-2026-12-14.sqlite"), "x");
  const sent = [];
  const send = async (url, options) => { sent.push(JSON.parse(options.body)); return new Response("{}"); };
  const result = await sendHealthReport(d, env, { dbPath: join(home, "firstrole.sqlite"), now, send });
  assert.equal(result.sent, true);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to, ["owner@example.com"]);
  assert.match(sent[0].subject, /0 live jobs · \d+ to check/);
  assert.match(sent[0].text, /research agent made no searches/);
  assert.match(sent[0].text, /Only 0 jobs are live/);
  assert.ok(existsSync(join(home, "reports", "health-2026-12-14.json")));
  // Not again the same day; and not before 08:00 India time.
  assert.equal((await sendHealthReport(d, env, { dbPath: join(home, "firstrole.sqlite"), now: now + 3600_000, send })).skipped, "sent today");
  assert.equal((await sendHealthReport(d, env, { dbPath: join(home, "firstrole.sqlite"), now: now + 20 * 3600_000, send })).skipped, "before 08:00 IST");
  assert.equal(sent.length, 1);
});

test("a failed send is retried at the next run", async () => {
  const home = mkdtempSync(join(tmpdir(), "health-"));
  const result = await sendHealthReport(db(), env, { dbPath: join(home, "firstrole.sqlite"), now, send: async () => new Response("no", { status: 500 }) });
  assert.equal(result.sent, false);
  assert.ok(!existsSync(join(home, "reports", "health-2026-12-14.json")));
});

test("a fall in live jobs and an old backup are problems; a healthy day has none", () => {
  const base = { agentActivity: 40, live: 30, newLive: 3, backup: { ageHours: 5 }, engineErrors: [] };
  assert.deepEqual(healthProblems(base, { live: 31 }), []);
  const bad = healthProblems({ ...base, live: 18, backup: { ageHours: 50 }, engineErrors: ["research: Brave 429"] }, { live: 30 });
  assert.equal(bad.length, 3);
  assert.match(bad.join(" "), /fell from 30 to 18/);
});
