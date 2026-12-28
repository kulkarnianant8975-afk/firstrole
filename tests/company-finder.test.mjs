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
  const env = { BRAVE_SEARCH_API_KEY: "test", FIRSTROLE_AUTO_APPROVE_OFFICIAL: "1", FIRSTROLE_COMPANY_SEARCHES_PER_DAY: "1",
    FIRSTROLE_PAGE_PAUSE_MS: "0" };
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
  // The senior role is turned down by the rules and is noted for staff, not stored.
  assert.deepEqual(jobs.map((j) => [j.title, j.status, j.provider, j.board]),
    [["Python Developer", "review", "lever", "boardco"]]);
  assert.equal(jobs[0].origin, "system:lever");
  assert.equal(Number.isFinite(jobs[0].firstFoundAt), true);
  const log = JSON.parse(d.sql.prepare("SELECT payload FROM companies").get().payload).log;
  assert.match(log.find((entry) => entry.title === "Senior Python Developer").result, /Not shown/);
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
      <url><loc>https://jobs.citi.example/job/pune/data-network-engineer/287/100</loc></url></urlset>`,
    "https://jobs.citi.example/job/pune/java-developer/287/300": page("Java Developer", "Qualifications: 5&#43; years of relevant experience", day(0)),
    "https://jobs.citi.example/job/pune/python-developer/287/200": page("Python Developer", "Build services.", day(10)),
    "https://jobs.citi.example/job/pune/data-network-engineer/287/100": page("Data Network Engineer", "Configure routers and switches.", day(0)),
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
    ["Java Developer", "bad"], ["Python Developer", "muted"], ["Data Network Engineer", "muted"]]);
  assert.match(saved.log[0].result, /5\+ years/);
  assert.match(saved.log[1].result, /more than 4 days ago/);
  assert.equal(saved.log[2].result, "Not one of our tracks");
});

test("the careers link is found by its words, a careers subdomain or a hiring system", async () => {
  const { careersLink } = await import("../server/company-finder.mjs");
  const home = "https://www.punesoft.example/";
  assert.equal(careersLink('<a href="/about">About</a><a href="/join-us">Join Us</a>', home), "https://www.punesoft.example/join-us");
  assert.equal(careersLink('<a href="/team">We are hiring</a>', home), "https://www.punesoft.example/team");
  assert.equal(careersLink('<a href="https://careers.punesoft.example/">Life here</a>', home), "https://careers.punesoft.example/");
  assert.equal(careersLink('<a href="https://punesoft.keka.com/careers/">Openings</a><a href="/careers">Careers</a>', home),
    "https://punesoft.keka.com/careers/");
  assert.equal(careersLink('<a href="https://www.linkedin.com/company/punesoft/jobs">Jobs</a>', home), null);
  assert.equal(careersLink('<a href="/blog">Blog</a>', home), null);
});

// A small company's careers page that lists its vacancies as text, read by the AI.
const gemini = (jobs) => Response.json({ candidates: [{ finishReason: "STOP",
  content: { parts: [{ text: JSON.stringify({ jobs }) }] } }] });
const careersText = `<html><head><title>Careers | Kizora Software</title><meta property="og:site_name" content="Kizora Software"></head>
  <body><h1>Current Openings</h1>
  <h2>Python Developer</h2><p>Freshers can apply. Experience: 0-1 years. Full-time role. Skills: Python, Django and SQL. Send your CV to hr@kizora.example.</p>
  <h2>PHP Developer</h2><p>Minimum 3 years of experience with Laravel. Full-time role.</p>
  <footer>Office 4, Baner Road, Pune, Maharashtra 411045</footer></body></html>`;
const aiJobs = [
  { title: "Python Developer", company: "Kizora Software", location: "", employment_type: "Full-time", url: "",
    experience_quote: "Experience: 0-1 years.", excerpt: "Freshers can apply. Experience: 0-1 years. Full-time role. Skills: Python, Django and SQL." },
  { title: "PHP Developer", company: "Kizora Software", location: "", employment_type: "Full-time", url: "",
    experience_quote: "Minimum 3 years of experience with Laravel.", excerpt: "Minimum 3 years of experience with Laravel. Full-time role." },
];

