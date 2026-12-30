// The company-first engine: companies on hiring systems read as data, the
// directory growing from every signal, and the gates that keep the list clean.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { checkCompanies, addCompany, mergeDuplicateCompanies, notAnEmployerSite, findCompanies } from "../server/company-finder.mjs";
import { hideDuplicateJobs, dropBoardJobs } from "../server/job-quality.mjs";
import { readLeadFeeds, postLinks, employerLinks, followEmployerLink } from "../server/lead-feeds.mjs";
import { getBrief, confirmFullTime, confirmEmployerSite } from "../server/agent-tools.mjs";
import { researchLeads } from "../server/lead-research.mjs";
import { resetSystems } from "../server/hiring-systems.mjs";
import { searchWorking, searchDown } from "../server/search-status.mjs";
import { visible, assess, carryOver, sameJobKey, experienceRange, experienceConflict, EMPLOYER_UNCONFIRMED } from "../server/policy.mjs";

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
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
const company = (d, id, name, website, careers, status = "new", payload = "{}") =>
  d.sql.prepare("INSERT INTO companies VALUES (?,?,?,?,?,?,?,?,?)").run(id, name, website, careers, "agent", status, 0, 0, payload);
const raw = (id, over = {}) => ({ id, title: "Java Developer",
  description: "<div>Build and maintain services in Java and Spring Boot. Write SQL and fix bugs.</div>",
  jobLocations: [{ city: "Pune", countryCode: "IN", countryName: "India" }], jobType: 2, experience: "0-1 Years",
  publishedOn: daysAgo(3), ...over });
const jobs = (d) => d.sql.prepare("SELECT status, payload FROM jobs ORDER BY json_extract(payload,'$.title')").all()
  .map((row) => ({ ...JSON.parse(row.payload), status: row.status }));

test("a company on Keka is read as data: fresher jobs publish in the same run, and a closed one leaves at once", async (t) => {
  resetSystems();
  const d = db();
  company(d, "k1", "Acme", "https://acme.keka.com/", "https://acme.keka.com/careers");
  let list = [
    raw(1),
    raw(2, { title: "Java Developer - Platform", experience: "3-5 Years" }),
    raw(3, { title: "Software Tester", description: "<div>Manual testing of web apps, test cases and Jira.</div>", experience: "Fresher", publishedOn: daysAgo(70) }),
    raw(4, { title: "Python Developer", description: "<div>Python, Django and SQL.</div>", experience: "0-4 Years" }),
    raw(5, { title: "Trainee Software Engineer", description: "<div>Learn Java and SQL with the team.</div>", experience: "" }),
  ];
  const requests = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    requests.push(url);
    if (url === "https://acme.keka.com/careers/api/organization/default/careerportalinfo") return Response.json({ name: "Acme Labs Pvt Ltd" });
    if (url === "https://acme.keka.com/careers/api/jobs/default/active") return Response.json(list);
    return new Response("not found", { status: 404 });
  });
  const counts = await checkCompanies(d, env);
  assert.deepEqual([counts.checked, counts.onSystems, counts.published, counts.held, counts.old, counts.blocked, counts.heldNotStored],
    [1, 1, 1, 1, 1, 1, 1]);
  // No browser and no AI: the company's name, and its list read twice.
  assert.equal(requests.filter((url) => !url.endsWith("/robots.txt")).length, 3);
  const stored = jobs(d);
  // Stored: the job that is shown, and the one a person could settle. The senior
  // role, the 0–4 years role and the one posted 70 days ago are only noted for staff.
  assert.deepEqual(stored.map((job) => [job.title, job.status]), [["Java Developer", "verified"], ["Trainee Software Engineer", "review"]]);
  const live = stored[0];
  assert.equal(visible(live), true);
  assert.deepEqual([live.provider, live.origin, live.reviewedBy, live.company], ["keka", "system:keka", "auto-official-policy", "Acme Labs Pvt Ltd"]);
  assert.equal(Number.isFinite(live.firstFoundAt), true);
  const row = d.sql.prepare("SELECT * FROM companies").get();
  assert.deepEqual([row.name, row.status, JSON.parse(row.payload).structured], ["Acme Labs Pvt Ltd", "ok", "keka"]);
  // With a job freshers can apply to, the company is read again in six hours.
  assert.ok(row.next_check_at - Date.now() > 5 * 3600_000 && row.next_check_at - Date.now() < 7 * 3600_000);
  assert.equal((await checkCompanies(d, env)).checked, 0);
  // The employer takes the vacancy down: it is closed in the next read, not a day later.
  list = list.slice(1);
  d.sql.prepare("UPDATE companies SET next_check_at=0").run();
  const later = await checkCompanies(d, env);
  assert.equal(later.closed, 1);
  assert.equal(jobs(d).find((job) => job.title === "Java Developer").status, "rejected");
});

