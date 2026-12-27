import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { companyTokens, isEmployerPage, titlesMatch, researchLeads, judgePosting } from "../server/lead-research.mjs";
import { collectLeads } from "../server/collection.mjs";
import { visible, EMPLOYER_UNCONFIRMED } from "../server/policy.mjs";
import { addCompany, withEmployerCheck, companiesToConfirm } from "../server/company-finder.mjs";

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
const posting = (fields) => `<html><script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org", "@type": "JobPosting", employmentType: "FULL_TIME",
  jobLocation: { "@type": "Place", address: { addressLocality: "Pune", addressCountry: "IN" } }, ...fields,
})}</script></html>`;
function web(t, results, pages) {
  const searches = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    if (url.startsWith("https://api.search.brave.com/")) {
      searches.push(new URL(url).searchParams.get("q"));
      return Response.json({ web: { results: results.map((u) => ({ url: u })) } });
    }
    if (pages[url]) return new Response(pages[url], { headers: { "content-type": "text/html" } });
    return new Response("not found", { status: 404 });
  });
  return searches;
}
function lead(d, fields) {
  const job = { id: fields.id, title: "Software Engineer", company: "Example Startup", location: "Pune Division",
    discoveryUrl: "https://www.linkedin.com/jobs/view/" + fields.id + "/", source: "www.linkedin.com",
    official: false, active: false, status: "review", checkedAt: Date.now(), sourceKind: "job-alert-email", ...fields };
  d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)").run(job.id, job.status, job.checkedAt, JSON.stringify(job));
  return job;
}
const env = { BRAVE_SEARCH_API_KEY: "test", FIRSTROLE_AUTO_APPROVE_OFFICIAL: "1" };
const row = (d, id) => {
  const r = d.sql.prepare("SELECT * FROM jobs WHERE id=?").get(id);
  return r && { ...JSON.parse(r.payload), status: r.status };
};

test("employer pages are the company's own domain or its hiring-system account, never a copy site", () => {
  assert.deepEqual(companyTokens("Accenture in India"), ["accenture", "accenturein"]);
  assert.equal(isEmployerPage("https://www.accenture.com/in-en/careers/jobdetails?id=1", "Accenture in India"), true);
  assert.equal(isEmployerPage("https://careers.hcltech.com/job/1", "HCLTech"), true);
  assert.equal(isEmployerPage("https://medline.wd5.myworkdayjobs.com/en-US/Medline/job/1", "Medline"), true);
  assert.equal(isEmployerPage("https://jobs.lever.co/meesho/abc", "Meesho"), true);
  assert.equal(isEmployerPage("https://freehire.me/jobs/hcltech-iib-developer", "HCLTech"), false);
  assert.equal(isEmployerPage("https://jobs.lever.co/otherco/abc", "Meesho"), false);
  assert.equal(isEmployerPage("https://www.example.co.in/careers/1", "Example Startup"), true);
  assert.equal(isEmployerPage("https://www.example.co.in/careers/1", "Global Payments"), false);
  assert.equal(titlesMatch("Data Engineer (Snowflake, SQL, Python, Cloud)", "Data Engineer -Snowflake, SQL, Python, Cloud"), true);
  assert.equal(titlesMatch("Data Scientist", "Sr Manager, Data Scientist Platform Lead"), false);
});

test("a copy showing years of experience rejects the lead with evidence, and a repeat alert does not undo it", async (t) => {
  const d = db();
  const job = lead(d, { id: "l1", title: "Custom Software Engineer", company: "Accenture in India" });
  const searches = web(t, ["https://www.linkedin.com/jobs/view/1/", "https://jobfound.org/accenture-custom-software-engineer"], {
    "https://jobfound.org/accenture-custom-software-engineer": posting({ title: "Custom Software Engineer",
      hiringOrganization: { name: "Accenture" }, description: "Minimum 2 years of experience is required. Java." }),
  });
  const counts = await researchLeads(d, env, { pause: 0 });
  assert.deepEqual([counts.researched, counts.rejected], [1, 1]);
  assert.match(searches[0], /"Custom Software Engineer" Accenture in India Pune/);
  const after = row(d, "l1");
  assert.equal(after.status, "rejected");
  assert.match(after.reason, /jobfound\.org/);
  assert.equal(after.research.evidenceUrl, "https://jobfound.org/accenture-custom-software-engineer");
  assert.match(after.research.evidenceText, /2 years/);
  await collectLeads(d, [], [{ url: job.discoveryUrl, title: job.title, company: job.company, location: "Pune" }]);
  assert.equal(row(d, "l1").status, "rejected");
});

