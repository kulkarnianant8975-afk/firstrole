// Data Science and Data Analyst are the owner's main priority: their titles are
// read widely, and their leads, company names and companies go first for the
// agent's time, the name lookups and the page reads.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { roleFor, PRIORITY_TRACKS, TRACKS } from "../server/policy.mjs";
import { checkCompanies, findAlertCompanies } from "../server/company-finder.mjs";
import { agentLeads, getBrief } from "../server/agent-tools.mjs";
import { healthNumbers, healthProblems } from "../scripts/health-report.mjs";
import dataEmployers from "../config/data-employers.json" with { type: "json" };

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
const env = { FIRSTROLE_AUTO_APPROVE_OFFICIAL: "1", FIRSTROLE_PAGE_PAUSE_MS: "0" };
const DAY = 86400000;
const html = (body) => new Response(body, { headers: { "content-type": "text/html" } });
const serve = (t, pages, seen = []) => t.mock.method(globalThis, "fetch", async (input) => {
  const url = String(input).split("#")[0];
  seen.push(url);
  const body = typeof pages === "function" ? pages(url) : pages[url];
  return body === undefined ? new Response("not found", { status: 404 }) : body instanceof Response ? body : html(body);
});
const company = (d, id, source, due = 0, payload = "{}", status = "new") => d.sql.prepare("INSERT INTO companies VALUES (?,?,?,?,?,?,?,?,?)")
  .run(id, id + " Software", `https://${id}.example/`, `https://${id}.example/careers`, source, status, 0, due, payload);
const saved = (d, id) => JSON.parse(d.sql.prepare("SELECT payload FROM companies WHERE id=?").get(id).payload);
const lead = (d, id, title, name, location = "Pune, Maharashtra, India") => d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)")
  .run(id, "review", Date.now(), JSON.stringify({ id, title, company: name, location, official: false, status: "review",
    discoveryUrl: `https://www.linkedin.com/jobs/view/${id}/`, sourceKind: "job-alert-email", checkedAt: Date.now() }));
const posting = (title, description) => ({ "@context": "https://schema.org", "@type": "JobPosting", title,
  description, employmentType: "FULL_TIME", datePosted: new Date(Date.now() - 2 * DAY).toISOString().slice(0, 10),
  hiringOrganization: { name: "Kizora Software" }, jobLocation: { address: { addressLocality: "Pune", addressCountry: "IN" } } });
const careers = (name, ...postings) => `<html><head><title>Careers | ${name}</title>${postings.map((item) =>
  `<script type="application/ld+json">${JSON.stringify(item)}</script>`).join("")}</head><body><h1>Careers at ${name}</h1></body></html>`;

test("the two data tracks take the titles data freshers are hired under, and leave other work alone", () => {
  assert.deepEqual(PRIORITY_TRACKS, ["Data Science", "Data Analyst"]);
  assert.ok(PRIORITY_TRACKS.every((track) => TRACKS.includes(track)));
  const tools = "You will write SQL queries and build Excel dashboards and weekly reports.";
  const track = (title, description = "") => roleFor(title, description);
  for (const title of ["Data Analyst", "Junior Data Analyst", "Data Analytics Trainee", "Associate - Data Analytics", "Analytics Associate",
    "Trainee - Analytics", "Reporting Analyst", "Product Analyst", "Power BI Developer", "MSBI Developer", "Looker Developer", "SQL Developer",
    "PL/SQL Developer", "SQL Server Developer (Fresher)", "Junior Database Developer", "Statistical Programmer"])
    assert.equal(track(title), "Data Analyst", title);
  for (const title of ["Data Scientist", "Trainee Decision Scientist", "Machine Learning Engineer", "AI Engineer", "Gen AI Developer", "AI Analyst",
    "ML Researcher", "Prompt Engineer Freshers", "Data Engineer", "ETL Developer", "PySpark Developer", "Databricks Engineer", "Snowflake Developer"])
    assert.equal(track(title), "Data Science", title);
  // An analyst or MIS title is data work only when the page names two data tools.
  assert.deepEqual([track("Analyst", tools), track("Research Analyst", tools), track("MIS Executive", tools), track("Analyst"), track("MIS Executive"),
    track("Analyst", "You will prepare reports.")], ["Data Analyst", "Data Analyst", "Data Analyst", null, null, null]);
  // Other kinds of analyst, other stacks, and work that only sounds like data.
  for (const title of ["Financial Analyst", "Service Desk Analyst", "Business Systems Analyst", "Quality Analyst", "Security Analyst"])
    assert.equal(track(title, tools), null, title);
  assert.deepEqual(["Java/SQL Developer", "Java ETL Developer", "Oracle EBS PL/SQL Developer", "Data Entry Operator", "Database Administrator", "AI Trainer",
    "AI Security Engineer", "Data Network Engineer", "HR Operations & Analytics Executive", "Analytics Manager"].map((title) => track(title)),
    ["Java Developer", "Java Developer", null, null, null, null, null, null, null, null]);
  assert.equal(track("Python Developer"), "Python Developer");
});