test("when a hiring system says slow down, its companies keep their state and wait an hour", async (t) => {
  resetSystems();
  const d = db();
  company(d, "k2", "Busy Co", "https://busyco.keka.com/", "https://busyco.keka.com/careers", "ok", JSON.stringify({ keka: { name: "Busy Co" } }));
  company(d, "k3", "Next Co", "https://nextco.keka.com/", "https://nextco.keka.com/careers", "ok", JSON.stringify({ keka: { name: "Next Co" } }));
  let lists = 0;
  t.mock.method(globalThis, "fetch", async (input) => {
    if (String(input).endsWith("/careers/api/jobs/default/active")) {
      lists++;
      return new Response("slow down", { status: 429 });
    }
    return new Response("not found", { status: 404 });
  });
  const counts = await checkCompanies(d, env);
  assert.deepEqual([counts.checked, counts.deferred, lists], [0, 2, 1]);
  for (const row of d.sql.prepare("SELECT status, next_check_at FROM companies").all()) {
    assert.equal(row.status, "ok");
    assert.ok(row.next_check_at > Date.now() + 50 * 60_000);
  }
  resetSystems();
});

test("one company, one row: www and non-www, and a website and its hiring-system account, are merged", async () => {
  const d = db();
  company(d, "a", "Adhoc Softwares", "https://www.adhoc.example/", "https://www.adhoc.example/careers", "ok");
  company(d, "b", "Adhoc Softwares", "https://adhoc.example/", "https://adhoc.example/careers", "no-jobs");
  company(d, "c", "Deccan AI", "https://deccan.example/", "https://deccanai.keka.com/careers", "ok");
  company(d, "e", "Deccan AI", "https://deccanai.keka.com/", "https://deccanai.keka.com/careers", "new");
  company(d, "f", "Other Co", "https://other.example/", null, "ok");
  assert.equal(await mergeDuplicateCompanies(d), 2);
  assert.deepEqual(d.sql.prepare("SELECT id, status FROM companies ORDER BY id").all().map((row) => [row.id, row.status]),
    [["a", "ok"], ["b", "duplicate"], ["c", "ok"], ["e", "duplicate"], ["f", "ok"]]);
  assert.equal(await mergeDuplicateCompanies(d), 0);
});

test("job boards, blogs and staffing firms never join the watched companies; a hiring-system page joins as the company's account", async () => {
  const d = db();
  for (const url of ["https://www.freshersvoice.com/", "https://jobfound.org/", "https://techjobalert.in/", "https://www.naukri.com/x"])
    assert.equal(notAnEmployerSite(url), true, url);
  for (const url of ["https://jobs.citi.com/job/1", "https://careers.zinfi.com/", "https://softmason.keka.com/careers", "https://jobinandjismi.com/"])
    assert.equal(notAnEmployerSite(url), false, url);
  assert.equal(await addCompany(d, { name: "Freshersvoice", website: "https://www.freshersvoice.com/", source: "agent" }), false);
  assert.equal(await addCompany(d, { name: "Prime Staffing Solutions", website: "https://primestaff.example/", source: "agent" }), false);
  assert.equal(await addCompany(d, { name: "Softmason", website: "https://softmason.keka.com/careers/jobdetails/125396", source: "agent" }), true);
  // The same account again, reached from another of its pages.
  assert.equal(await addCompany(d, { name: "Softmason Technologies", website: "https://softmason.example/",
    careersUrl: "https://softmason.keka.com/careers", source: "agent" }), false);
  assert.deepEqual(d.sql.prepare("SELECT website, careers_url FROM companies").all().map((row) => [row.website, row.careers_url]),
    [["https://softmason.keka.com/", "https://softmason.keka.com/careers"]]);
  // Companies that share a hiring system's address (jobs.lever.co/<company>) are separate companies.
  assert.equal(await addCompany(d, { name: "Brillio", website: "https://jobs.lever.co/brillio-2/bf650bfa", source: "feed" }), true);
  assert.equal(await addCompany(d, { name: "Other", website: "https://jobs.lever.co/otherco", source: "feed" }), true);
  assert.equal(await addCompany(d, { name: "Brillio again", website: "https://jobs.lever.co/brillio-2", source: "feed" }), false);
  assert.deepEqual(d.sql.prepare("SELECT careers_url FROM companies WHERE careers_url LIKE '%lever%' ORDER BY careers_url").all().map((row) => row.careers_url),
    ["https://jobs.lever.co/brillio-2", "https://jobs.lever.co/otherco"]);
  assert.equal(await mergeDuplicateCompanies(d), 0);
});

