// Trust gates added after a job board got through under a company-like name
// (mailermen.com): a posting's age given in words, sites that say they are job
// sites, the one-time employer check for companies a program found, and one
// shared second read for a page that lists many vacancies.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { checkCompanies, findAlertCompanies, jobSiteSigns, isJobSite, employerConfirmed, companiesToConfirm, aiCapForNewCompanies } from "../server/company-finder.mjs";
import { indiaDayStart } from "../server/search-budget.mjs";
import { dropBoardJobs } from "../server/job-quality.mjs";
import { getBrief, submitJob, confirmEmployerSite } from "../server/agent-tools.mjs";
import { handleAPI, advanceDaily } from "../server/api.mjs";
import { healthNumbers } from "../scripts/health-report.mjs";
import { relativePosted, indiaDateDaysAgo, assess, visible, EMPLOYER_UNCONFIRMED } from "../server/policy.mjs";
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
const env = { FIRSTROLE_AUTO_APPROVE_OFFICIAL: "1", FIRSTROLE_PAGE_PAUSE_MS: "0" };
const DAY = 86400000;
const company = (d, id, name, website, careers, source, status = "new", payload = "{}") =>
  d.sql.prepare("INSERT INTO companies VALUES (?,?,?,?,?,?,?,?,?)").run(id, name, website, careers, source, status, 0, 0, payload);
const row = (d, id) => d.sql.prepare("SELECT * FROM companies WHERE id=?").get(id);
const due = (d) => d.sql.prepare("UPDATE companies SET next_check_at=0").run();
const jobs = (d) => d.sql.prepare("SELECT status, payload FROM jobs ORDER BY json_extract(payload,'$.title')").all()
  .map((item) => ({ ...JSON.parse(item.payload), status: item.status }));
const posting = (title, over = {}) => ({ "@context": "https://schema.org", "@type": "JobPosting", title,
  description: "Full-time role in Pune, India. Freshers are welcome. Java, SQL and problem solving.", employmentType: "FULL_TIME",
  datePosted: new Date(Date.now() - 2 * DAY).toISOString().slice(0, 10), hiringOrganization: { name: "Kizora Software" },
  jobLocation: { address: { addressLocality: "Pune", addressCountry: "IN" } }, ...over });
const careers = (...postings) => `<html><head><title>Careers | Kizora Software</title>${postings.map((item) =>
  `<script type="application/ld+json">${JSON.stringify(item)}</script>`).join("")}</head><body><h1>Careers at Kizora Software</h1></body></html>`;
const html = (body) => new Response(body, { headers: { "content-type": "text/html" } });
// As a real request does, the part after "#" is not sent.
const serve = (t, pages, seen = []) => t.mock.method(globalThis, "fetch", async (input) => {
  const url = String(input).split("#")[0];
  seen.push(url);
  const body = typeof pages === "function" ? pages(url) : pages[url];
  return body === undefined ? new Response("not found", { status: 404 }) : body instanceof Response ? body : html(body);
});
const gemini = (list) => Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({ jobs: list }) }] } }] });

test("a posting's age given in words is read as days; anything else is left alone", () => {
  const days = (text) => relativePosted(text)?.days ?? null;
  assert.deepEqual(["Posted 3 days ago", "posted today", "Posted yesterday", "Reposted 2 weeks ago", "Posted 1mo ago", "Published about 2 months ago",
    "Posted 30+ days ago", "Posted over 30 days ago", "Posted a month ago", "Date posted: 3d ago", "posted 5h ago", "Posted 1 year ago"].map(days),
    [3, 0, 1, 14, 31, 61, 31, 31, 31, 3, 0, 365]);
  // A month is always past the 30 days a job is shown.
  assert.ok(days("Posted 1mo ago") > 30);
  // Not about posting, or ambiguous ("3m" may be minutes or months): not read.
  assert.deepEqual(["Founded 5 years ago", "We posted record growth 3 years ago", "Posted 3m ago", "Opened our Pune office 2 years ago", ""].map(days),
    [null, null, null, null, null]);
  assert.deepEqual(relativePosted("Posted 3 days ago. Similar jobs: posted 1mo ago"), { days: 31, conflict: true });
  assert.equal(indiaDateDaysAgo(31, Date.parse("2026-12-27T22:00:00Z")), "2026-11-27");
});