test("data-track leads reach the agent first, with ordinary titles too; other tracks still need an entry title", () => {
  const now = Date.now();
  const row = (id, title, name, checkedAt = now) => ({ id, title, company: name, location: "Pune, India", official: false, status: "review",
    discoveryUrl: `https://www.linkedin.com/jobs/view/${id}/`, checkedAt });
  const leads = agentLeads([
    row("1", "Java Developer", "Kizora Software"),
    row("2", "Java Developer Fresher", "Kizora Software"),
    row("3", "Data Analyst", "Datawise Analytics", now - 2 * DAY),
    row("4", "Junior Data Scientist", "Modelworks"),
    row("5", "Data Analyst", "Infosys"),
    row("6", "Senior Data Analyst", "Datawise Analytics"),
    row("7", "Data Analyst - Fresher", "Infosys"),
  ], env, now);
  // Fresher-titled data leads, then other data leads, then the other tracks. A large
  // employer's lead still needs a fresher title, and a senior title never comes.
  assert.deepEqual(leads.map(({ job, priority }) => [job.id, priority]), [["7", true], ["4", true], ["3", true], ["2", false]]);
});

test("names seen with a data vacancy and the starter list are looked up first, and their companies are marked", async (t) => {
  const d = db();
  for (let i = 0; i < 4; i++) lead(d, "j" + i, "Java Developer", `Javaworks${i} Technologies`);
  lead(d, "a1", "Data Analytics Trainee", "Insightly Labs");
  const home = (name) => `<title>${name} | Analytics and software</title><h1>${name}</h1><p>${"We build software and data products for clients in Pune. ".repeat(8)}</p>`;
  const tried = [];
  serve(t, (url) => url.includes(".keka.com/") ? new Response(null, { status: 302, headers: { location: "/careers/Content/TenantNotFound.html" } })
    : url.includes("zohorecruit") ? "<title>Page does not exist</title>"
    : url === "https://datawise.example/" ? home("Datawise Analytics") : url === "https://insightlylabs.com/" ? home("Insightly Labs") : undefined, tried);
  // Room for two lookups only: the listed employer and the data lead's company take them.
  const result = await findAlertCompanies(d, env, { limit: 2, employers: [{ name: "Datawise Analytics", website: "https://datawise.example/" }] });
  assert.deepEqual(result, { learned: 5, tried: 2, found: 2, onSystems: 0, priorityTracks: 2 });
  assert.deepEqual(d.sql.prepare("SELECT name, website, source, json_extract(payload,'$.dataEmployer') AS data FROM companies ORDER BY name").all().map((c) => Object.values(c)), [
    ["Datawise Analytics", "https://datawise.example/", "list", 1], ["Insightly Labs", "https://insightlylabs.com/", "alert", 1]]);
  assert.equal(d.sql.prepare("SELECT COUNT(*) AS n FROM company_names WHERE status='new'").get().n, 4);
  // The starter list itself: names with addresses, no duplicates.
  assert.ok(dataEmployers.length >= 40 && dataEmployers.every((item) => item.name && /^https:\/\//.test(item.website)));
  assert.equal(new Set(dataEmployers.map((item) => item.name.toLowerCase())).size, dataEmployers.length);
});

test("a company whose page lists a data vacancy is marked, keeps the mark, and is read before the others", async (t) => {
  const d = db();
  company(d, "plain", "sheet");
  company(d, "data", "sheet");
  const fresher = "Full-time role in Pune, India. Freshers are welcome. SQL, Excel and Power BI.";
  const seen = [];
  serve(t, { "https://data.example/careers": careers("data Software", posting("Data Analytics Trainee", fresher)),
    "https://plain.example/careers": careers("plain Software", posting("Java Developer", "Full-time role in Pune, India. Freshers are welcome. Java and SQL.")) }, seen);
  let counts = await checkCompanies(d, env);
  assert.equal(counts.published, 2);
  assert.deepEqual([saved(d, "data").dataEmployer, saved(d, "plain").dataEmployer], [1, null]);
  assert.equal(d.sql.prepare("SELECT json_extract(payload,'$.track') AS track FROM jobs WHERE json_extract(payload,'$.company')='data Software'").get().track, "Data Analyst");
  // Both are due again, the plain one for longer; with room for one, the data employer is read.
  d.sql.prepare("UPDATE companies SET next_check_at=CASE id WHEN 'plain' THEN 1 ELSE 2 END").run();
  seen.length = 0;
  counts = await checkCompanies(d, env, { limit: 1 });
  assert.deepEqual([counts.checked, seen.some((url) => url.includes("data.example")), seen.some((url) => url.includes("plain.example"))], [1, true, false]);
  assert.equal(saved(d, "data").dataEmployer, 1);
});

test("the agent's brief names the priority tracks and lists their leads and companies first; the daily email reports them", async () => {
  const d = db();
  const now = Date.now();
  company(d, "plain", "sheet", now + DAY, "{}", "ok");
  company(d, "data", "sheet", now + DAY, JSON.stringify({ dataEmployer: 1 }), "ok");
  d.sql.prepare("UPDATE companies SET checked_at=CASE id WHEN 'plain' THEN 2 ELSE 1 END").run();
  lead(d, "l1", "Java Developer Fresher", "Kizora Software");
  lead(d, "l2", "Data Analyst", "Datawise Analytics");
  const brief = await getBrief(d, env, now);
  assert.deepEqual(brief.priority_tracks, ["Data Science", "Data Analyst"]);
  assert.match(brief.rules[0], /Data Science and Data Analyst come first/);
  assert.deepEqual(brief.watched_companies_with_openings.map((c) => [c.company, c.priority_track || false]), [["data Software", true], ["plain Software", false]]);
  assert.deepEqual(brief.leads_to_find_on_company_sites.map((l) => [l.title, l.priority_track || false]), [["Data Analyst", true], ["Java Developer Fresher", false]]);
  // The daily email: how the two tracks stand, and a warning when none of their jobs is live.
  const today = await healthNumbers(d, env, { now });
  assert.deepEqual(today.priority, { tracks: ["Data Science", "Data Analyst"], live: 0, newLive: 0, held: 0, leads: 1 });
  assert.ok(healthProblems({ ...today, agentActivity: 40, live: 30, newLive: 3, backup: { ageHours: 5 }, engineErrors: [] }, { live: 30 })
    .some((problem) => /No Data Science or Data Analyst job is live/.test(problem)));
});

test("wording that sets only an upper limit on experience takes freshers; a limit on something else does not", async () => {
  const { assess } = await import("../server/policy.mjs");
  const job = (description, over = {}) => assess({ title: "Entry Data Analyst", track: "Data Analyst", official: true, sourceLinked: true, independentCheck: true,
    active: true, checkedAt: Date.now(), indiaEligible: true, employment: "Full-time", staffReviewed: true, description, ...over });
  const shown = (description) => { const result = job(description); return [result.status, result.experienceBand || null]; };
  // Two real postings that were being held.
  assert.deepEqual(shown("Fresh graduates or candidates with less than 2 years of experience are encouraged to apply. SQL and Excel."), ["verified", "0-2"]);
  assert.deepEqual(shown("Experience Range: Entry-level role with up to 2 years of experience in data engineering."), ["verified", "0-2"]);
  assert.deepEqual(shown("Up to 1 year of experience in analytics."), ["verified", null]);
  assert.deepEqual(shown("Less than 1 year of relevant work experience."), ["verified", null]);
  assert.deepEqual(shown("Maximum 2 years experience."), ["verified", "0-2"]);
  // Not an experience limit, a wider limit, or a second clause asking for more.
  assert.equal(job("Probation of up to 1 year. SQL and Excel.").reason, "Explicit zero-experience or fresher eligibility was not found.");
  assert.deepEqual(shown("Up to 3 years of experience."), ["verified", "0-3"]);
  assert.match(job("Up to 4 years of experience.").reason, /mixed range need review/);
  assert.match(job("Less than 2 years of experience, or 5+ years of experience in consulting.").reason, /mixed range need review/);
  assert.match(job("Minimum 1 year and up to 2 years of experience.").reason, /mixed range need review/);
});

test("while many newly found companies wait to be read, only names from the priority tracks are looked up", async (t) => {
  const d = db();
  for (let i = 0; i < 150; i++) d.sql.prepare("INSERT INTO companies VALUES (?,?,?,?,?,?,?,?,?)")
    .run("q" + i, "Queued " + i, `https://queued${i}.example/`, null, "alert", "new", 0, 0, "{}");
  lead(d, "j1", "Java Developer", "Javaworks Technologies");
  lead(d, "a1", "Junior Data Analyst", "Insightly Labs");
  const tried = [];
  serve(t, (url) => url.includes(".keka.com/") ? new Response(null, { status: 302, headers: { location: "/careers/Content/TenantNotFound.html" } })
    : url.includes("zohorecruit") ? "<title>Page does not exist</title>" : undefined, tried);
  const result = await findAlertCompanies(d, env, { employers: [] });
  assert.deepEqual(result, { learned: 2, tried: 1, found: 0, onSystems: 0, priorityTracks: 1, paused: 150 });
  assert.equal(tried.some((url) => url.includes("javaworks")), false);
  assert.deepEqual(d.sql.prepare("SELECT key, status FROM company_names ORDER BY key").all().map((row) => [row.key, row.status]),
    [["insightly labs", "not-found"], ["javaworks technologies", "new"]]);
});