test("a site whose postings name other organisations is a job board: nothing is published and it leaves the list", async (t) => {
  const d = db();
  company(d, "j1", "Campus Careers Hub", "https://campushub.example/", "https://campushub.example/openings");
  const posting = (title, organisation) => `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title,
    description: "Full-time role in Pune, India. Freshers are welcome. Java and SQL.", employmentType: "FULL_TIME",
    hiringOrganization: { name: organisation }, jobLocation: { address: { addressLocality: "Pune", addressCountry: "IN" } } })}</script>`;
  t.mock.method(globalThis, "fetch", async (input) => String(input) === "https://campushub.example/openings"
    ? new Response(`<html><body>${posting("Java Developer", "Byteridge")}${posting("Software Engineer", "Carrier Global")}
      <p>${"Latest openings for freshers. ".repeat(40)}</p></body></html>`, { headers: { "content-type": "text/html" } })
    : new Response("not found", { status: 404 }));
  const counts = await checkCompanies(d, env);
  assert.equal(counts.published, 0);
  assert.equal(jobs(d).length, 0);
  const row = d.sql.prepare("SELECT status, payload FROM companies").get();
  assert.equal(row.status, "not-employer");
  assert.match(JSON.parse(row.payload).note, /posts jobs for other organisations/);
});

const liveJob = (id, over = {}) => ({ id, company: "Adhoc Softwares", title: "DotNet Developer", location: "Chennai, India",
  description: "Full-time role. Freshers are welcome. C# and SQL.", employment: "Full-time", track: ".NET Developer",
  official: true, sourceLinked: true, independentCheck: true, active: true, indiaEligible: true, staffReviewed: true,
  checkedAt: Date.now(), hash: "h", provider: "official-page", officialUrl: `https://adhoc.example/jobs/${id}`, status: "verified", ...over });
const put = (d, job) => d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)").run(job.id, job.status, job.checkedAt, JSON.stringify(job));

test("the same job reached by two addresses is shown once; the copy returns if the first closes", async () => {
  const d = db();
  const now = Date.now();
  put(d, liveJob("first", { firstFoundAt: now - 5 * 86400000 }));
  put(d, liveJob("second", { company: "Adhoc Softwares Pvt Ltd", location: "Chennai", firstFoundAt: now - 86400000 }));
  put(d, liveJob("other-city", { location: "Madurai, India", firstFoundAt: now - 86400000 }));
  put(d, liveJob("other-title", { title: "Front End Developer", track: "Web Developer", firstFoundAt: now }));
  assert.equal(sameJobKey(liveJob("x")), sameJobKey(liveJob("y", { company: "Adhoc Softwares Pvt Ltd", location: "Chennai" })));
  assert.deepEqual(await hideDuplicateJobs(d, now), { hidden: 1, restored: 0 });
  const copy = jobs(d).find((job) => job.id === "second");
  assert.deepEqual([copy.status, copy.duplicateOf, visible(copy)], ["review", "first", false]);
  assert.match(copy.reason, /already shown/);
  assert.equal(jobs(d).filter((job) => visible(job)).length, 3);
  // Running again changes nothing.
  assert.deepEqual(await hideDuplicateJobs(d, now), { hidden: 0, restored: 0 });
  // A re-read keeps the mark, so the copy does not come back while the first is shown.
  assert.equal(assess(carryOver(copy, liveJob("second")), now).status, "review");
  d.sql.prepare("UPDATE jobs SET status='rejected' WHERE id='first'").run();
  assert.deepEqual(await hideDuplicateJobs(d, now), { hidden: 0, restored: 1 });
  assert.equal(visible(jobs(d).find((job) => job.id === "second")), true);
});