test("a vacancy that says it was posted a month ago is not collected; one posted two days ago is shown with that date, for 30 days at most", async (t) => {
  const d = db();
  company(d, "co1", "Kizora Software", "https://kizora.example/", "https://kizora.example/careers", "sheet");
  const page = `<html><head><title>Careers | Kizora Software</title></head><body><h1>Current Openings</h1>
    <h2>Python Developer (Fresher)</h2><p>Kizora Software Pune Full-time. Freshers can apply. Skills: Python, Django and SQL. Posted 2mo ago</p>
    <h2>Java Developer (Fresher)</h2><p>Kizora Software Pune Full-time. Freshers can apply. Skills: Java, Spring and SQL. Posted 2 days ago</p>
    <footer>Baner Road, Pune, Maharashtra</footer></body></html>`;
  const read = (title, skills, age) => ({ title, company: "Kizora Software", location: "Pune", employment_type: "Full-time", url: "",
    experience_quote: "Freshers can apply.", excerpt: `Kizora Software Pune Full-time. Freshers can apply. Skills: ${skills}. Posted ${age}` });
  serve(t, (url) => url.includes("generativelanguage.googleapis.com")
    ? gemini([read("Python Developer (Fresher)", "Python, Django and SQL", "2mo ago"), read("Java Developer (Fresher)", "Java, Spring and SQL", "2 days ago")])
    : url === "https://kizora.example/careers" ? page : undefined);
  const counts = await checkCompanies(d, { ...env, GEMINI_API_KEY: "g" });
  assert.deepEqual([counts.published, counts.old, counts.held], [1, 1, 0]);
  const [job] = jobs(d);
  assert.deepEqual([job.title, job.status, job.postedDate, job.postedDateFrom],
    ["Java Developer (Fresher)", "verified", indiaDateDaysAgo(2), "relative"]);
  assert.match(JSON.parse(row(d, "co1").payload).log.find((entry) => entry.title.startsWith("Python")).result, /more than 4 days ago/);
  // A page can go on saying "2 days ago": the 30 days also count from when the job was first found.
  const later = Date.now() + 31 * DAY;
  const stale = assess({ ...job, checkedAt: later, postedDate: indiaDateDaysAgo(2, later) }, later);
  assert.equal(stale.status, "review");
  assert.match(stale.reason, /only says how long ago/);
});

const jobSite = `<html><head><title>HireNest — Find your next job</title>
  <meta name="description" content="We crawl startup and company career pages so every role sits in one free search."></head><body>
  <a href="/jobs">Jobs</a><a href="/companies">Companies</a><a href="/employer/login">Employer login</a>
  <a href="/companies/alpha-soft">Alpha Soft</a><a href="/companies/beta-labs">Beta Labs</a><a href="/companies/hirenest">HireNest</a>
  <a href="/jobs-in-pune">Pune</a><a href="/jobs-in-bengaluru">Bengaluru</a><a href="/categories/react-developer-jobs">React</a>
  <h2>Python Developer (Fresher)</h2><p>HireNest Pune Full-time. Freshers can apply. Python and SQL.</p><p>200+ open jobs 80+ companies</p></body></html>`;

