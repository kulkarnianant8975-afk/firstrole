// Oracle Recruiting Cloud careers sites (EXL, eClerx) read as data, and the rules
// the owner widened on 30 Dec 2026: 0–3 years is shown, marked.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { oracleSiteOf, oracleBoard, inspectOracle, oracleJobUrl, oracleTrack, resetOracle } from "../server/oracle-hcm.mjs";
import { RateLimited, resetSystems } from "../server/hiring-systems.mjs";
import { checkCompanies } from "../server/company-finder.mjs";
import { getBrief, confirmFullTime, readPage } from "../server/agent-tools.mjs";
import { sameJob, visible, FULL_TIME_UNSTATED } from "../server/policy.mjs";

const HOST = "fa-test-saasfaprod1.fa.ocs.oraclecloud.com";
const BOARD = `${HOST}/CX_2`;
const env = { FIRSTROLE_PAGE_PAUSE_MS: "0", FIRSTROLE_AUTO_APPROVE_OFFICIAL: "1" };
const day = (n) => new Date(Date.now() - n * 86400000 + 330 * 60000).toISOString().slice(0, 10);
const listItem = (id, title, over = {}) => ({ Id: String(id), Title: title, PostedDate: day(3), PrimaryLocationCountry: "IN",
  PrimaryLocation: "Gurugram, Haryana, India", secondaryLocations: [], ...over });
const detail = (id, title, over = {}) => ({ Id: String(id), Title: title, ExternalPostedStartDate: day(3) + "T06:00:00+00:00",
  PrimaryLocation: "Gurugram, Haryana, India", PrimaryLocationCountry: "IN", secondaryLocations: [], skills: [{ Skill: "Advanced Excel" }],
  ExternalDescriptionStr: "<p>Build reports and dashboards in SQL, Excel and Power BI for business teams.</p>",
  ExternalQualificationsStr: "<p>Build reports and dashboards in SQL, Excel and Power BI for business teams.</p>",
  ExternalResponsibilitiesStr: "<p>Validate data and automate reporting.</p>",
  requisitionFlexFields: [{ Prompt: "Job Role", Value: "Data Ops/Data Analyst" }, { Prompt: "Experience (In Years)", Value: "0-3" }], ...over });

// list: the vacancies on the site; details: id → vacancy (a function is called on each read).
function oracle(t, list, details) {
  const robots = 404;
  const calls = { list: 0, detail: {}, all: [] };
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(String(input));
    calls.all.push(url.href);
    if (url.hostname !== HOST) return new Response("not found", { status: 404 });
    if (url.pathname === "/robots.txt") return typeof robots === "number" ? new Response("", { status: robots }) : new Response(robots);
    const finder = url.searchParams.get("finder") || "";
    if (url.pathname.endsWith("/recruitingCEJobRequisitions")) {
      calls.list++;
      const offset = Number(finder.match(/offset=(\d+)/)?.[1] || 0), limit = Number(finder.match(/limit=(\d+)/)?.[1] || 25);
      return Response.json({ items: [{ TotalJobsCount: list.length, requisitionList: list.slice(offset, offset + limit) }] });
    }
    if (url.pathname.endsWith("/recruitingCEJobRequisitionDetails")) {
      const id = finder.match(/Id="([^"]+)"/)?.[1];
      calls.detail[id] = (calls.detail[id] || 0) + 1;
      const found = typeof details[id] === "function" ? details[id](calls.detail[id]) : details[id];
      return Response.json({ items: found ? [found] : [] });
    }
    return new Response("not found", { status: 404 });
  });
  return calls;
}

test("an Oracle careers address names the site; other addresses do not", () => {
  assert.deepEqual(oracleSiteOf(`<a href="https://${HOST}/hcmUI/CandidateExperience/en/sites/CX_2/requisitions?location=India">Jobs</a>`),
    { host: HOST, site: "CX_2", board: BOARD, careersUrl: `https://${HOST}/hcmUI/CandidateExperience/en/sites/CX_2/jobs` });
  assert.equal(oracleSiteOf("https://objectstorage.ap-mumbai-1.oraclecloud.com/n/bucket/video.mp4"), null);
  assert.equal(oracleSiteOf("https://www.oracle.com/careers/"), null);
  assert.equal(oracleJobUrl(BOARD, "15714"), `https://${HOST}/hcmUI/CandidateExperience/en/sites/CX_2/job/15714`);
});