test("what 1St-Role knows about a job survives re-reads, so undated jobs still end after 30 days", () => {
  const now = Date.now();
  const found = liveJob("kept", { firstFoundAt: now - 31 * 86400000, foundBy: "claude-agent", origin: "agent" });
  const reread = carryOver(found, liveJob("kept"), now);
  assert.deepEqual([reread.firstFoundAt, reread.foundBy, reread.origin], [found.firstFoundAt, "claude-agent", "agent"]);
  assert.match(assess(reread, now).reason, /first found this job more than 30 days ago/);
  // A job seen for the first time starts its 30 days now.
  assert.equal(carryOver(null, liveJob("new"), now).firstFoundAt, now);
  assert.equal(assess(carryOver(null, liveJob("new"), now), now).status, "verified");
});

test("the experience field of a hiring system is read as years, and decides before any text does", () => {
  const cases = { "0-3 Years": [0, 3], "0-02 Years": [0, 2], "Experience 0-01": [0, 1], "Fresher": [0, 0], "3 - 6 Years": [3, 6],
    "5+": [5, null], "6 months - 1 year": [0.5, 1], "0-6 months": [0, 0.5], "Minimum 2 years": [2, null], "1 Year": [1, 1] };
  for (const [text, [min, max]] of Object.entries(cases)) assert.deepEqual(experienceRange(text), { min, max }, text);
  for (const text of ["", "NA", "Fresher / Experienced", null]) assert.equal(experienceRange(text), null, String(text));
  const job = (range, description = "Full-time role. Java and SQL.") => ({ ...liveJob("r"), staffReviewed: false,
    title: "Java Developer", track: "Java Developer", description, experienceRange: range, experienceRequirements: "as listed" });
  assert.equal(assess(job({ min: 0, max: 1 })).eligibleForApproval, true);
  assert.deepEqual([assess(job({ min: 0, max: 2 })).eligibleForApproval, assess(job({ min: 0, max: 2 })).experienceBand], [true, "0-2"]);
  // 0–3 years passes too, marked (owner's decision, 30 Dec 2026); 0–4 and open-ended ranges are held.
  assert.deepEqual([assess(job({ min: 0, max: 3 })).eligibleForApproval, assess(job({ min: 0, max: 3 })).experienceBand], [true, "0-3"]);
  assert.match(assess(job({ min: 0, max: 4 })).reason, /0–4 years; ranges wider than 0–3 years are held/);
  assert.match(assess(job({ min: 0, max: null })).reason, /wider than 0–3 years/);
  assert.match(assess(job({ min: 0.5, max: 1 })).reason, /at least 6 months/);
  assert.deepEqual([assess(job({ min: 2, max: 4 })).status, assess(job({ min: 2, max: 4 })).reason],
    ["rejected", "The employer asks for at least 2 years of experience."]);
  // The field says 0–1 but the text asks for years: held for a person, never shown on the field alone.
  assert.equal(assess(job({ min: 0, max: 1 }, "Full-time role. Minimum 3 years of experience in Java is required.")).status, "review");
});