test("vacancies listed as text are read by the AI, each with its own address; an unchanged page is not read again", async (t) => {
  const d = db();
  d.sql.prepare("INSERT INTO companies VALUES (?,?,?,?,?,?,?,?,?)")
    .run("co1", "Current Openings", "https://kizora.example/", "https://kizora.example/careers", "sheet", "no-jobs", 0, 0, "{}");
  d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)").run("lead-a", "review", Date.now(), JSON.stringify({
    id: "lead-a", title: "Python Developer", company: "Kizora Software Pvt Ltd", official: false, status: "review",
    discoveryUrl: "https://www.linkedin.com/jobs/view/77/", sourceKind: "job-alert-email", checkedAt: Date.now() }));
  let aiCalls = 0;
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    if (url.includes("generativelanguage.googleapis.com")) {
      aiCalls++;
      return gemini(aiJobs);
    }
    if (url === "https://kizora.example/careers") return new Response(careersText, { headers: { "content-type": "text/html" } });
    return new Response("not found", { status: 404 });
  });
  const env = { GEMINI_API_KEY: "g", FIRSTROLE_AUTO_APPROVE_OFFICIAL: "1", FIRSTROLE_PAGE_PAUSE_MS: "0" };
  const counts = await checkCompanies(d, env);
  assert.equal(aiCalls, 1);
  assert.equal(counts.published, 1);
  assert.equal(counts.leadsAbsorbed, 1);
  const jobs = d.sql.prepare("SELECT status, payload FROM jobs").all().map((r) => ({ ...JSON.parse(r.payload), status: r.status }));
  assert.deepEqual(jobs.map((j) => [j.title, j.status, j.company, j.location, j.officialUrl]),
    [["Python Developer", "verified", "Kizora Software", "Pune", "https://kizora.example/careers#python-developer"]]);
  // The alert lead for the same job now points at the official job.
  const sources = d.sql.prepare("SELECT source_url FROM job_sources WHERE job_id=?").all(jobs[0].id).map((r) => r.source_url);
  assert.ok(sources.includes("https://www.linkedin.com/jobs/view/77/"));
  const company = d.sql.prepare("SELECT name, status, payload FROM companies").get();
  assert.equal(company.name, "Kizora Software");
  assert.equal(company.status, "ok");
  const saved = JSON.parse(company.payload);
  assert.deepEqual(saved.log.map((entry) => [entry.title, entry.result]),
    [["PHP Developer", "Not one of our tracks"], ["Python Developer", "Published for students"]]);

  // Tomorrow the page is the same: one plain read, no AI.
  d.sql.prepare("UPDATE companies SET next_check_at=0").run();
  const again = await checkCompanies(d, env);
  assert.equal(again.unchanged, 1);
  assert.equal(aiCalls, 1);
  assert.equal(d.sql.prepare("SELECT status FROM companies").get().status, "ok");
});

test("when the day's AI reads are used up, the company waits for tomorrow instead of counting as having no jobs", async (t) => {
  const d = db();
  d.sql.prepare("INSERT INTO companies VALUES (?,?,?,?,?,?,?,?,?)")
    .run("co1", "Kizora Software", "https://kizora.example/", "https://kizora.example/careers", "search", "new", 0, 0, "{}");
  t.mock.method(globalThis, "fetch", async (input) => String(input) === "https://kizora.example/careers"
    ? new Response(careersText, { headers: { "content-type": "text/html" } })
    : gemini(aiJobs));
  const now = Date.now();
  const counts = await checkCompanies(d, { GEMINI_API_KEY: "g", FIRSTROLE_AI_PAGES_PER_DAY: "0" }, { now });
  assert.equal(counts.waiting, 1);
  const company = d.sql.prepare("SELECT status, next_check_at, payload FROM companies").get();
  assert.equal(company.status, "waiting");
  assert.match(JSON.parse(company.payload).note, /AI reading limit/);
  // Back after the India day turns, not a week later.
  assert.ok(company.next_check_at > now && company.next_check_at <= now + 25 * 3600000);
  assert.equal(JSON.parse(company.payload).complete, false);
});

test("a careers page asking freshers to pay is rejected with the reason", async (t) => {
  const d = db();
  d.sql.prepare("INSERT INTO companies VALUES (?,?,?,?,?,?,?,?,?)")
    .run("co1", "Fee Soft", "https://feesoft.example/", "https://feesoft.example/careers", "search", "new", 0, 0, "{}");
  const page = jobPage("Java Developer", "Full-time role in Pune, India. Freshers are welcome. A registration fee of Rs 2,000 is payable.");
  t.mock.method(globalThis, "fetch", async (input) => String(input) === "https://feesoft.example/careers"
    ? new Response(page, { headers: { "content-type": "text/html" } }) : new Response("no", { status: 404 }));
  const counts = await checkCompanies(d, { FIRSTROLE_AUTO_APPROVE_OFFICIAL: "1" });
  assert.equal(counts.blocked, 1);
  assert.equal(d.sql.prepare("SELECT COUNT(*) AS n FROM jobs").get().n, 0);
  const log = JSON.parse(d.sql.prepare("SELECT payload FROM companies").get().payload).log;
  assert.match(log[0].result, /pay money/);
});

