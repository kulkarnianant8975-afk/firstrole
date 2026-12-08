import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { handleAPI } from "../server/api.mjs";
import { agentReport, logAgentStep, pruneAgentLog, nextCycleAt } from "../server/agent-report.mjs";
import { researchQueue } from "../server/lead-research.mjs";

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
// 15:00 India time on 8 Dec.
const NOW = Date.parse("2026-12-08T09:30:00Z");
const HOUR = 3600_000;
const lead = (id, title, extra = {}) => ({
  id, title, company: "Acme Labs", location: "Pune", official: false, status: "review",
  discoveryUrl: `https://www.linkedin.com/jobs/view/${id}`, checkedAt: NOW - HOUR, ...extra,
});
function addJob(d, job, firstSeen = job.checkedAt, kind = "job-alert-email") {
  d.sql.prepare("INSERT INTO jobs (id,status,checked_at,payload) VALUES (?,?,?,?)")
    .run(job.id, job.status, job.checkedAt, JSON.stringify(job));
  d.sql.prepare("INSERT INTO job_sources (id,job_id,source_url,source_kind,first_seen_at,last_seen_at) VALUES (?,?,?,?,?,?)")
    .run("src-" + job.id, job.id, job.discoveryUrl || job.officialUrl, kind, firstSeen, firstSeen);
}

test("the research queue checks fresher titles first, then named employers", async () => {
  const d = db();
  addJob(d, lead("a", "Software Engineer", { company: "Employer to confirm" }));
  addJob(d, lead("b", "Backend Engineer", { company: "Beta Corp" }));
  addJob(d, lead("c", "Graduate Trainee Engineer", { company: "Gamma Ltd" }));
  addJob(d, lead("d", "Old fresher role", { company: "Delta", checkedAt: NOW - 20 * 24 * HOUR }));
  const queue = await researchQueue(d, NOW);
  assert.deepEqual(queue.map((group) => group[0].lead.id), ["c", "b", "a"]);
});

test("the report counts found, screened, checked and published jobs per India day", async () => {
  const d = db();
  addJob(d, lead("w1", "Java Developer Fresher"));
  addJob(d, lead("x1", "Java Developer", { status: "rejected", reason: "Asks for 3 years" }));
  addJob(d, lead("r1", "Data Analyst", { status: "rejected",
    research: { checkedAt: NOW - HOUR, outcome: "rejected" } }));
  addJob(d, lead("n1", "Python Developer", { research: { checkedAt: NOW - HOUR, outcome: "needs-staff" } }));
  // Yesterday (India day), from a careers page, published by the agent.
  const yesterday = NOW - 24 * HOUR;
  addJob(d, { id: "o1", status: "verified", official: true, officialUrl: "https://acme.test/jobs/1", checkedAt: yesterday,
    reviewedBy: "auto-official-policy", research: { checkedAt: yesterday, outcome: "official" } }, yesterday, "official");
  d.sql.prepare("INSERT INTO search_log (query_key,kind,query,created_at) VALUES (?,?,?,?)").run("k1", "research", "q", NOW - 5 * HOUR);

  const env = { BRAVE_SEARCH_API_KEY: "set", FIRSTROLE_RESEARCH_SEARCHES_PER_DAY: "1", FIRSTROLE_AUTO_APPROVE_OFFICIAL: "1" };
  const report = await agentReport(d, env, NOW);
  const [today, before] = report.days;
  assert.equal(report.days.length, 7);
  assert.equal(today.day, "2026-12-08");
  assert.equal(today.found.total, 4);
  assert.equal(today.found.emails, 4);
  assert.equal(today.screenedOut, 1);
  assert.equal(today.checked.total, 2);
  assert.equal(today.checked.rejected, 1);
  assert.equal(today.checked.needsStaff, 1);
  assert.equal(before.found.careers, 1);
  assert.equal(before.checked.official, 1);
  assert.equal(before.published.agent, 1);
  assert.equal(report.totals.published, 1);
  assert.equal(report.queue.needsStaff, 1);
  assert.deepEqual(report.queue.toCheck, { total: 2, unsure: 1, noDescription: 0, notChecked: 1 });
  // w1 waits; n1 was researched within the retry window; x1 and r1 are rejected.
  assert.equal(report.queue.leads, 1);
  assert.equal(report.budgets.research.today, 1);
  assert.equal(report.budgets.research.reachedAt, NOW - 5 * HOUR);
  assert.ok(report.problems.some((p) => p.level === "warn" && /Daily check limit reached/.test(p.title)));
  // Nothing logged yet: the agent has never reported.
  assert.equal(report.health.state, "stopped");
  assert.equal(report.autoPublish, true);
});

test("cycles group logged steps and health follows the last report", async () => {
  const d = db();
  const cycle = NOW - 20 * 60_000;
  await logAgentStep(d, { cycle, step: "imap", result: { messages: 3, leads: 5, collected: 5, excluded: 2, held: 3 }, now: cycle + 1000 });
  await logAgentStep(d, { cycle, step: "research", result: { error: "boom" }, now: cycle + 2000 });
  await logAgentStep(d, { cycle: cycle - HOUR, step: "imap", result: { messages: 1 }, now: cycle - HOUR + 1000 });
  const report = await agentReport(d, { BRAVE_SEARCH_API_KEY: "set" }, NOW);
  assert.equal(report.health.state, "working");
  assert.equal(report.cycles.length, 2);
  assert.equal(report.cycles[0].steps.imap.excluded, 2);
  assert.equal(report.latest.imap.result.messages, 3);
  assert.ok(report.problems.some((p) => p.level === "error" && /Checking leads failed/.test(p.title) && /boom/.test(p.text)));

  assert.equal((await agentReport(d, {}, NOW + 2 * HOUR)).health.state, "late");
  assert.ok((await agentReport(d, {}, NOW + 2 * HOUR)).problems.some((p) => /Web search is not set up/.test(p.title)));
  assert.equal(await pruneAgentLog(d, NOW + 31 * 24 * HOUR), 3);
});

test("the next cycle is the top of the next India hour", () => {
  // 15:10 IST -> 16:00 IST (10:30 UTC).
  assert.equal(nextCycleAt(Date.parse("2026-12-08T09:40:00Z")), Date.parse("2026-12-08T10:30:00Z"));
});

test("only staff can read the agent report", async () => {
  const d = db();
  const req = (owner) => new Request("https://firstrole.test/api/agent", {
    headers: { "oai-authenticated-user-id": owner, "oai-authenticated-user-email": owner + "@example.com" },
  });
  const env = { DB: d, FIRSTROLE_STAFF_IDS: "tpo" };
  const staff = await handleAPI(req("tpo"), env);
  assert.equal(staff.status, 200);
  assert.ok(Array.isArray((await staff.json()).days));
  d.sql.prepare(`INSERT INTO students (owner,email,name,first_seen,last_seen,visits,accepted_version,accepted_at)
    VALUES ('kid','kid@example.com','Kid',0,0,1,?,0)`).run((await import("../server/legal.mjs")).POLICY_VERSION);
  assert.equal((await handleAPI(req("kid"), env)).status, 403);
});