test("a fresher blog gives only the employer's own link: that page is read and judged, and shown once the employer is confirmed; the blog never is", async (t) => {
  resetSystems();
  const d = db();
  const posting = { "@context": "https://schema.org", "@type": "JobPosting", title: "Associate Software Engineer",
    description: "Full-time role in Hyderabad, India. Freshers are welcome. Java, SQL and problem solving.", employmentType: "FULL_TIME",
    datePosted: daysAgo(2).slice(0, 10), hiringOrganization: { name: "BigCo" },
    jobLocation: { address: { addressLocality: "Hyderabad", addressCountry: "IN" } } };
  const pages = {
    "https://fresherblog.example/it-jobs": `<a href="/bigco-off-campus-drive-2027/">BigCo</a> <a href="/newco-recruitment-2027/">NewCo</a>
      <a href="/category/walkins/">Walk-ins</a> <a href="/copycat-hiring-freshers-2027/">Copycat</a> <a href="/about/">About</a>`,
    "https://fresherblog.example/bigco-off-campus-drive-2027/": `<h1>BigCo Off Campus Drive 2027</h1>
      <a href="https://careers.bigco.example/jobs/1">Click here to apply</a> <a href="https://t.me/fresherblog">Join Telegram: apply updates</a>`,
    "https://careers.bigco.example/jobs/1": `<html><head><script type="application/ld+json">${JSON.stringify(posting)}</script></head><body><h1>Associate Software Engineer</h1></body></html>`,
    "https://fresherblog.example/newco-recruitment-2027/": `<h1>NewCo Recruitment</h1><a href="https://newco.keka.com/careers/jobdetails/55">Apply here</a>`,
    "https://newco.keka.com/careers/api/organization/default/careerportalinfo": JSON.stringify({ name: "NewCo Systems" }),
    // A post that only links to another job site gives nothing.
    "https://fresherblog.example/copycat-hiring-freshers-2027/": `<h1>Copycat</h1><a href="https://www.naukri.com/job/1">Apply here</a>`,
  };
  const read = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    read.push(url);
    return pages[url] !== undefined ? new Response(pages[url], { headers: { "content-type": url.includes("/api/") ? "application/json" : "text/html" } })
      : new Response("not found", { status: 404 });
  });
  assert.deepEqual(postLinks(pages["https://fresherblog.example/it-jobs"], "https://fresherblog.example/it-jobs"),
    ["https://fresherblog.example/bigco-off-campus-drive-2027/", "https://fresherblog.example/newco-recruitment-2027/",
      "https://fresherblog.example/copycat-hiring-freshers-2027/"]);
  assert.deepEqual(employerLinks(pages["https://fresherblog.example/bigco-off-campus-drive-2027/"], "https://fresherblog.example/bigco-off-campus-drive-2027/"),
    ["https://careers.bigco.example/jobs/1"]);
  const list = [{ name: "fresherblog", listings: ["https://fresherblog.example/it-jobs"] }];
  const counts = await readLeadFeeds(d, env, { list });
  assert.deepEqual([counts.posts, counts.links, counts.published, counts.held, counts.companies, counts.noLink], [3, 2, 0, 1, 1, 1]);
  // Every rule passes, but a program found this site: it waits for the one-time employer check.
  let [job] = jobs(d);
  assert.deepEqual([job.title, job.status, job.company, job.officialUrl, job.origin, job.foundBy, job.reason],
    ["Associate Software Engineer", "review", "BigCo", "https://careers.bigco.example/jobs/1", "feed:fresherblog", "lead-feed", EMPLOYER_UNCONFIRMED]);
  const brief = await getBrief(d, env);
  assert.deepEqual(brief.companies_to_confirm.map((c) => [c.company, c.website, c.found_from, c.jobs.map((j) => j.title)]),
    [["BigCo", "https://careers.bigco.example/", "feed", ["Associate Software Engineer"]]]);
  // The agent opens the site and confirms it: the job is read again and shown.
  const confirmed = await confirmEmployerSite(d, env, { company_id: brief.companies_to_confirm[0].company_id, employer: true,
    reason: "BigCo's own careers site: it describes its products and lists jobs in its own teams." });
  assert.deepEqual([confirmed.outcome, confirmed.jobs.map((j) => j.outcome)], ["confirmed", ["published"]]);
  [job] = jobs(d);
  assert.deepEqual([job.status, job.reviewedBy, job.employerUnconfirmed, job.origin], ["verified", "claude-agent", undefined, "feed:fresherblog"]);
  assert.equal(visible(job), true);
  assert.deepEqual((await getBrief(d, env)).companies_to_confirm, []);
  // Both employers are watched from now on; the blog is not among them.
  assert.deepEqual(d.sql.prepare("SELECT name, website, careers_url, source FROM companies ORDER BY name").all().map((row) => Object.values(row)),
    [["BigCo", "https://careers.bigco.example/", null, "feed"], ["NewCo Systems", "https://newco.keka.com/", "https://newco.keka.com/careers", "feed"]]);
  assert.deepEqual(d.sql.prepare("SELECT source_kind FROM job_sources ORDER BY source_kind").all().map((row) => row.source_kind), ["fresher-blog", "official"]);
  // Posts already seen are not read again.
  const before = read.length;
  const again = await readLeadFeeds(d, env, { list });
  assert.equal(again.posts, 0);
  // Only the blog's list page is read again.
  assert.equal(read.length, before + 1);
});