test("an Oracle site gives each vacancy's posting day and experience field; only titles that could be ours are opened", async (t) => {
  resetOracle();
  const list = [
    listItem(1, "Data Analyst (Advanced Excel and Power BI)"),
    listItem(2, "Senior Analyst"),
    listItem(3, "Data Analyst", { PrimaryLocationCountry: "PH", PrimaryLocation: "Manila, Philippines" }),
    listItem(4, "Analyst"),
    listItem(5, "Data Analyst"),
    listItem(6, "Data Engineer", { PostedDate: day(45) }),
    listItem(7, "Assistant Manager"),
  ];
  const calls = oracle(t, list, {
    1: detail(1, "Data Analyst (Advanced Excel and Power BI)"),
    // An "Analyst" whose work is not data work is outside our tracks.
    4: detail(4, "Analyst", { ExternalDescriptionStr: "<p>Resolve airline debit memos and follow up with agents.</p>", ExternalQualificationsStr: "",
      ExternalResponsibilitiesStr: "" }),
    5: detail(5, "Data Analyst", { requisitionFlexFields: [{ Prompt: "Experience (In Years)", Value: "3-6" }] }),
  });
  const board = await oracleBoard({ company: "EXL", board: BOARD, careerUrl: "https://www.exlservice.example/careers" }, env);
  // The senior title, the job abroad, the one posted 45 days ago and the manager are never opened.
  assert.deepEqual(Object.keys(calls.detail).sort(), ["1", "4", "5"]);
  assert.deepEqual([board.total, board.india, board.candidates, board.opened, board.more], [7, 5, 3, 3, false]);
  const by = Object.fromEntries(board.jobs.map((job) => [job.requisitionId, job]));
  assert.deepEqual(Object.keys(by).sort(), ["1", "5"]);
  const job = by[1];
  assert.deepEqual([job.id, job.company, job.track, job.location, job.provider, job.board, job.source],
    [`oracle:${BOARD}:1`, "EXL", "Data Analyst", "Gurugram, Haryana, India", "oracle", BOARD, "www.exlservice.example"]);
  assert.equal(job.officialUrl, `https://${HOST}/hcmUI/CandidateExperience/en/sites/CX_2/job/1`);
  assert.equal(job.postedDate, day(3));
  assert.deepEqual([job.experienceRequirements, job.experienceRange], ["0-3 years", { min: 0, max: 3 }]);
  // The same text pasted into two boxes is kept once.
  assert.equal(job.description.match(/Build reports/g).length, 1);
  assert.ok(job.skills.includes("Advanced Excel") && job.skills.includes("Power BI"));
  // The site never says full-time: held for that alone, with its second read done.
  assert.deepEqual([job.status, job.reason, job.independentCheck], ["review", FULL_TIME_UNSTATED, true]);
  assert.equal(calls.detail[1], 2);
  // 3–6 years is turned down on the first read and not read twice.
  assert.match(by[5].reason, /at least 3 years/);
  assert.equal(calls.detail[5], 1);
  // What was opened and is not ours is remembered, and not opened again for a week.
  assert.deepEqual(Object.keys(board.seen).sort(), ["4", "5"]);
  const again = await oracleBoard({ company: "EXL", board: BOARD }, env, { seen: board.seen });
  assert.deepEqual([again.opened, calls.detail[4], calls.detail[5]], [1, 1, 1]);
  const later = await oracleBoard({ company: "EXL", board: BOARD }, env, { seen: board.seen, now: Date.now() + 8 * 86400000 });
  assert.equal(later.opened >= 2, true);
});

test("at a business-process employer a plain Analyst is a data job only when the employer files it under data", () => {
  const tools = "Prepare reports in Excel and SQL, build dashboards in Power BI and share them with the team.";
  // The title names the data work: taken whatever the label, unless the label is finance or operations work.
  assert.equal(oracleTrack("Data Analyst (Advanced Excel and Power BI)", tools, "Data Analytics Data Management and Analytics-Data Ops/Data Analyst"), "Data Analyst");
  assert.equal(oracleTrack("Data Analyst", tools, ""), "Data Analyst");
  assert.equal(oracleTrack("Data Analyst", tools, "Finance Order to Cash-Collections"), null);
  // Real EXL vacancies: collections and accounts receivable staff called "Analyst".
  assert.equal(oracleTrack("Analyst", "Follow up with customers on outstanding invoices. " + tools, "Finance Order to Cash-Collections"), null);
  assert.equal(oracleTrack("Analyst", "Research and resolve customer deductions. " + tools, "Finance Back Office-Finance & Accounting"), null);
  assert.equal(oracleTrack("Associate - Business Analyst", "Manage outstanding receivables. " + tools, "Digital Order to Cash-Collections"), null);
  assert.equal(oracleTrack("Associate - Business Analyst", "Assist in developing software applications. " + tools, "Digital Application Development-Business Analyst"), null);
  // Filed under analytics: taken.
  assert.equal(oracleTrack("Associate - Business Analyst", tools, "Digital Business Analytics-Analytics"), "Data Analyst");
  assert.equal(oracleTrack("Analyst", tools, "Finance Business Intelligence Group"), "Data Analyst");
  // No label at all (eClerx): a plain Analyst is not taken; an apprenticeship named in the text never is.
  assert.equal(oracleTrack("Analyst", tools, ""), null);
  assert.equal(oracleTrack("Data Analyst", "Job Title: Analyst_Apprentice Location: Mumbai. " + tools, ""), null);
  // Other tracks are not narrowed, except by a finance or operations label.
  assert.equal(oracleTrack("Java Developer", "Build services in Java and Spring Boot.", ""), "Java Developer");
  assert.equal(oracleTrack("Audit-QA Review-India", "Review policies. Manual testing of web apps and test cases.", "Premium Audit Premium Audit"), null);
});