test("a job site is known by what its own pages say, whatever it is called; one sign alone is not enough", () => {
  assert.deepEqual(jobSiteSigns(jobSite, "https://hirenest.example/"), ["it invites employers to post jobs", "it has a directory of companies",
    "it has pages of jobs by city or role", "it describes itself as a job site"]);
  assert.equal(isJobSite(jobSite, "https://hirenest.example/"), true);
  // A payroll product with an employer login, and a privacy line about collecting data.
  const payroll = `<title>Careers | PayNest</title><a href="/employer/login">Employer login</a><a href="/careers/python-developer">Python Developer</a>
    <p>We collect your details when you apply for jobs.</p>`;
  assert.deepEqual(jobSiteSigns(payroll, "https://paynest.example/careers"), ["it invites employers to post jobs"]);
  // A large employer's own careers site with pages by city.
  const large = `<title>BigBank Careers | Search jobs at BigBank</title><a href="/jobs-in-pune">Pune</a><a href="/jobs-in-chennai">Chennai</a>
    <a href="/technology-jobs">Technology</a><a href="/company/about">About</a><a href="/company/team">Team</a><a href="/company/news">News</a>`;
  assert.deepEqual(jobSiteSigns(large, "https://careers.bigbank.example/"), ["it has pages of jobs by city or role"]);
  assert.equal(isJobSite(payroll, "https://paynest.example/careers") || isJobSite(large, "https://careers.bigbank.example/"), false);
  // A company's page on a hiring system is never judged this way.
  assert.deepEqual(jobSiteSigns(jobSite, "https://jobs.lever.co/hirenest"), []);
});

test("a watched site whose pages say it is a job site is dropped, and the jobs it had shown leave the list", async (t) => {
  const d = db();
  company(d, "co1", "HireNest", "https://hirenest.example/", "https://hirenest.example/jobs", "agent", "ok");
  company(d, "co2", "Brillio", "https://jobs.lever.co/brillio", "https://jobs.lever.co/brillio", "feed", "not-employer");
  const live = (id, url, name) => d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)").run(id, "verified", Date.now(), JSON.stringify({
    id, title: "Python Developer (Fresher)", company: name, officialUrl: url, official: true, status: "verified" }));
  live("j1", "https://hirenest.example/categories/python-developer-jobs", "HireNest");
  // Another company on a shared hiring-system address is not touched, even when a row there was dropped.
  live("j2", "https://jobs.lever.co/othersoft/123", "Othersoft");
  serve(t, { "https://hirenest.example/jobs": jobSite });
  const counts = await checkCompanies(d, env);
  assert.deepEqual([counts.dropped, counts.published, counts.held], [1, 0, 0]);
  const dropped = row(d, "co1");
  assert.equal(dropped.status, "not-employer");
  assert.match(JSON.parse(dropped.payload).note, /job site, not an employer: it invites employers to post jobs/);
  assert.ok(dropped.next_check_at > Date.now() + 3000 * DAY);
  assert.equal(await dropBoardJobs(d), 1);
  assert.deepEqual(jobs(d).map((job) => [job.company, job.status]), [["HireNest", "rejected"], ["Othersoft", "verified"]]);
});

test("who vouches for a company: the owner's list, the agent, its own hiring-system account, or a one-time confirmation", () => {
  const known = (source, website, careers = null, payload = "{}") => employerConfirmed({ source, website, careers_url: careers, payload });
  assert.equal(known("sheet", "https://acme.example/"), true);
  assert.equal(known("agent", "https://acme.example/"), true);
  assert.equal(known("sitemap", "https://acme.example/"), true);
  for (const source of ["alert", "search", "research", "feed", "something-new"]) assert.equal(known(source, "https://acme.example/"), false, source);
  assert.equal(known("alert", "https://acme.keka.com/", "https://acme.keka.com/careers"), true);
  assert.equal(known("alert", "https://acme.zohorecruit.in/", "https://acme.zohorecruit.in/jobs/Careers"), true);
  assert.equal(known("feed", "https://jobs.lever.co/acme", "https://jobs.lever.co/acme"), true);
  assert.equal(known("alert", "https://acme.example/", null, JSON.stringify({ confirmed: { by: "claude-agent", at: 1 } })), true);
});