test("when the search service refuses us, leads wait untouched and the refusal is reported once, not thousands of times", async (t) => {
  searchWorking();
  const d = db();
  const lead = (id) => ({ id, title: "Java Developer Fresher", company: "Tetcos " + id, location: "Bengaluru, India", official: false,
    status: "review", sourceKind: "job-alert-email", discoveryUrl: `https://www.linkedin.com/jobs/view/${id}/`, checkedAt: Date.now() });
  for (const id of ["11", "12", "13"]) put(d, lead(id));
  let searches = 0;
  t.mock.method(globalThis, "fetch", async (input) => {
    if (String(input).startsWith("https://api.search.brave.com/")) {
      searches++;
      return Response.json({ error: { code: "CREDIT_EXHAUSTED" } }, { status: 402 });
    }
    return new Response("not found", { status: 404 });
  });
  const key = { BRAVE_SEARCH_API_KEY: "test" };
  const result = await researchLeads(d, key, { concurrency: 1 });
  assert.match(result.searchDown, /prepaid credit is used up \(HTTP 402\)/);
  assert.deepEqual([searches, result.errors, result.researched], [1, 0, 0]);
  // No lead carries a failed-research mark, so none is skipped for a week because of it.
  assert.equal(jobs(d).filter((job) => job.research).length, 0);
  // The next run, and the company search, do not call the service at all.
  assert.match((await researchLeads(d, key, { concurrency: 1 })).searchDown, /HTTP 402/);
  assert.match((await findCompanies(d, key, { employers: [] })).searchDown, /HTTP 402/);
  assert.equal(searches, 1);
  assert.equal(searchDown().status, 402);
  searchWorking();
});

test("a job stored from a job-board page is taken off the list, whatever let it in", async () => {
  const d = db();
  put(d, liveJob("blog", { company: "Freshersvoice", officialUrl: "https://www.freshersvoice.com/byteridge-off-campus-drive" }));
  put(d, liveJob("real"));
  put(d, liveJob("keka", { title: "QA Engineer", officialUrl: "https://softmason.keka.com/careers/jobdetails/9" }));
  assert.equal(await dropBoardJobs(d), 1);
  const stored = Object.fromEntries(jobs(d).map((job) => [job.id, job]));
  assert.deepEqual([stored.blog.status, stored.real.status, stored.keka.status], ["rejected", "verified", "verified"]);
  assert.match(stored.blog.reason, /job board or blog/);
  assert.equal(await dropBoardJobs(d), 0);
});

test("months of training are not work experience; months of work still are", () => {
  assert.equal(experienceConflict("Experience: 0–1 Years (Freshers with at least 6 months of relevant training are also eligible). Freshers who have completed at least 6 months of relevant training in software testing are encouraged to apply."), null);
  assert.equal(experienceConflict("Freshers with at least 6 months of relevant Software Testing training are eligible. Who can apply? Freshers who have completed at least 6 months of Software Testing training."), null);
  // "Up to 1 year" is 0–1 years.
  assert.equal(experienceConflict("Experience: 0–1 Year (Freshers Welcome). Freshers and candidates with up to 1 year of experience can apply."), null);
  // "Up to 3 years" is 0–3 years; a wider limit is not taken.
  assert.equal(experienceConflict("Candidates with up to 3 years of experience can apply."), null);
  assert.match(experienceConflict("Candidates with up to 4 years of experience can apply."), /need review/);
  assert.match(experienceConflict("At least 6 months of experience in testing and training of new joiners."), /need review/);
  assert.match(experienceConflict("Experience: at least 6 months of work experience in software testing."), /need review/);
  assert.match(experienceConflict("Minimum 6 months experience in manual testing is required."), /need review/);
  assert.match(experienceConflict("Internship experience is mandatory for this role."), /mandatory experience/);
});