test("company names from IT job alerts are looked up once: hiring-system account first, then likely addresses", async (t) => {
  const d = db();
  const { findAlertCompanies, guessAddresses } = await import("../server/company-finder.mjs");
  assert.deepEqual(guessAddresses("Picoids Technology and Consulting Pvt Ltd").slice(0, 4),
    ["https://picoids.com/", "https://picoids.in/", "https://picoids.co.in/", "https://picoids.io/"]);
  const add = (id, company, title, location = "Pune, Maharashtra, India") =>
    d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)").run(id, "review", Date.now(), JSON.stringify({
      id, title, company, location, official: false, sourceKind: "job-alert-email", checkedAt: Date.now() }));
  add("a", "Picoids Technology and Consulting", "Python Developer Fresher");
  add("b", "Nowhere Labs", "Junior Software Developer");
  add("c", "Talent Staffing Solutions", "Java Developer Fresher");
  add("d", "Senior Only Co", "Senior Java Developer");
  add("e", "Abroad Soft", "Junior Software Developer", "London, United Kingdom");
  add("f", "Kekaworks Technologies", "Java Developer");
  add("g", "Unified Mentor", "Python Developer");
  const env = { FIRSTROLE_PAGE_PAUSE_MS: "0" };
  const tried = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    tried.push(url);
    // Kekaworks has a Keka account under its own name; "unifiedmentor" belongs to another company.
    if (url === "https://kekaworks.keka.com/careers/api/organization/default/careerportalinfo")
      return Response.json({ name: "Kekaworks Technologies Pvt Ltd" });
    if (url === "https://unifiedmentor.keka.com/careers/api/organization/default/careerportalinfo")
      return Response.json({ name: "Unified Infotech" });
    if (url.includes(".keka.com/careers/api/"))
      return new Response(null, { status: 302, headers: { location: "/careers/Content/TenantNotFound.html" } });
    if (url === "https://picoids.com/")
      return new Response(`<title>Picoids Technology &amp; Consulting | Software development</title><h1>Picoids</h1>
        <p>${"We build software products and data platforms for clients in Pune. ".repeat(8)}</p>`,
        { headers: { "content-type": "text/html" } });
    if (url === "https://nowhere.com/")
      return new Response(`<title>Nowhere</title><p>${"This domain is for sale. ".repeat(20)}</p>`, { headers: { "content-type": "text/html" } });
    return new Response("not found", { status: 404 });
  });
  const result = await findAlertCompanies(d, env, { employers: [] });
  // Any IT vacancy in India teaches the company's name (a staffing firm and a job abroad do not).
  assert.deepEqual(result, { learned: 5, tried: 5, found: 2, onSystems: 1 });
  const companies = d.sql.prepare("SELECT name, website, careers_url, source FROM companies ORDER BY name").all();
  assert.deepEqual(companies.map((c) => [c.name, c.website, c.careers_url, c.source]), [
    // The Keka account carries the company's own name and its careers address.
    ["Kekaworks Technologies Pvt Ltd", "https://kekaworks.keka.com/", "https://kekaworks.keka.com/careers", "alert"],
    ["Picoids Technology and Consulting", "https://picoids.com/", null, "alert"]]);
  assert.deepEqual(d.sql.prepare("SELECT key, status FROM company_names ORDER BY key").all().map((r) => [r.key, r.status]),
    [["kekaworks technologies", "found"], ["nowhere labs", "not-found"], ["picoids technology consulting", "found"],
      ["senior only", "not-found"], ["unified mentor", "not-found"]]);
  // Each name is tried once.
  const before = tried.length;
  assert.deepEqual(await findAlertCompanies(d, env, { employers: [] }), { learned: 0, tried: 0, found: 0, onSystems: 0 });
  assert.equal(tried.length, before);
});

test("company websites seen in research searches are added, hiring systems are not", async () => {
  const d = db();
  const { rememberCompanies } = await import("../server/company-finder.mjs");
  const added = await rememberCompanies(d, [
    { company: "Kizora Software", url: "https://kizora.example/careers/" },
    { company: "Kizora Software", url: "https://kizora.example/about" },
    { company: "Board Co", url: "https://jobs.lever.co/boardco/123" },
    { company: "Portal", url: "https://www.naukri.com/job-listings-1" },
  ]);
  assert.equal(added, 1);
  assert.deepEqual(d.sql.prepare("SELECT website, careers_url, source FROM companies").all().map((r) => [r.website, r.careers_url, r.source]),
    [["https://kizora.example/", "https://kizora.example/careers/", "research"]]);
});

