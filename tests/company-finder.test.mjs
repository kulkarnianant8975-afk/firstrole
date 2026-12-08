import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { findCompanies, checkCompanies, companyStats } from "../server/company-finder.mjs";
import { visible } from "../server/policy.mjs";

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
const jobPage = (title, description) => `<html><head><script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org", "@type": "JobPosting", title, description, employmentType: "FULL_TIME",
  hiringOrganization: { name: "Pune Soft" },
  jobLocation: { "@type": "Place", address: { addressLocality: "Pune", addressCountry: "IN" } },
})}</script></head><body><h1>${title}</h1><p>${description}</p></body></html>`;

test("companies come from the sheet and searches; careers pages are read weekly and fresher jobs publish", async (t) => {
  const d = db();
  d.sql.prepare("INSERT INTO contacts VALUES (?,?)").run("c1", JSON.stringify({ company: "Pune Soft", careerUrl: "https://punesoft.example/" }));
  const site = {
    "https://punesoft.example/": '<a href="/careers">Careers</a>',
    "https://punesoft.example/careers": '<h2>Open roles</h2><a href="/careers/java-developer">Java Developer</a> <a href="/careers/senior-java">Senior</a>' + "<p>Join us.</p>".repeat(80),
    "https://punesoft.example/careers/java-developer": jobPage("Java Developer",
      "Full-time role in Pune, India. Freshers are welcome. Java and SQL skills."),
    "https://punesoft.example/careers/senior-java": jobPage("Java Developer II",
      "Full-time role in Pune, India. Minimum 3 years of experience in Java is required."),
    "https://closed.example/robots.txt": "User-agent: *\nDisallow: /",
  };
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    if (url.startsWith("https://api.search.brave.com/"))
      return Response.json({ web: { results: [
        { url: "https://www.naukri.com/java-jobs-in-pune", title: "Java jobs in Pune | Naukri" },
        { url: "https://closed.example/careers", title: "Closed Co - Careers" },
      ] } });
    if (site[url] !== undefined) return new Response(site[url], { headers: { "content-type": "text/html" } });
    return new Response("not found", { status: 404 });
  });
  const env = { BRAVE_SEARCH_API_KEY: "test", FIRSTROLE_AUTO_APPROVE_OFFICIAL: "1", FIRSTROLE_COMPANY_SEARCHES_PER_DAY: "1" };
  const found = await findCompanies(d, env, { employers: [] });
  assert.deepEqual(found, { added: 2, searches: 1 });
  const names = d.sql.prepare("SELECT website FROM companies ORDER BY website").all().map((r) => r.website);
  assert.deepEqual(names, ["https://closed.example/", "https://punesoft.example/"]);

  const counts = await checkCompanies(d, env);
  assert.equal(counts.checked, 2);
  assert.equal(counts.blocked, 1);
  assert.equal(counts.published, 1);
  const jobs = d.sql.prepare("SELECT status, payload FROM jobs").all().map((r) => ({ ...JSON.parse(r.payload), status: r.status }));
  assert.deepEqual(jobs.map((j) => [j.title, j.status]), [["Java Developer", "verified"]]);
  assert.equal(visible(jobs[0]), true);
  assert.equal(jobs[0].provider, "official-page");
  assert.deepEqual(await companyStats(d), { blocked: 1, ok: 1 });
  // Checked companies wait a week; nothing is due again today.
  assert.equal((await checkCompanies(d, env)).checked, 0);
});

test("a job board linked from the careers page is read through its free feed", async (t) => {
  const d = db();
  d.sql.prepare("INSERT INTO companies VALUES (?,?,?,?,?,?,?,?,?)")
    .run("co1", "Board Co", "https://boardco.example/", "https://boardco.example/careers", "search", "new", 0, 0, "{}");
  const posting = (id, text, title) => ({ id, text: title, hostedUrl: "https://jobs.lever.co/boardco/" + id,
    categories: { location: "Pune, India", commitment: "Full-time" }, descriptionPlain: text, lists: [], additionalPlain: "" });
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    if (url === "https://boardco.example/careers") return new Response('<a href="https://jobs.lever.co/boardco">Open roles</a>' + "<p>Join.</p>".repeat(80));
    if (url.startsWith("https://api.lever.co/v0/postings/boardco"))
      return Response.json([
        posting("11111111-1111-1111-1111-111111111111", "Full-time. Freshers are welcome. Python and SQL.", "Python Developer"),
        posting("22222222-2222-2222-2222-222222222222", "Full-time. Lead the platform team.", "Senior Python Developer"),
      ]);
    return new Response("not found", { status: 404 });
  });
  const counts = await checkCompanies(d, {});
  assert.deepEqual([counts.checked, counts.blocked, counts.held], [1, 1, 1]);
  const jobs = d.sql.prepare("SELECT status, payload FROM jobs ORDER BY status").all().map((r) => ({ ...JSON.parse(r.payload), status: r.status }));
  assert.deepEqual(jobs.map((j) => [j.title, j.status, j.provider, j.board]),
    [["Senior Python Developer", "rejected", "lever", "boardco"], ["Python Developer", "review", "lever", "boardco"]]);
  assert.equal(jobs[1].eligibleForApproval || jobs[1].reason.length > 0, true);
});