test("a job read late in a long run is judged at the time it was read, not at the time the run began", async (t) => {
  resetSystems();
  const d = db();
  company(d, "late", "Late Co", "https://lateco.keka.com/", "https://lateco.keka.com/careers", "ok", JSON.stringify({ keka: { name: "Late Co" } }));
  t.mock.method(globalThis, "fetch", async (input) => String(input).endsWith("/careers/api/jobs/default/active")
    ? Response.json([raw(9)]) : new Response("not found", { status: 404 }));
  // The run began 20 minutes ago; this company is reached only now.
  const counts = await checkCompanies(d, env, { now: Date.now() - 20 * 60_000 });
  assert.equal(counts.published, 1);
  assert.equal(visible(jobs(d)[0]), true);
});

test("a board job held only for 'full-time' reaches the agent, is confirmed, and a later list scan does not undo it", async (t) => {
  resetSystems();
  const d = db();
  const id = "11111111-1111-1111-1111-111111111111";
  const posting = { id, text: "Associate Data Engineer", hostedUrl: `https://jobs.lever.co/boardco/${id}`, createdAt: Date.now() - 3 * 86400000,
    categories: { location: "Bengaluru, India" }, descriptionPlain: "Freshers are welcome. Python, SQL and data pipelines at our Bengaluru office.",
    lists: [], additionalPlain: "" };
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    if (url.startsWith(`https://api.lever.co/v0/postings/boardco/${id}`)) return Response.json(posting);
    if (url.startsWith("https://api.lever.co/v0/postings/boardco")) return Response.json([posting]);
    if (url === "https://jobs.lever.co/boardco") return new Response(`<a href="https://jobs.lever.co/boardco/${id}">Associate Data Engineer</a>` + "<p>Open roles.</p>".repeat(60));
    return new Response("not found", { status: 404 });
  });
  // A blog post linked to the job on the employer's Lever board.
  assert.equal(await followEmployerLink(d, env, `https://jobs.lever.co/boardco/${id}`, { feed: "blog", postUrl: "https://blog.example/boardco-hiring" }), "held");
  const held = jobs(d)[0];
  assert.deepEqual([held.status, held.reason, held.independentCheck, held.provider], ["review", "Full-time employment is not explicit in the source.", true, "lever"]);
  const brief = await getBrief(d, env);
  assert.deepEqual(brief.held_only_for_full_time.map((job) => job.title), ["Associate Data Engineer"]);
  const confirmed = await confirmFullTime(d, env, { job_id: held.id, reason: "A salaried engineering role at the company's Bengaluru office; nothing says contract or internship." });
  assert.equal(confirmed.outcome, "published");
  // The employer's board joined the watched companies; reading it again leaves the live job as it is.
  const counts = await checkCompanies(d, env);
  assert.equal(counts.checked, 1);
  const after = jobs(d)[0];
  assert.deepEqual([after.status, visible(after), after.origin], ["verified", true, "feed:blog"]);
});