test("a saved careers page that has gone is found again from the home page", async (t) => {
  const d = db();
  d.sql.prepare("INSERT INTO companies VALUES (?,?,?,?,?,?,?,?,?)")
    .run("co1", "Moved Soft", "https://moved.example/", "https://moved.example/old-careers", "sheet", "ok", 0, 0, "{}");
  const site = {
    "https://moved.example/": '<a href="/join-us">Join us</a>',
    "https://moved.example/join-us": jobPage("Java Developer", "Full-time role in Pune, India. Freshers are welcome. Java and SQL."),
  };
  t.mock.method(globalThis, "fetch", async (input) => site[String(input)] !== undefined
    ? new Response(site[String(input)], { headers: { "content-type": "text/html" } }) : new Response("gone", { status: 404 }));
  const counts = await checkCompanies(d, { FIRSTROLE_AUTO_APPROVE_OFFICIAL: "1" });
  assert.equal(counts.published, 1);
  assert.equal(d.sql.prepare("SELECT careers_url FROM companies").get().careers_url, "https://moved.example/join-us");
});

test("a careers page that sends applicants to LinkedIn is recognised; a footer icon is not", async () => {
  const { linkedinApplyLinks } = await import("../server/company-finder.mjs");
  const base = "https://kizora.example/careers";
  assert.deepEqual(linkedinApplyLinks('<a href="https://www.linkedin.com/company/kizora/jobs/">See our openings</a>', base),
    ["https://www.linkedin.com/company/kizora/jobs/"]);
  assert.deepEqual(linkedinApplyLinks('<a href="https://www.linkedin.com/company/kizora/">Apply on LinkedIn</a>', base),
    ["https://www.linkedin.com/company/kizora/"]);
  assert.deepEqual(linkedinApplyLinks('<a href="https://www.linkedin.com/company/kizora/"><svg></svg></a><a href="https://www.linkedin.com/company/kizora/">Follow us</a>', base), []);
});

test("the company finder records that a careers page sends applicants to LinkedIn", async (t) => {
  const d = db();
  d.sql.prepare("INSERT INTO companies VALUES (?,?,?,?,?,?,?,?,?)")
    .run("co1", "Kizora Software", "https://kizora.example/", "https://kizora.example/careers", "search", "new", 0, 0, "{}");
  const page = `<h1>Careers</h1><p>${"We build data products in Pune for clients across India. ".repeat(10)}</p>
    <a href="https://www.linkedin.com/company/kizora/jobs/">View open positions on LinkedIn</a>`;
  t.mock.method(globalThis, "fetch", async (input) => String(input) === "https://kizora.example/careers"
    ? new Response(page, { headers: { "content-type": "text/html" } }) : new Response("no", { status: 404 }));
  await checkCompanies(d, {});
  const saved = JSON.parse(d.sql.prepare("SELECT payload FROM companies").get().payload);
  assert.deepEqual(saved.linkedin, { link: "https://www.linkedin.com/company/kizora/jobs/", page: "https://kizora.example/careers" });
  assert.match(saved.note, /sends applicants to LinkedIn/);
});

test("a page read before LinkedIn routes were noticed gets its route on the next plain read, without the AI", async (t) => {
  const d = db();
  const page = `<h1>Careers</h1><p>${"We build data products in Pune for clients across India. ".repeat(10)}</p>
    <a href="https://www.linkedin.com/company/kizora/jobs/">View open positions on LinkedIn</a>`;
  const { digest, plain } = await import("../server/policy.mjs");
  // Stored as fully read by the earlier reader, with no route.
  d.sql.prepare("INSERT INTO companies VALUES (?,?,?,?,?,?,?,?,?)").run("co1", "Kizora Software", "https://kizora.example/",
    "https://kizora.example/careers", "search", "no-jobs", 0, 0, JSON.stringify({ pageHash: await digest(`3\n${plain(page)}`), complete: true }));
  let ai = 0;
  t.mock.method(globalThis, "fetch", async (input) => {
    if (String(input).includes("googleapis")) ai++;
    return String(input) === "https://kizora.example/careers"
      ? new Response(page, { headers: { "content-type": "text/html" } }) : new Response("no", { status: 404 });
  });
  const counts = await checkCompanies(d, { GEMINI_API_KEY: "g" });
  assert.equal(counts.unchanged, 1);
  assert.equal(ai, 0);
  assert.deepEqual(JSON.parse(d.sql.prepare("SELECT payload FROM companies").get().payload).linkedin,
    { link: "https://www.linkedin.com/company/kizora/jobs/", page: "https://kizora.example/careers" });
});