// The check the hourly run passes in: the company joins the watched list, and
// its job is shown only when that company is a confirmed employer.
const employerCheck = (d) => async (job) => {
  await addCompany(d, { name: job.company, website: job.officialUrl, source: "research" });
  return withEmployerCheck(d, job, job.officialUrl);
};

test("a fresher posting a search finds on an employer's site waits for the one-time employer check", async (t) => {
  const official = "https://careers.example.com/jobs/associate-software-engineer";
  const pages = { [official]: posting({ title: "Associate Software Engineer", hiringOrganization: { name: "Example Startup" },
    description: "Full-time role in Pune, India. Freshers are welcome. Java and SQL." }) };
  // With no check at all the job is held: a page a search turned up is not trusted on its own.
  let d = db();
  lead(d, { id: "l2", title: "Associate Software Engineer", company: "Example Startup" });
  web(t, [official], pages);
  let counts = await researchLeads(d, env, { pause: 0 });
  assert.deepEqual([counts.official, counts.published], [1, 0]);
  assert.equal(JSON.parse(d.sql.prepare("SELECT payload FROM jobs").get().payload).reason, EMPLOYER_UNCONFIRMED);
  // In the hourly run the company is added and listed for the agent to confirm.
  d = db();
  lead(d, { id: "l2", title: "Associate Software Engineer", company: "Example Startup" });
  counts = await researchLeads(d, env, { pause: 0, employerCheck: employerCheck(d) });
  assert.deepEqual([counts.official, counts.published], [1, 0]);
  const waiting = await companiesToConfirm(d);
  assert.deepEqual(waiting.map((c) => [c.company, c.website, c.found_from, c.jobs.map((job) => job.title)]),
    [["Example Startup", "https://careers.example.com/", "research", ["Associate Software Engineer"]]]);
});

test("a fresher posting on a known employer's own site is published as official without staff", async (t) => {
  const d = db();
  lead(d, { id: "l2", title: "Associate Software Engineer", company: "Example Startup" });
  const official = "https://careers.example.com/jobs/associate-software-engineer";
  await addCompany(d, { name: "Example Startup", website: "https://careers.example.com/", source: "agent" });
  web(t, [official], {
    [official]: posting({ title: "Associate Software Engineer", hiringOrganization: { name: "Example Startup" },
      description: "Full-time role in Pune, India. Freshers are welcome. Java and SQL." }),
  });
  const counts = await researchLeads(d, env, { pause: 0, employerCheck: employerCheck(d) });
  assert.deepEqual([counts.official, counts.published], [1, 1]);
  assert.equal(row(d, "l2"), undefined);
  const published = d.sql.prepare("SELECT payload FROM jobs WHERE status='verified'").all().map((r) => JSON.parse(r.payload));
  assert.equal(published.length, 1);
  assert.equal(published[0].officialUrl, official);
  assert.equal(published[0].provider, "official-page");
  assert.equal(published[0].track, "Java Developer");
  assert.equal(published[0].reviewedBy, "auto-official-policy");
  assert.equal(visible({ ...published[0] }), true);
});

test("an official posting without auto-approve waits for staff; a copy-only or missing job stays with staff", async (t) => {
  const d = db();
  lead(d, { id: "l3", title: "Associate Software Engineer", company: "Example Startup" });
  lead(d, { id: "l4", title: "Junior Data Analyst", company: "Other Firm" });
  lead(d, { id: "l5", title: "Python Developer", company: "Missing Co" });
  web(t, ["https://careers.example.com/a", "https://copysite.in/other-firm-junior-data-analyst"], {
    "https://careers.example.com/a": posting({ title: "Associate Software Engineer",
      hiringOrganization: { name: "Example Startup" }, description: "Full-time. Freshers are welcome. Java." }),
    "https://copysite.in/other-firm-junior-data-analyst": posting({ title: "Junior Data Analyst",
      hiringOrganization: { name: "Other Firm" }, description: "Full-time. Freshers are welcome. SQL." }),
  });
  await addCompany(d, { name: "Example Startup", website: "https://careers.example.com/", source: "agent" });
  await researchLeads(d, { BRAVE_SEARCH_API_KEY: "test" }, { pause: 0, employerCheck: employerCheck(d) });
  const official = d.sql.prepare("SELECT payload FROM jobs WHERE json_extract(payload,'$.provider')='official-page'").get();
  assert.equal(JSON.parse(official.payload).eligibleForApproval, true);
  assert.equal(JSON.parse(official.payload).status, "review");
  assert.equal(row(d, "l4").research.outcome, "needs-staff");
  assert.equal(row(d, "l4").status, "review");
  assert.equal(row(d, "l5").research.outcome, "not-found");
});