test("a Zoho Recruit list gives no descriptions, so each vacancy is read on its own page; one already read is not read again", async (t) => {
  resetSystems();
  const d = db();
  d.sql.prepare("INSERT INTO companies VALUES (?,?,?,?,?,?,?,?,?)").run("z1", "AddWeb Solution", "https://addweb.zohorecruit.in/",
    "https://addweb.zohorecruit.in/jobs/Careers", "alert", "new", 0, 0, "{}");
  const item = (id, title, over = {}) => ({ Posting_Title: title, id: String(id), City: "Ahmedabad", State: "Gujarat", Country: "India", Job_Type: "Full time", ...over });
  // The same vacancy is listed for two cities; one is abroad; one is not in our tracks; one opened long ago.
  let list = [item(101, "AI Engineer [Fresher]"), item(105, "AI Engineer [Fresher]", { City: "Jaipur", State: "Rajasthan" }),
    item(102, "Data Engineer", { City: "Rosario", State: "", Country: "Argentina" }), item(103, "Office Assistant"), item(106, "QA Fresher")];
  const listPage = () => `<html><head><title>Jobs at AddWeb Solution</title></head><body><h1>Careers</h1>
    <input type="hidden" id="jobs" value="${JSON.stringify(list).replace(/"/g, "&quot;")}"></body></html>`;
  const jobPage = (entry, description, experience, opened = 10) => `<html><head><title>${entry.Posting_Title}</title></head><body><script>
    var job = JSON.parse('${JSON.stringify({ ...entry, Job_Description: description, Work_Experience: experience,
      Date_Opened: daysAgo(opened).slice(0, 10) }).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}');</script></body></html>`;
  const pages = () => ({
    "https://addweb.zohorecruit.in/jobs/Careers": listPage(),
    "https://addweb.zohorecruit.in/jobs/Careers/101/AI-Engineer-Fresher": jobPage(item(101, "AI Engineer [Fresher]"),
      "<p>Build and test machine learning models in Python with the team. Freshers can apply.</p>", "Fresher"),
    "https://addweb.zohorecruit.in/jobs/Careers/104/Junior-Data-Analyst": jobPage(item(104, "Junior Data Analyst"),
      "<p>Write SQL queries and build Power BI dashboards and reports.</p>", "1-3 years"),
    "https://addweb.zohorecruit.in/jobs/Careers/106/QA-Fresher": jobPage(item(106, "QA Fresher"),
      "<p>Manual testing of web apps. Freshers can apply.</p>", "Fresher", 130),
  });
  const seen = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input).split("#")[0];
    seen.push(url);
    return pages()[url] !== undefined ? new Response(pages()[url], { headers: { "content-type": "text/html" } }) : new Response("not found", { status: 404 });
  });
  let counts = await checkCompanies(d, env);
  // The job opened 10 days ago: the hiring system gives the exact day, so the 30 days students are shown apply,
  // not the few days allowed for undated finds. The one opened 130 days ago is set aside.
  assert.deepEqual([counts.published, counts.held, counts.blocked, counts.old, counts.heldNotStored], [1, 0, 1, 1, 0]);
  assert.equal(seen.filter((url) => url.includes("/105/")).length, 0);
  const [job] = jobs(d);
  assert.deepEqual([job.title, job.status, job.track, job.officialUrl, job.postedDate, job.location, job.employment],
    ["AI Engineer [Fresher]", "verified", "Data Science", "https://addweb.zohorecruit.in/jobs/Careers/101/AI-Engineer-Fresher",
      daysAgo(10).slice(0, 10), "Ahmedabad, Gujarat, India", "Full time"]);
  assert.match(job.description, /Freshers can apply/);
  const saved = () => JSON.parse(d.sql.prepare("SELECT payload FROM companies").get().payload);
  assert.match(saved().note, /2 vacancies in our tracks\. 1 outside India was left out\./);
  assert.match(saved().log.find((entry) => entry.title === "QA Fresher").result, /more than 30 days ago/);
  // The same list the next day: nothing is read again.
  d.sql.prepare("UPDATE companies SET next_check_at=0").run();
  seen.length = 0;
  counts = await checkCompanies(d, env);
  assert.deepEqual([counts.unchanged, seen], [1, ["https://addweb.zohorecruit.in/jobs/Careers"]]);
  // A vacancy added to the list changes the page's data: only the new one's page is read.
  list = [...list, item(104, "Junior Data Analyst")];
  d.sql.prepare("UPDATE companies SET next_check_at=0").run();
  seen.length = 0;
  counts = await checkCompanies(d, env);
  assert.equal(seen.filter((url) => url.includes("/101/")).length, 0);
  assert.equal(seen.filter((url) => url.includes("/104/")).length, 1);
  assert.deepEqual([counts.unchanged, counts.published, counts.blocked], [0, 0, 2]);
  assert.match(saved().log.find((entry) => entry.title === "Junior Data Analyst").result, /1\+ years|at least 1 year|asks for/);
});