test("a long Oracle list is opened a part at a time; a refused or rate-limited site is left alone", async (t) => {
  resetOracle();
  const list = Array.from({ length: 130 }, (_, i) => listItem(100 + i, "Data Analyst"));
  const details = Object.fromEntries(list.map((item) => [item.Id, detail(item.Id, "Data Analyst",
    { requisitionFlexFields: [{ Prompt: "Experience (In Years)", Value: "6-9" }] })]));
  const calls = oracle(t, list, details);
  const board = await oracleBoard({ company: "EXL", board: BOARD }, env, { maxDetails: 10 });
  assert.deepEqual([calls.list, board.opened, board.more, board.candidates], [2, 10, true, 130]);
  // robots.txt that forbids the list is honoured.
  resetOracle();
  t.mock.restoreAll();
  let listRead = false;
  t.mock.method(globalThis, "fetch", async (input) => {
    if (String(input) === "https://fa-shut-saasfaprod1.fa.ocs.oraclecloud.com/robots.txt") return new Response("User-agent: *\nDisallow: /hcmRestApi/\n");
    listRead = true;
    return Response.json({ items: [{ TotalJobsCount: 0, requisitionList: [] }] });
  });
  await assert.rejects(oracleBoard({ company: "Shut", board: "fa-shut-saasfaprod1.fa.ocs.oraclecloud.com/CX_9" }, env), /robots\.txt/);
  assert.equal(listRead, false);
  // HTTP 429: stop, and do not ask again for an hour.
  resetOracle();
  t.mock.restoreAll();
  let asked = 0;
  t.mock.method(globalThis, "fetch", async (input) => {
    if (String(input).endsWith("/robots.txt")) return new Response("", { status: 404 });
    asked++;
    return new Response("slow down", { status: 429 });
  });
  const other = "fa-busy-saasfaprod1.fa.ocs.oraclecloud.com/CX_1";
  await assert.rejects(oracleBoard({ company: "Busy", board: other }, env), RateLimited);
  await assert.rejects(oracleBoard({ company: "Busy", board: other }, env), RateLimited);
  assert.equal(asked, 1);
});