test("an Indian city without a country counts as India; another country does not", async () => {
  const { officialHTMLJob } = await import("../server/lead-intake.mjs");
  const posting = (address) => ({ "@type": "JobPosting", title: "Java Developer", employmentType: "FULL_TIME",
    description: "Full-time. Freshers are welcome.", jobLocation: { address } });
  const company = { company: "Example", careerUrl: "https://example.com/" };
  assert.equal((await officialHTMLJob(company, "https://example.com/j/1", posting({ addressLocality: "Bengaluru" }), true)).indiaEligible, true);
  assert.equal((await officialHTMLJob(company, "https://example.com/j/1", posting({ addressLocality: "Pune", addressCountry: "US" }), true)).indiaEligible, false);
});

test("job boards, lists and colleges are not taken for employers", async () => {
  const { looksLikeEmployer } = await import("../server/company-finder.mjs");
  for (const [name, site] of [["Startup  in Hyderabad: 5,690 Openings", "https://gullyhire.in/"],
    ["100+ Product Company  in Bangalore", "https://www.productbased.in/"], ["Current  Openings", "https://www.lpu.in/"],
    ["HR Recruitment Portal", "https://careers.iith.ac.in/"], ["Top Builders in Bangalore", "https://www.columbiagroup.in/"],
    ["Bengaluru It openings", "https://www.simplyhired.co.in/"], ["50+ IT & Software  for Freshers", "https://www.weekday.works/"]])
    assert.equal(looksLikeEmployer(name, site), false, site);
  for (const [name, site] of [["PhonePe", "https://www.phonepe.com/"], ["UST", "https://www.ust.com/"],
    ["Syncfusion", "https://www.syncfusion.com/"], ["W3villa Technologies", "https://www.w3villa.com/"]])
    assert.equal(looksLikeEmployer(name, site), true, site);
});

test("sitemap employers are added once, free, and keep their sitemap address", async () => {
  const d = db();
  const employers = [{ company: "Citi", website: "https://jobs.citi.com/", sitemap: "https://jobs.citi.com/sitemap.xml" }];
  assert.equal((await findCompanies(d, {}, { employers })).added, 1);
  assert.equal((await findCompanies(d, {}, { employers })).added, 0);
  const row = d.sql.prepare("SELECT name, source, payload FROM companies").get();
  assert.equal(row.name, "Citi");
  assert.equal(row.source, "sitemap");
  assert.equal(JSON.parse(row.payload).sitemap, "https://jobs.citi.com/sitemap.xml");
});

test("each job page read from a sitemap employer is listed with what happened to it", async (t) => {
  const d = db();
  const day = (offset) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
  const page = (title, description, datePosted) => `<script type="application/ld+json">${JSON.stringify({
    "@type": "JobPosting", title, description, datePosted, hiringOrganization: { name: "Citi" },
    jobLocation: { "@type": "Place", address: { addressLocality: "Pune", addressCountry: "IN" } } })}</script>`;
  const site = {
    "https://jobs.citi.example/sitemap.xml": `<urlset>
      <url><loc>https://jobs.citi.example/job/pune/java-developer/287/300</loc></url>
      <url><loc>https://jobs.citi.example/job/pune/python-developer/287/200</loc></url>
      <url><loc>https://jobs.citi.example/job/pune/data-engineer/287/100</loc></url></urlset>`,
    "https://jobs.citi.example/job/pune/java-developer/287/300": page("Java Developer", "Qualifications: 5&#43; years of relevant experience", day(0)),
    "https://jobs.citi.example/job/pune/python-developer/287/200": page("Python Developer", "Build services.", day(10)),
    "https://jobs.citi.example/job/pune/data-engineer/287/100": page("Data Engineer", "Build pipelines.", day(0)),
  };
  t.mock.method(globalThis, "fetch", async (input) => site[String(input)] !== undefined
    ? new Response(site[String(input)], { headers: { "content-type": "text/html" } })
    : new Response("not found", { status: 404 }));
  await findCompanies(d, {}, { employers: [{ company: "Citi", website: "https://jobs.citi.example/",
    sitemap: "https://jobs.citi.example/sitemap.xml" }] });
  const counts = await checkCompanies(d, {});
  assert.equal(counts.pagesRead, 3);
  assert.equal(counts.old, 1);
  const saved = JSON.parse(d.sql.prepare("SELECT payload FROM companies").get().payload);
  assert.deepEqual(saved.progress, { jobs: 3, unread: 0 });
  assert.deepEqual(saved.log.map((entry) => [entry.title, entry.tone]), [
    ["Java Developer", "bad"], ["Python Developer", "muted"], ["Data Engineer", "muted"]]);
  assert.match(saved.log[0].result, /5\+ years/);
  assert.match(saved.log[1].result, /more than 4 days ago/);
  assert.equal(saved.log[2].result, "Not one of our four tracks");
});