test("a company a program found shows nothing until the agent confirms it once; after that its jobs publish by themselves", async (t) => {
  const d = db();
  company(d, "co1", "Kizora Software", "https://kizora.example/", "https://kizora.example/careers", "alert");
  let page = careers(posting("Java Developer"));
  const seen = [];
  serve(t, (url) => url === "https://kizora.example/careers" ? page : url === "https://kizora.example/" ? "<title>Kizora Software</title><p>We build billing software.</p>" : undefined, seen);
  let counts = await checkCompanies(d, env);
  assert.deepEqual([counts.published, counts.held, counts.toConfirm], [0, 1, 1]);
  let [job] = jobs(d);
  assert.deepEqual([job.status, job.reason, job.employerUnconfirmed, job.companyId, visible(job)], ["review", EMPLOYER_UNCONFIRMED, true, "co1", false]);
  // Reading the same page again changes nothing.
  due(d);
  counts = await checkCompanies(d, env);
  assert.deepEqual([counts.published, jobs(d)[0].status], [0, "review"]);
  // The agent is shown the company, and the daily email counts it.
  const brief = await getBrief(d, env);
  assert.deepEqual(brief.companies_to_confirm, [{ company_id: "co1", company: "Kizora Software", website: "https://kizora.example/",
    careers_url: "https://kizora.example/careers", found_from: "alert",
    jobs: [{ job_id: job.id, title: "Java Developer", url: "https://kizora.example/careers#java-developer" }] }]);
  assert.deepEqual((await healthNumbers(d, env)).toConfirm, { companies: 1, jobs: 1, overdue: 0 });
  await assert.rejects(confirmEmployerSite(d, env, { company_id: "co1", employer: true, reason: "yes" }), /Say what you saw/);
  const result = await confirmEmployerSite(d, env, { company_id: "co1", employer: true,
    reason: "Kizora's own website: it describes its billing software and lists jobs in its own team." });
  assert.deepEqual([result.outcome, result.jobs.map((item) => [item.title, item.outcome])], ["confirmed", [["Java Developer", "published"]]]);
  [job] = jobs(d);
  assert.deepEqual([job.status, job.reviewedBy, job.employerUnconfirmed, visible(job)], ["verified", "claude-agent", undefined, true]);
  assert.equal(JSON.parse(row(d, "co1").payload).confirmed.by, "claude-agent");
  assert.equal(row(d, "co1").next_check_at, 0);
  assert.deepEqual((await getBrief(d, env)).companies_to_confirm, []);
  // From now on the company is read like any known employer: a new vacancy publishes in the same run,
  // and the confirmation survives the rewrite of the company's record.
  page = careers(posting("Java Developer"), posting("Python Developer", { description: "Full-time role in Pune, India. Freshers are welcome. Python, Django and SQL." }));
  counts = await checkCompanies(d, env);
  assert.deepEqual([counts.published, counts.toConfirm], [1, 0]);
  assert.deepEqual(jobs(d).map((item) => [item.title, item.status, item.reviewedBy]),
    [["Java Developer", "verified", "claude-agent"], ["Python Developer", "verified", "auto-official-policy"]]);
  assert.equal(JSON.parse(row(d, "co1").payload).confirmed.by, "claude-agent");
});