test("names taken from page titles are recognised and replaced; real company names are kept", async () => {
  const { poorName } = await import("../server/company-finder.mjs");
  for (const name of ["Company", "Current Openings", "Custom Mobile App & Web Development Company in Coimbatore",
    "Best IT Services Company in Pune for Startups and Enterprises", "www.example.com"])
    assert.equal(poorName(name), true, name);
  for (const name of ["Kizora Software", "Myvirtualdesks", "Tata Consultancy Services", "L&T Technology Services", "Digital Glyde"])
    assert.equal(poorName(name), false, name);
});

test("a website that calls itself 'Company' gets its name from the domain", async () => {
  const { siteName } = await import("../server/company-finder.mjs");
  assert.equal(siteName('<meta property="og:site_name" content="Company"><title>Company</title>', "https://www.syncfusion.com/"), "Syncfusion");
  assert.equal(siteName('<title>Custom Mobile App &amp; Web Development Company in Coimbatore | Adhocsoftwares</title>',
    "https://www.adhocsoftwares.com/"), "Adhocsoftwares");
});

test("a careers page with many job links is read to the end over several checks", async (t) => {
  const d = db();
  d.sql.prepare("INSERT INTO companies VALUES (?,?,?,?,?,?,?,?,?)")
    .run("co1", "Many Jobs Soft", "https://many.example/", "https://many.example/careers", "search", "new", 0, 0, "{}");
  const links = Array.from({ length: 30 }, (_, i) => `<a href="/careers/java-developer-fresher-${i}">Java Developer Fresher ${i}</a>`).join("");
  const opened = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    if (url === "https://many.example/careers")
      return new Response(`<html><body><h1>Careers</h1>${links}</body></html>`, { headers: { "content-type": "text/html" } });
    const n = url.match(/fresher-(\d+)$/)?.[1];
    if (n === undefined) return new Response("no", { status: 404 });
    opened.push(Number(n));
    return new Response(jobPage(`Java Developer Fresher ${n}`, "Full-time role in Pune, India. Freshers can apply: 0-1 years of experience. Java and SQL."),
      { headers: { "content-type": "text/html" } });
  });
  const env = { FIRSTROLE_PAGE_PAUSE_MS: "0" };
  const now = Date.now();
  await checkCompanies(d, env, { now });
  assert.equal(new Set(opened).size, 20);
  let company = d.sql.prepare("SELECT status, next_check_at, payload FROM companies").get();
  assert.equal(JSON.parse(company.payload).complete, false);
  assert.ok(company.next_check_at <= now + 3600000);
  await checkCompanies(d, env, { now: now + 3600000 });
  assert.equal(new Set(opened).size, 30);
  company = d.sql.prepare("SELECT status, payload FROM companies").get();
  assert.equal(company.status, "ok");
  assert.equal(JSON.parse(company.payload).complete, true);
  assert.equal(d.sql.prepare("SELECT COUNT(*) AS n FROM jobs").get().n, 30);
});

test("job boards and staffing sites leave the watched list for good; page-title names are poor", async () => {
  const { dropNonEmployers, poorName } = await import("../server/company-finder.mjs");
  const d = db();
  const add = (id, website, careers) => d.sql.prepare(`INSERT INTO companies (id,name,website,careers_url,source,status,checked_at,next_check_at,payload)
    VALUES (?,?,?,?,'agent','ok',1,1,'{}')`).run(id, id, website, careers);
  add("hn", "https://news.ycombinator.com/", "https://news.ycombinator.com/jobs");
  add("jll", "https://www.jll.co.in/", "https://thejobcompany.co.in/job-category/internships");
  add("real", "https://punesoft.example/", "https://punesoft.example/careers");
  assert.equal(await dropNonEmployers(d), 2);
  assert.deepEqual(d.sql.prepare("SELECT id FROM companies WHERE status='ok'").all().map((r) => r.id), ["real"]);
  for (const name of ["at SUPERCODE®", "in IT Services & Technology", "End-to-End IT Services | DEV IT", "Software Development in Mumbai"])
    assert.equal(poorName(name), true, name);
  assert.equal(poorName("Talentica Software"), false);
});