test("research is skipped without a search key and leads are not researched twice in a week", async (t) => {
  const d = db();
  lead(d, { id: "l6", title: "Python Developer", company: "Missing Co" });
  assert.deepEqual(await researchLeads(d, {}, { pause: 0 }), { skipped: true });
  const searches = web(t, [], {});
  await researchLeads(d, env, { pause: 0 });
  await researchLeads(d, env, { pause: 0 });
  assert.equal(searches.length, 1);
});

test("site names in titles are ignored and the lead's own page is read first", async (t) => {
  const { cleanTitle } = await import("../server/lead-research.mjs");
  assert.equal(cleanTitle("Python Developer at Kipplo (Bengaluru) | Jobfound"), "Python Developer");
  assert.equal(cleanTitle("MASS HIRING 🔥 Data Analyst Freshers Jobs | Site"), "MASS HIRING  Data Analyst Freshers Jobs");
  assert.equal(titlesMatch("Data Scientist - Weekday AI", "Data Scientist"), true);
  assert.equal(titlesMatch("Python Developer at Kipplo (Bengaluru) | Jobfound", "Python Developer"), true);
  assert.equal(titlesMatch("Data Scientist", "Sr Manager, Data Scientist Platform Lead"), false);
  const d = db();
  lead(d, { id: "l7", title: "Python Developer at Kipplo (Bengaluru) | Jobfound", company: "Employer to confirm",
    discoveryUrl: "https://jobfound.org/python-developer-kipplo", location: "India eligibility to confirm" });
  const searches = web(t, [], {
    "https://jobfound.org/python-developer-kipplo": posting({ title: "Python Developer",
      hiringOrganization: { name: "Kipplo" }, description: "Full-time. 1-3 years of experience with Django." }),
  });
  const counts = await researchLeads(d, env);
  // The lead's own page settled it, so no paid search was spent.
  assert.deepEqual(searches, []);
  assert.deepEqual([counts.freeReads, counts.searches], [1, 0]);
  assert.equal(row(d, "l7").status, "rejected");
  assert.equal(row(d, "l7").research.evidenceUrl, "https://jobfound.org/python-developer-kipplo");
});

test("the agent rejects only on a plain year requirement; unclear wording goes to staff", async () => {
  const { requiredYears } = await import("../server/lead-research.mjs");
  assert.equal(requiredYears("Minimum 2 years of experience is required."), 2);
  assert.equal(requiredYears("3+ years of experience as a Python Developer"), 3);
  assert.equal(requiredYears("Experience: 04 to 15yrs Notice Period"), 4);
  assert.equal(requiredYears("Experience : 2-4 years in Java"), 2);
  assert.equal(requiredYears("It asks for 0 to 1 year of experience, and fresh graduates are encouraged"), 0);
  assert.equal(requiredYears("Training period (6 months) Experience : Fresher Education : B.E"), 0);
});

test("a trainee description with a training period is kept for staff, not rejected", async (t) => {
  const d = db();
  lead(d, { id: "l8", title: "Software Developer Trainee", company: "Employer to confirm",
    discoveryUrl: "https://www.myamcat.com/jobs/trainee", location: "Noida" });
  web(t, [], {
    "https://www.myamcat.com/jobs/trainee": posting({ title: "Software Developer - Trainee",
      description: "Stipend during training (6 months) Experience : Fresher Education : B.E / B.Tech." }),
  });
  await researchLeads(d, env, { pause: 0 });
  assert.equal(row(d, "l8").status, "review");
  assert.equal(row(d, "l8").research.outcome, "needs-staff");
  assert.match(row(d, "l8").research.note, /needs a person to read it/);
});