test("the agent says a found site is not an employer: it is dropped and its waiting jobs are removed", async (t) => {
  const d = db();
  company(d, "co1", "Kizora Software", "https://kizora.example/", "https://kizora.example/careers", "search");
  serve(t, { "https://kizora.example/careers": careers(posting("Java Developer")) });
  await checkCompanies(d, env);
  const result = await confirmEmployerSite(d, env, { company_id: "co1", employer: false,
    reason: "A recruitment agency: the page says it hires for client companies." });
  assert.deepEqual([result.outcome, result.jobs_removed], ["dropped", 1]);
  assert.equal(row(d, "co1").status, "not-employer");
  assert.match(JSON.parse(row(d, "co1").payload).note, /not an employer's own site: A recruitment agency/);
  assert.deepEqual(jobs(d).map((job) => job.status), ["rejected"]);
  assert.deepEqual((await getBrief(d, env)).companies_to_confirm, []);
  // It is not read again, so nothing comes back.
  assert.equal((await checkCompanies(d, env)).checked, 0);
  await assert.rejects(confirmEmployerSite(d, env, { company_id: "co1", employer: true, reason: "Looks like a company site after all." }),
    /already found not to be an employer/);
});

test("a member of staff approving a new company's job confirms the company in the same step", async (t) => {
  const d = db();
  company(d, "co1", "Kizora Software", "https://kizora.example/", "https://kizora.example/careers", "alert");
  serve(t, { "https://kizora.example/careers": careers(posting("Java Developer")) });
  await checkCompanies(d, env);
  const [held] = jobs(d);
  assert.equal(held.reason, EMPLOYER_UNCONFIRMED);
  const request = (path, body) => new Request("https://firstrole.test/api" + path, { method: "POST",
    headers: { "oai-authenticated-user-id": "owner", origin: "https://firstrole.test", "content-type": "application/json" }, body: JSON.stringify(body) });
  const api = { DB: d, FIRSTROLE_STAFF_IDS: "owner" };
  // The admin lists it as ready for a person, marked as a new company.
  const state = await (await handleAPI(new Request("https://firstrole.test/api/state", { headers: { "oai-authenticated-user-id": "owner" } }), api)).json();
  assert.deepEqual(state.review.filter((job) => job.official).map((job) => [job.title, job.newCompany, job.fullTimeOnly]), [["Java Developer", true, false]]);
  // Looking at it again without approving leaves the hold in place.
  const looked = await (await handleAPI(request(`/jobs/${held.id}/recheck`, {}), api)).json();
  assert.deepEqual([looked.status, looked.reason, looked.firstFoundAt], ["review", EMPLOYER_UNCONFIRMED, held.firstFoundAt]);
  const approved = await (await handleAPI(request(`/jobs/${held.id}/approve`, { reviewed: true }), api)).json();
  assert.deepEqual([approved.status, approved.reviewedBy, approved.employerUnconfirmed, approved.firstFoundAt],
    ["verified", "owner", undefined, held.firstFoundAt]);
  assert.equal(JSON.parse(row(d, "co1").payload).confirmed.by, "owner");
  assert.deepEqual(await companiesToConfirm(d), []);
});

test("a page that lists many vacancies is read twice in a run, not once more for every vacancy", async (t) => {
  const d = db();
  company(d, "co1", "Kizora Software", "https://kizora.example/", "https://kizora.example/careers", "sheet");
  const city = (name) => ({ jobLocation: { address: { addressLocality: name, addressCountry: "IN" } } });
  const seen = [];
  // The same title in two cities: the title alone does not say which posting was read.
  serve(t, { "https://kizora.example/careers": careers(posting("Java Developer", city("Pune")), posting("Java Developer", city("Chennai")),
    posting("Python Developer", { description: "Full-time role in Pune, India. Freshers are welcome. Python and SQL." }),
    posting("Software Tester", { description: "Full-time role in Pune, India. Freshers are welcome. Manual testing and SQL." })) }, seen);
  const counts = await checkCompanies(d, env);
  assert.equal(seen.filter((url) => url === "https://kizora.example/careers").length, 2);
  assert.equal(counts.published, 3);
  assert.deepEqual(jobs(d).map((job) => [job.title, job.status, job.independentCheck]),
    [["Java Developer", "verified", true], ["Python Developer", "verified", true], ["Software Tester", "verified", true]]);
});

test("vacancies a page places in another country are left out, so a title listed in many countries keeps its India entry", async (t) => {
  const d = db();
  company(d, "co1", "Kizora Software", "https://kizora.example/", "https://kizora.example/careers", "sheet");
  const at = (address) => ({ jobLocation: { address } });
  // One title in three countries (the India one in the middle), two jobs abroad, one with no country.
  serve(t, { "https://kizora.example/careers": careers(
    posting("Java Developer", at({ addressLocality: "Zapopan", addressCountry: "MX" })),
    posting("Java Developer", at({ addressLocality: "Pune", addressCountry: "IN" })),
    posting("Java Developer", at({ addressLocality: "Rosario", addressCountry: { name: "Argentina" } })),
    posting("Python Developer", at({ addressLocality: "Loja", addressCountry: "EC" })),
    posting("Data Analyst", at("London, United Kingdom")),
    posting("Software Tester", at("Remote")),
    posting("Web Developer", { description: "" })) });
  const counts = await checkCompanies(d, env);
  assert.deepEqual([counts.blocked, counts.published, counts.held, counts.heldNotStored], [4, 1, 1, 1]);
  assert.deepEqual(jobs(d).map((job) => [job.title, job.status, job.location, job.reason.split(/[,.]/)[0]]), [
    ["Java Developer", "verified", "Pune, IN", "Explicit fresher eligibility"],
    ["Software Tester", "review", "Remote", "Eligibility to work from India needs confirmation"]]);
  const saved = JSON.parse(row(d, "co1").payload);
  assert.match(saved.note, /3 vacancies in our tracks\. 4 outside India were left out\./);
  assert.equal(saved.log.filter((entry) => entry.result === "Not shown: the job is outside India").length, 4);
  assert.equal(saved.log.filter((entry) => /no description/.test(entry.result)).length, 1);
});

test("the agent cannot hand in a job from a job site, and a name that leads to a job site is not watched", async (t) => {
  const d = db();
  d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)").run("lead", "review", Date.now(), JSON.stringify({ id: "lead", title: "Backend Developer (Fresher)",
    company: "HireNest", location: "Pune, Maharashtra, India", official: false, sourceKind: "job-alert-email", checkedAt: Date.now() }));
  const home = jobSite.replace("<h2>", `<h1>HireNest</h1><p>${"HireNest helps companies and people with software jobs and services in India. ".repeat(6)}</p><h2>`);
  serve(t, (url) => url.includes(".keka.com/") ? new Response(null, { status: 302, headers: { location: "/careers/Content/TenantNotFound.html" } })
    : url.includes("zohorecruit") ? "<title>Page does not exist</title>"
    : ["https://hirenest.com/", "https://hirenest.example/categories/python-developer-jobs"].includes(url) ? home : undefined);
  const found = await findAlertCompanies(d, env, { employers: [] });
  assert.deepEqual([found.learned, found.tried, found.found], [1, 1, 0]);
  assert.equal(d.sql.prepare("SELECT COUNT(*) AS n FROM companies").get().n, 0);
  assert.equal(d.sql.prepare("SELECT status FROM company_names").get().status, "not-found");
  await assert.rejects(submitJob(d, env, { url: "https://hirenest.example/categories/python-developer-jobs", company: "HireNest",
    title: "Python Developer (Fresher)", location: "Pune", experience_quote: "Freshers can apply.",
    description_excerpt: "HireNest Pune Full-time. Freshers can apply. Python and SQL. " + "x".repeat(120) }), /on a job site, not an employer's own site/);
  assert.equal(d.sql.prepare("SELECT COUNT(*) AS n FROM jobs WHERE json_extract(payload,'$.official')=1").get().n, 0);
});

