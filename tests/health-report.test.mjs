import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sendHealthReport, healthProblems, healthNumbers } from "../scripts/health-report.mjs";
import { logAgentStep } from "../server/agent-report.mjs";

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

test("the email says what the free engine did, how many companies it watches, and names a dead search service", async () => {
  const d = db();
  const hour = 3600_000;
  // Three hourly cycles in the last day.
  for (const [ago, checked] of [[1, 120], [2, 80], [3, 60]]) {
    const cycle = now - ago * hour;
    await logAgentStep(d, { cycle, step: "research", now: cycle, result: { researched: 0,
      searchDown: "The web search service's prepaid credit is used up (HTTP 402). Top it up to bring web discovery and lead research back." } });
    await logAgentStep(d, { cycle, step: "leadFeeds", now: cycle, result: { posts: 4, published: 1, held: 1, companies: 2 } });
    await logAgentStep(d, { cycle, step: "companies", now: cycle, result: { checked, onSystems: checked / 2, published: 1,
      found: { added: 0, searches: 0 }, fromAlerts: { tried: 30, found: 10, onSystems: 2 } } });
  }
  const add = (id, careers, due) => d.sql.prepare("INSERT INTO companies VALUES (?,?,?,?,?,?,?,?,?)")
    .run(id, id, `https://${id}.example/`, careers, "agent", "ok", 0, due ? 0 : now + hour, "{}");
  add("a", "https://a.keka.com/careers", false);
  add("b", "https://b.zohorecruit.in/jobs/Careers", false);
  add("c", null, true);
  d.sql.prepare("INSERT INTO companies VALUES ('x','x','https://x.example/',NULL,'agent','duplicate',0,0,'{}')").run();
  // Newly found companies not read yet are in line, not overdue: AI page reads set their pace.
  d.sql.prepare("INSERT INTO companies VALUES ('n1','n1','https://n1.example/',NULL,'alert','new',0,0,'{}')").run();
  d.sql.prepare("INSERT INTO companies VALUES ('n2','n2','https://n2.example/',NULL,'search','waiting',0,0,'{}')").run();
  const today = await healthNumbers(d, env, { now });
  assert.deepEqual([today.engine.cycles, today.engine.companiesChecked, today.engine.onSystems, today.engine.namesTried, today.engine.namesOnSystems,
    today.engine.blogPosts, today.engine.blogPublished], [3, 260, 130, 90, 6, 12, 3]);
  assert.deepEqual(today.directory, { total: 5, keka: 1, zoho: 1, due: 1, queued: 2 });
  assert.match(today.engine.searchDown, /HTTP 402/);
  const problems = healthProblems({ ...today, agentActivity: 40, live: 30, newLive: 3, backup: { ageHours: 5 } }, { live: 30 });
  assert.equal(problems.length, 3);
  // None of the priority tracks' jobs is live in this empty database: that is said first.
  assert.match(problems[0], /No Data Science or Data Analyst job is live/);
  assert.match(problems[1], /prepaid credit is used up.*keeps working from the companies it watches/);
  assert.match(problems[2], /ran only 3 of its 24 hourly cycles/);
  // A healthy day: every cycle ran, search works, few companies waiting.
  assert.deepEqual(healthProblems({ agentActivity: 40, live: 30, newLive: 3, backup: { ageHours: 5 }, engineErrors: [],
    engine: { cycles: 24, searchDown: null }, directory: { total: 900, due: 40 } }, { live: 30 }), []);
  assert.match(healthProblems({ agentActivity: 40, live: 30, newLive: 3, backup: { ageHours: 5 }, engineErrors: [],
    engine: { cycles: 24, searchDown: null }, directory: { total: 900, due: 500 } }, { live: 30 }).join(" "), /500 of 900 watched companies are waiting/);
});