test("duplicate leads share one search, and the daily budget defers the rest without marking them", async (t) => {
  const d = db();
  for (const id of ["a1", "a2", "a3"])
    lead(d, { id, title: "Custom Software Engineer", company: "Accenture in India" });
  lead(d, { id: "b1", title: "Data Analyst", company: "Other Co" });
  lead(d, { id: "c1", title: "Python Developer", company: "Third Co" });
  const searches = web(t, [], {});
  const counts = await researchLeads(d, { ...env, FIRSTROLE_RESEARCH_SEARCHES_PER_DAY: "2" });
  assert.equal(searches.length, 2);
  assert.equal(searches.filter((q) => q.includes("Custom Software Engineer")).length <= 1, true);
  const researched = ["a1", "a2", "a3", "b1", "c1"].filter((id) => row(d, id).research);
  const deferred = ["a1", "a2", "a3", "b1", "c1"].filter((id) => !row(d, id).research);
  assert.equal(counts.searches, 2);
  assert.equal(researched.length + deferred.length, 5);
  assert.ok(deferred.length >= 1);
  // Grouped leads are settled together.
  assert.equal(new Set(["a1", "a2", "a3"].map((id) => Boolean(row(d, id).research))).size, 1);
  // A new day brings a fresh budget for what was deferred.
  const later = await researchLeads(d, { ...env, FIRSTROLE_RESEARCH_SEARCHES_PER_DAY: "2" },
    { now: Date.now() + 24 * 60 * 60 * 1000 });
  assert.ok(later.researched >= 1);
});

test("leads older than two weeks are not researched", async (t) => {
  const d = db();
  lead(d, { id: "old1", title: "Java Developer", company: "Old Co", checkedAt: Date.now() - 15 * 24 * 60 * 60 * 1000 });
  const searches = web(t, [], {});
  const counts = await researchLeads(d, env);
  assert.deepEqual([searches.length, counts.researched], [0, 0]);
});

test("a year requirement written with an HTML code (5&#43; years) still rejects", () => {
  const posting = { "@type": "JobPosting", title: "Python ETL Developer",
    description: "<p>Qualifications:</p><ul><li>5&#43; years of relevant experience</li></ul>" };
  const verdict = judgePosting(posting, "https://jobs.citi.com/job/chennai/python-etl-developer/287/1", "Citi");
  assert.equal(verdict.outcome, "rejected");
  assert.match(verdict.reason, /5\+ years/);
});

test("company websites in the research search results are handed to the company finder", async (t) => {
  const d = db();
  lead(d, { id: "s1", title: "Junior Software Developer", company: "Example Startup" });
  web(t, ["https://www.linkedin.com/jobs/view/s1/", "https://www.examplestartup.in/about", "https://jobs.lever.co/examplestartup/1",
    "https://jobfound.org/example-startup-junior-software-developer"], {});
  const sites = [];
  await researchLeads(d, env, { onEmployerSite: (company, url) => sites.push([company, url]) });
  assert.deepEqual(sites, [["Example Startup", "https://www.examplestartup.in/about"]]);
});

test("a LinkedIn lead from a company that takes applications on LinkedIn goes to staff without a paid search", async (t) => {
  const d = db();
  d.sql.prepare("INSERT INTO companies VALUES (?,?,?,?,?,?,?,?,?)").run("co1", "Example Startup", "https://examplestartup.in/",
    "https://examplestartup.in/careers", "search", "no-jobs", 0, Date.now() + 86400000,
    JSON.stringify({ linkedin: { link: "https://www.linkedin.com/company/examplestartup/jobs/", page: "https://examplestartup.in/careers" } }));
  lead(d, { id: "r1", title: "Junior Software Developer", company: "Example Startup",
    discoveryUrl: "https://www.linkedin.com/jobs/view/101/" });
  lead(d, { id: "r2", title: "Junior Software Developer", company: "Other Labs",
    discoveryUrl: "https://www.linkedin.com/jobs/view/102/" });
  const searches = web(t, [], {});
  // No search budget left today: the LinkedIn-route lead is still settled.
  const counts = await researchLeads(d, { ...env, FIRSTROLE_RESEARCH_SEARCHES_PER_DAY: "0" });
  assert.equal(counts.linkedinRoute, 1);
  assert.equal(searches.length, 0);
  const routed = row(d, "r1");
  assert.equal(routed.research.outcome, "not-found");
  assert.equal(routed.research.companyCareersUrl, "https://examplestartup.in/careers");
  assert.match(routed.research.note, /sends applicants to LinkedIn/);
  assert.equal(row(d, "r2").research, undefined);
});