test("known employers come first for the day's AI reads; newly found companies use their share and then wait in line", async (t) => {
  const d = db();
  const ai = { ...env, GEMINI_API_KEY: "g", FIRSTROLE_AI_PAGES_PER_DAY: "6" };
  const morning = indiaDayStart(Date.now()) + 2 * 3600_000;
  // A third of the allowance is kept for known employers until the last three hours of the day.
  assert.deepEqual([aiCapForNewCompanies(ai, morning), aiCapForNewCompanies(ai, morning + 20 * 3600_000), aiCapForNewCompanies(env, morning)], [3, 6, 97]);
  const add = (id, source, due = 0) => d.sql.prepare("INSERT INTO companies VALUES (?,?,?,?,?,?,?,?,?)")
    .run(id, id + " Software", `https://${id}.example/`, `https://${id}.example/careers`, source, "new", 0, due, "{}");
  // The newly found ones were added first; the known employer is still read first.
  for (const id of ["found1", "found2", "found3"]) add(id, "alert");
  add("known1", "sheet");
  add("known2", "sheet", morning + 30 * 60_000);
  const page = (id) => `<html><head><title>Careers | ${id} Software</title></head><body><h1>Current Openings</h1>
    <h2>Python Developer</h2><p>Freshers can apply. Experience: 0-1 years. Full-time role. Skills: Python, Django and SQL.</p>
    <footer>Baner Road, Pune, Maharashtra</footer></body></html>`;
  const seen = [];
  serve(t, (url) => url.includes("generativelanguage.googleapis.com")
    ? gemini([{ title: "Python Developer", company: "", location: "", employment_type: "Full-time", url: "", experience_quote: "Experience: 0-1 years.",
      excerpt: "Freshers can apply. Experience: 0-1 years. Full-time role. Skills: Python, Django and SQL." }])
    : /^https:\/\/(\w+)\.example\/careers$/.test(url) ? page(url.match(/^https:\/\/(\w+)\./)[1]) : undefined, seen);
  const status = () => Object.fromEntries(d.sql.prepare("SELECT id, status FROM companies").all().map((c) => [c.id, c.status]));
  const reads = () => d.sql.prepare("SELECT COUNT(*) AS n FROM search_log WHERE kind='ai'").get().n;
  // Morning: the known employer and two found companies are read; the third found one meets the cap.
  let counts = await checkCompanies(d, ai, { now: morning });
  assert.deepEqual([counts.aiReads, counts.published, counts.held, counts.waiting, counts.toConfirm], [3, 1, 2, 1, 2]);
  assert.deepEqual(status(), { found1: "ok", found2: "ok", found3: "waiting", known1: "ok", known2: "new" });
  // An hour later: another found company is not fetched at all, while the known employer due now still gets its read.
  add("found4", "alert");
  seen.length = 0;
  counts = await checkCompanies(d, ai, { now: morning + 3600_000 });
  assert.deepEqual([counts.aiReads, counts.published, counts.queued, reads()], [1, 1, 1, 4]);
  assert.equal(seen.some((url) => url.includes("found4.example")), false);
  assert.deepEqual([status().known2, status().found4], ["ok", "new"]);
  // Late in the day what is left is open to everyone.
  counts = await checkCompanies(d, ai, { now: morning + 20 * 3600_000 });
  assert.deepEqual([counts.aiReads, counts.queued, status().found4, reads()], [1, 0, "ok", 5]);
});