test("the second read of an Oracle vacancy: gone, changed or the same", async (t) => {
  resetOracle();
  let text = "<p>Build reports in SQL, Excel and Power BI.</p>";
  oracle(t, [], { 1: () => detail(1, "Data Analyst", { ExternalDescriptionStr: text, ExternalQualificationsStr: "", ExternalResponsibilitiesStr: "" }) });
  const first = await inspectOracle(BOARD, "1", "EXL", "https://www.exlservice.example/careers", env);
  assert.equal(first.independentCheck, true);
  assert.equal((await inspectOracle(BOARD, "1", "EXL", null, env, first.hash)).hash, first.hash);
  await assert.rejects(inspectOracle(BOARD, "999", "EXL", null, env), /absent from the employer's published jobs list/);
  t.mock.restoreAll();
  let reads = 0;
  oracle(t, [], { 1: () => detail(1, "Data Analyst", { ExternalDescriptionStr: `<p>Version ${++reads}. SQL and Excel.</p>` }) });
  await assert.rejects(inspectOracle(BOARD, "1", "EXL", null, env), /changed during the second check/);
});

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

test("a company whose careers page links to its Oracle site is read there; a 0–3 years job goes live once full-time is confirmed", async (t) => {
  resetOracle();
  resetSystems();
  const d = db();
  d.sql.prepare("INSERT INTO companies VALUES (?,?,?,?,?,?,?,?,?)")
    .run("exl", "EXL", "https://www.exlservice.example/", "https://www.exlservice.example/careers", "agent", "no-jobs", 0, 0, "{}");
  const list = [listItem(1, "Data Analyst (Advanced Excel and Power BI)"), listItem(2, "Data Analyst"), listItem(3, "Business Analyst", { PostedDate: day(20) })];
  const details = {
    1: detail(1, "Data Analyst (Advanced Excel and Power BI)"),
    2: detail(2, "Data Analyst", { requisitionFlexFields: [{ Prompt: "Experience (In Years)", Value: "3-6" }] }),
    // Posted 20 days ago, says full-time and 0–2 years: shown at once.
    3: detail(3, "Business Analyst", { ExternalPostedStartDate: day(20) + "T06:00:00+00:00", JobSchedule: "Full time",
      requisitionFlexFields: [{ Prompt: "Job Role", Value: "Business Analytics-Analytics" }, { Prompt: "Experience (In Years)", Value: "0-2" }] }),
  };
  const api = oracle(t, list, details);
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = String(input);
    if (url === "https://www.exlservice.example/robots.txt") return new Response("", { status: 404 });
    if (url === "https://www.exlservice.example/careers")
      return new Response(`<html><body><h1>Careers at EXL</h1><p>Join our analytics teams across India.</p>
        <a href="https://${HOST}/hcmUI/CandidateExperience/en/sites/CX_2/requisitions">Search jobs</a></body></html>`, { headers: { "content-type": "text/html" } });
    return real(input, init);
  });
  const counts = await checkCompanies(d, env);
  assert.deepEqual([counts.checked, counts.onSystems, counts.published, counts.held], [1, 1, 1, 1]);
  const stored = d.sql.prepare("SELECT status, payload FROM jobs ORDER BY json_extract(payload,'$.requisitionId')").all()
    .map((row) => ({ ...JSON.parse(row.payload), status: row.status }));
  // The 3–6 years job is noted, not stored.
  assert.deepEqual(stored.map((job) => [job.requisitionId, job.status]), [["1", "review"], ["3", "verified"]]);
  const [held, live] = stored;
  assert.deepEqual([live.experienceBand, visible(live), live.origin], ["0-2", true, "system:oracle"]);
  assert.equal(held.reason, FULL_TIME_UNSTATED);
  const row = d.sql.prepare("SELECT status, careers_url, payload FROM companies WHERE id='exl'").get();
  assert.deepEqual([row.status, row.careers_url, JSON.parse(row.payload).structured], ["ok", "https://www.exlservice.example/careers", "oracle"]);
  // The research agent sees the held job and confirms it is a regular full-time job.
  const brief = await getBrief(d, env);
  assert.deepEqual(brief.held_only_for_full_time.map((job) => job.title), ["Data Analyst (Advanced Excel and Power BI)"]);
  // Its page on the Oracle site is drawn by JavaScript; read_page gives the agent the vacancy's text.
  const page = await readPage(d, env, { url: held.officialUrl });
  assert.match(page.text, /Data Analyst \(Advanced Excel and Power BI\)/);
  assert.match(page.text, /Experience \(In Years\): 0-3 years/);
  assert.match(page.text, /Build reports and dashboards in SQL, Excel and Power BI/);
  const done = await confirmFullTime(d, env, { job_id: held.id, reason: "A regular analyst position in the Gurugram office with a reporting team." });
  assert.equal(done.outcome, "published");
  const after = JSON.parse(d.sql.prepare("SELECT payload FROM jobs WHERE id=?").get(held.id).payload);
  assert.deepEqual([after.status, after.experienceBand, after.quote], ["verified", "0-3", "Experience: 0-3 years"]);
  assert.ok(api.list >= 1);
});

test("a list page and a job page that write one place two ways are one job", () => {
  const job = (location, officialUrl) => ({ company: "ewallsolutions", title: "Python Developer", location, officialUrl });
  assert.equal(sameJob(job("Tamil Nadu TN India", "https://jobs.ewall.example/#python-developer"),
    job("Tamil Nadu, (IN) India", "https://jobs.ewall.example/jobs/detail/python-developer-40")), true);
  assert.equal(sameJob(job("Chennai", "https://jobs.ewall.example/a"), job("Madurai, India", "https://jobs.ewall.example/b")), false);
  assert.equal(sameJob(job("Mumbai", "https://jobs.ewall.example/a"), job("Navi Mumbai", "https://jobs.ewall.example/b")), false);
});