test("a held job judged long ago is read again by the daily run and shown when it passes today's rules", async (t) => {
  const d = db();
  company(d, "co1", "Kizora Software", "https://kizora.example/", "https://kizora.example/careers", "sheet");
  serve(t, { "https://kizora.example/careers": careers(posting("Java Developer")) });
  // Read without automatic approval, so it waits; then its evidence grows old and its
  // stored reason is one an older rule gave.
  await checkCompanies(d, { FIRSTROLE_PAGE_PAUSE_MS: "0" });
  const old = Date.now() - 5 * DAY;
  d.sql.prepare(`UPDATE jobs SET checked_at=?, payload=json_set(json_remove(payload,'$.eligibleForApproval'),'$.checkedAt',?,
    '$.reason','Experience requirements or a mixed range need review; hidden from students.')`).run(old, old);
  let [job] = jobs(d);
  assert.deepEqual([job.status, job.eligibleForApproval, visible(job)], ["review", undefined, false]);
  const api = { DB: d, FIRSTROLE_STAFF_IDS: "owner", FIRSTROLE_AUTO_APPROVE_OFFICIAL: "1", COMPANY_SOURCES: "[]" };
  for (let step = 0; step < 40; step++) if ((await (await advanceDaily(api)).json()).status !== "running") break;
  [job] = jobs(d);
  assert.deepEqual([job.status, job.reviewedBy, visible(job)], ["verified", "auto-official-policy", true]);
  assert.ok(job.checkedAt > old);
});
