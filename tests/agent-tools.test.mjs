import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { handleMCP } from "../server/mcp.mjs";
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
const KEY = "a".repeat(40);
const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const written = (iso) => { const [y, m, d] = iso.split("-"); return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`; };
const body = `We are hiring a Java Developer to join our engineering team in Pune. You will build and maintain
  web services in Java and Spring Boot, write SQL queries, fix bugs and learn from senior engineers every day.
  This role is open to freshers: 0–1 years of experience. B.E./B.Tech graduates of 2025 and 2026 can apply.`;
const page = (posted) => `<html><body><nav>Home Careers</nav><h1>Java Developer</h1>
  <p>Location: Pune, Maharashtra</p><p>Date Opened ${posted}</p><p>${body}</p>
  <ul><li>Salary: as per industry</li></ul></body></html>`;

async function call(env, name, args) {
  const r = await handleMCP(new Request("https://firstrole.test/mcp/" + KEY, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }), env);
  const { result } = await r.json();
  return { error: result.isError, data: result.isError ? result.content[0].text : JSON.parse(result.content[0].text) };
}

function setup(t, pages) {
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    if (pages[url] !== undefined) return new Response(pages[url], { headers: { "content-type": "text/html" } });
    return new Response("not found", { status: 404 });
  });
  return { DB: db(), FIRSTROLE_MCP_TOKEN: KEY, FIRSTROLE_PAGE_PAUSE_MS: "0" };
}
const job = (over = {}) => ({
  url: "https://punesoft.example/careers/java-developer", company: "Pune Soft", title: "Java Developer",
  location: "Pune, Maharashtra",
  description_excerpt: "We are hiring a Java Developer to join our engineering team in Pune. You will build and maintain web services in Java and Spring Boot, write SQL queries, fix bugs",
  experience_quote: "This role is open to freshers: 0–1 years of experience.",
  posted_date: daysAgo(2), employment_type: "Full-time", ...over,
});

test("the agent's job is verified on the page and published without a person", async (t) => {
  const env = setup(t, { "https://punesoft.example/careers/java-developer": page(written(daysAgo(2))) });
  const r = await call(env, "submit_job", job());
  assert.equal(r.error, false, r.data);
  assert.equal(r.data.outcome, "published", r.data.reason);
  assert.equal(r.data.posted, daysAgo(2));
  const stored = JSON.parse(env.DB.sql.prepare("SELECT payload FROM jobs").get().payload);
  assert.equal(stored.reviewedBy, "claude-agent");
  assert.equal(visible({ ...stored, status: "verified" }), true);
  const brief = await call(env, "get_brief", {});
  assert.equal(brief.data.live_jobs.length, 1);
  assert.equal(brief.data.already_submitted_last_14_days[0].outcome, "published");
  // The same address is not read again the same day.
  assert.equal((await call(env, "submit_job", job())).data.outcome, "already_submitted");
  // The agent can take it down.
  assert.equal((await call(env, "remove_job", { job_id: r.data.job_id, reason: "The page now says the position is filled." })).data.outcome, "removed");
  assert.equal((await call(env, "list_jobs", { status: "live" })).data.length, 0);
});

test("invented passages, invented dates and job sites are refused", async (t) => {
  const at = "https://punesoft.example/careers/java-developer";
  const env = setup(t, { [at]: page(written(daysAgo(2))), [at + "?x=1"]: page(written(daysAgo(2))), [at + "?x=2"]: page(written(daysAgo(2))) });
  assert.match((await call(env, "submit_job", job({ url: "https://www.linkedin.com/jobs/view/1/" }))).data, /job site/);
  assert.match((await call(env, "submit_job", job({ experience_quote: "Freshers are welcome to apply." }))).data, /not on the page/);
  assert.match((await call(env, "submit_job", job({ url: "https://punesoft.example/careers/java-developer?x=1", posted_date: daysAgo(1) }))).data, /does not show the date/);
  assert.match((await call(env, "submit_job", job({ url: "https://punesoft.example/careers/java-developer?x=2", description_excerpt: "Freshers needed for a great Java role in our Pune office with excellent growth prospects and mentoring by our senior engineers, apply now to join us and grow your career fast" }))).data, /not on the page/);
  assert.equal(env.DB.sql.prepare("SELECT COUNT(*) n FROM jobs").get().n, 0);
});

test("an old posting is held, and a page without 'full-time' needs the agent's reason", async (t) => {
  const env = setup(t, {
    "https://old.example/jobs/1": page(written(daysAgo(45))),
    "https://new.example/jobs/2": page(written(daysAgo(2))),
  });
  const held = await call(env, "submit_job", job({ url: "https://old.example/jobs/1", posted_date: daysAgo(45) }));
  assert.equal(held.data.outcome, "held");
  assert.match(held.data.reason, /more than 30 days ago/);
  const noFullTime = job({ url: "https://new.example/jobs/2", employment_type: undefined, posted_date: undefined });
  const first = await call(env, "submit_job", noFullTime);
  assert.equal(first.data.outcome, "held");
  assert.equal(first.data.posted, daysAgo(2));
  assert.match(first.data.reason, /Full-time employment is not explicit/);
  const brief = await call(env, "get_brief", {});
  assert.equal(brief.data.held_only_for_full_time.length, 1);
  const confirmed = await call(env, "confirm_full_time", { job_id: first.data.job_id, reason: "Graduate hiring for a permanent engineering team role with salary." });
  assert.equal(confirmed.data.outcome, "published", confirmed.data.reason);
  assert.match(confirmed.data.reason, /confirmed it is full-time/);
});

test("the agent adds employers to watch", async (t) => {
  const env = setup(t, {});
  const r = await call(env, "add_companies", { companies: [
    { name: "Pune Soft", website: "https://punesoft.example/", careers_url: "https://punesoft.example/careers" },
    { name: "Bad", website: "https://www.naukri.com/" },
  ] });
  assert.equal(r.data.added, 1);
  assert.equal(env.DB.sql.prepare("SELECT careers_url FROM companies").get().careers_url, "https://punesoft.example/careers");
});

test("a date written 09/12/2026 can be confirmed either way, but is not guessed", async () => {
  const { datesIn, postingDates } = await import("../server/policy.mjs");
  assert.deepEqual([...datesIn("Date Opened 09/12/2026")].sort(), ["2026-09-12", "2026-12-09"]);
  assert.equal(postingDates("Date Opened 09/12/2026").postedDate, null);
});

test("text copied from read_page is accepted by submit_job, even on a page with no date", async (t) => {
  const url = "https://nodate.example/careers/python";
  const html = `<html><head><title>Python Developer | No Date Ltd</title></head><body>
    <div><h2>Python Developer</h2><p>Location: Nagpur</p>
    <ul><li>Build REST APIs in Python &amp; Django for our clients' e-commerce platforms.</li>
    <li>Write clean, tested code and review pull requests with the team.</li>
    <li>Work with PostgreSQL, Redis and AWS every day.</li></ul>
    <p>Experience: Fresher</p><p>Employment type: Full-time</p>
    <a href="/careers">All openings</a></div></body></html>`;
  const env = setup(t, { [url]: html });
  const page = (await call(env, "read_page", { url })).data;
  assert.equal(page.title, "Python Developer | No Date Ltd");
  assert.deepEqual(page.dates_on_page, []);
  assert.equal(page.links[0].text, "All openings");
  const lines = page.text.split("\n");
  const excerpt = lines.slice(lines.indexOf("Build REST APIs in Python & Django for our clients' e-commerce platforms."), lines.indexOf("Work with PostgreSQL, Redis and AWS every day.") + 1).join("\n");
  const r = await call(env, "submit_job", { url, company: "No Date Ltd", title: "Python Developer", location: "Nagpur, Maharashtra",
    description_excerpt: excerpt, experience_quote: "Experience: Fresher", employment_type: "Full-time" });
  assert.equal(r.data.outcome, "published", r.data.reason);
  const stored = JSON.parse(env.DB.sql.prepare("SELECT payload FROM jobs").get().payload);
  assert.ok(Number.isFinite(stored.firstFoundAt));
  const { assess } = await import("../server/policy.mjs");
  const later = stored.firstFoundAt + 31 * 86400000;
  assert.match(assess({ ...stored, checkedAt: later }, later).reason, /no posted date/);
});

test("a refused submission can be corrected at once, and a structured posting date counts", async (t) => {
  const url = "https://structured.example/jobs/django";
  const posted = daysAgo(3);
  const html = `<html><head><script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title: "Django Developer (Fresher)", datePosted: posted, description: "x" })}</script></head>
    <body><h1>Django Developer (Fresher)</h1><p>Pune, Maharashtra. Full-time.</p><p>${body}</p></body></html>`;
  const env = setup(t, { [url]: html });
  const base = job({ url, title: "Django Developer", experience_quote: "This role is open to freshers: 0–1 years of experience." });
  assert.match((await call(env, "submit_job", { ...base, posted_date: daysAgo(9) })).data, /does not show the date/);
  const r = await call(env, "submit_job", { ...base, posted_date: posted });
  assert.equal(r.error, false, r.data);
  assert.equal(r.data.posted, posted);
  assert.equal((await call(env, "submit_job", base)).data.outcome, "already_submitted");
});

const lead = (id, over = {}) => ({ id, company: "Scoutit", title: "Software Developer Fresher", location: "Pune, India",
  description: "", discoveryUrl: `https://www.linkedin.com/jobs/view/${id.replace(/\D/g, "") || 1}/`, source: "www.linkedin.com",
  sourceKind: "job-alert-email", status: "review", official: false, active: true, checkedAt: Date.now() - 3600_000,
  reason: "Employer identity and its official careers URL need confirmation.", ...over });
const putLead = (env, job) => env.DB.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)").run(job.id, job.status, job.checkedAt, JSON.stringify(job));

test("the brief lists leads in our tracks, fresher titles and smaller companies first; report_lead parks or closes them", async (t) => {
  const env = setup(t, {});
  putLead(env, lead("l1", { company: "Infosys", title: "Java Developer Fresher" }));
  putLead(env, lead("l2", { company: "Tiny Labs", title: "Junior Java Developer" }));
  putLead(env, lead("l3", { company: "Scoutit", title: "QA Engineer - Fresher" }));
  putLead(env, lead("l4", { company: "Acme", title: "Mechanical Design Engineer" }));
  putLead(env, lead("l5", { company: "Old Co", title: "Python Developer Fresher", checkedAt: Date.now() - 40 * 86400000 }));
  let brief = (await call(env, "get_brief", {})).data;
  assert.deepEqual(brief.leads_to_find_on_company_sites.map((l) => l.job_id), ["l3", "l1", "l2"]);
  assert.equal(brief.leads_to_find_on_company_sites[0].track, "Software Tester");
  assert.equal(brief.leads_to_find_on_company_sites[1].large_employer, true);
  assert.equal((await call(env, "report_lead", { job_id: "l3", outcome: "maybe", note: "Looked everywhere for it." })).error, true);
  assert.equal((await call(env, "report_lead", { job_id: "l3", outcome: "not_on_company_site", note: "Careers page lists no QA role." })).data.outcome, "lead_parked_for_7_days");
  putLead(env, lead("l6", { company: "Infosys", title: "Java Developer - Fresher", checkedAt: Date.now() - 60_000 }));
  const closed = (await call(env, "report_lead", { job_id: "l1", outcome: "not_fresher", note: "Infosys page asks for 2 years." })).data;
  assert.equal(closed.outcome, "lead_closed");
  assert.equal(closed.duplicates_handled, 1);
  assert.equal(env.DB.sql.prepare("SELECT status FROM jobs WHERE id='l6'").get().status, "rejected");
  brief = (await call(env, "get_brief", {})).data;
  assert.deepEqual(brief.leads_to_find_on_company_sites.map((l) => l.job_id), ["l2"]);
  assert.equal(env.DB.sql.prepare("SELECT status FROM jobs WHERE id='l1'").get().status, "rejected");
});

test("a fresher-titled LinkedIn lead is published only when the company's own website names it and links to its LinkedIn", async (t) => {
  const site = `<html><body><h1>Scoutit</h1><p>Scoutit builds hiring software in Pune.</p>
    <a href="https://www.linkedin.com/company/scoutit/">LinkedIn</a></body></html>`;
  const env = setup(t, {
    "https://scoutit.example/": site,
    "https://nolink.example/": "<html><body><h1>Scoutit</h1><p>Scoutit builds hiring software.</p></body></html>",
    "https://other.example/": "<html><body><h1>Other Co</h1><a href='https://www.linkedin.com/company/other/'>in</a></body></html>",
  });
  putLead(env, lead("l11"));
  putLead(env, lead("l12", { title: "Software Developer" }));
  const publish = (job_id, company_website) => call(env, "publish_linkedin_job", { job_id, company_website, note: "Real company site with its LinkedIn." });
  assert.match((await publish("l12", "https://scoutit.example/")).data, /does not say it is for freshers/);
  assert.match((await publish("l11", "https://nolink.example/")).data, /no link to the company's LinkedIn/);
  assert.match((await publish("l11", "https://other.example/")).data, /does not name Scoutit/);
  assert.match((await publish("l11", "https://www.naukri.com/scoutit")).data, /own https website/);
  const done = await publish("l11", "https://scoutit.example/");
  assert.equal(done.data.outcome, "published");
  assert.match(done.data.reason, /research agent/);
  const stored = JSON.parse(env.DB.sql.prepare("SELECT payload FROM jobs WHERE id='l11'").get().payload);
  assert.equal(stored.applyRoute, "linkedin");
  assert.equal(stored.track, "Software Engineer");
  assert.equal(visible({ ...stored, status: "verified" }), true);
  // The check lasts 7 days, like a staff check.
  assert.equal(visible({ ...stored, status: "verified" }, Date.now() + 8 * 86400000), false);
});

test("Zoho Recruit pages: jobs kept as page data can be read and submitted", async (t) => {
  const zohoJob = { Posting_Title: "Java Developer - Fresher", City: "Pune", State: "Maharashtra", Country: "India",
    Date_Opened: daysAgo(3), Job_Type: "Full time", Work_Experience: "Fresher", id: "4548800001",
    Job_Description: `<p>${body}</p>` };
  const attr = JSON.stringify([zohoJob]).replace(/"/g, "&#34;");
  // As Zoho writes it: JSON inside a JavaScript string, with backslashes doubled.
  const js = JSON.stringify([zohoJob]).replace(/\\/g, "\\\\").replace(/"/g, "\\x22").replace(/-/g, "\\-").replace(/\//g, "\\/");
  const env = setup(t, {
    "https://punesoft.zohorecruit.in/jobs/Careers": `<html><body><div id="root"></div><input type="hidden" value="${attr}" id="jobs"></body></html>`,
    "https://punesoft.zohorecruit.in/jobs/Careers/4548800001/Java-Developer-Fresher":
      `<html><head><title>Pune Soft - Java Developer</title></head><body><script>var jobs = JSON.parse('${js}');</script></body></html>`,
  });
  const read = (await call(env, "read_page", { url: "https://punesoft.zohorecruit.in/jobs/Careers" })).data;
  assert.match(read.text, /Work experience: Fresher/);
  assert.equal(read.links[0].url, "https://punesoft.zohorecruit.in/jobs/Careers/4548800001/Java-Developer-Fresher");
  assert.equal(read.structured_job_postings[0].date_posted, daysAgo(3));
  const result = await call(env, "submit_job", job({
    url: read.links[0].url, title: "Java Developer - Fresher", experience_quote: "Work experience: Fresher",
    posted_date: daysAgo(3), employment_type: undefined }));
  assert.ok(!result.error, result.data);
  assert.equal(result.data.outcome, "published", JSON.stringify(result.data));
});

test("a watched company leaves the brief once the agent reads its careers page, and stays off when the checker rewrites it", async (t) => {
  const env = setup(t, {
    "https://punesoft.example/careers": "<html><body><h1>Careers</h1><a href='/careers/java-developer'>Java Developer</a></body></html>",
    "https://jobs.lever.co/nagpurlabs/123": "<html><body><h1>Python Developer</h1></body></html>",
  });
  const add = (id, name, website, careers) => env.DB.sql.prepare(`INSERT INTO companies (id,name,website,careers_url,source,status,checked_at,next_check_at,payload)
    VALUES (?,?,?,?,'agent','ok',1,1,'{}')`).run(id, name, website, careers);
  add("a", "Pune Soft", "https://punesoft.example/", "https://punesoft.example/careers");
  add("b", "Nagpur Labs", "https://nagpurlabs.example/", "https://jobs.lever.co/nagpurlabs");
  add("c", "Other Lever Co", "https://otherco.example/", "https://jobs.lever.co/otherco");
  assert.equal((await call(env, "get_brief", {})).data.companies_waiting, 3);
  assert.ok(!(await call(env, "read_page", { url: "https://punesoft.example/careers" })).error);
  // A job page on a hiring system counts for that company only, not every company on it.
  assert.ok(!(await call(env, "read_page", { url: "https://jobs.lever.co/nagpurlabs/123" })).error);
  // The free checker rewrites the payload; the agent's read is kept.
  env.DB.sql.prepare("UPDATE companies SET payload=json_set(?,'$.agentReadAt',json_extract(payload,'$.agentReadAt')) WHERE id='a'")
    .run(JSON.stringify({ jobs: 2 }));
  const brief = (await call(env, "get_brief", {})).data;
  assert.equal(brief.companies_waiting, 1);
  assert.deepEqual(brief.watched_companies_with_openings.map((c) => c.company), ["Other Lever Co"]);
  assert.equal(JSON.parse(env.DB.sql.prepare("SELECT payload FROM companies WHERE id='a'").get().payload).jobs, 2);
});

test("only leads titled for people starting out reach the agent; large employers' leads need a fresher title", async () => {
  const { agentLeads } = await import("../server/agent-tools.mjs");
  const now = Date.now();
  const lead = (id, company, title) => ({ id, company, title, track: "Java Developer", status: "review", official: false,
    discoveryUrl: `https://www.linkedin.com/jobs/view/${id}/`, location: "Pune", checkedAt: now - 1000 });
  const ids = agentLeads([lead("1", "HCLTech", "Java Developer"), lead("2", "HCLTech", "Java Developer Fresher"),
    // An ordinary title: its company goes to the company finder, not to the agent.
    lead("3", "Pune Soft", "Java Developer"), lead("4", "Pune Soft", "Junior Java Developer"),
    lead("5", "HCLTech", "Associate Java Developer")], {}, now).map(({ job }) => job.id);
  assert.deepEqual(ids.sort(), ["2", "4"]);
});

test("a company whose site refuses automated reading is marked blocked and leaves the brief", async (t) => {
  const env = setup(t, { "https://blocked.example/robots.txt": "User-agent: *\nDisallow: /\n" });
  env.DB.sql.prepare(`INSERT INTO companies (id,name,website,careers_url,source,status,checked_at,next_check_at,payload)
    VALUES ('x','Blocked Co','https://blocked.example/','https://blocked.example/careers','agent','ok',1,1,'{}')`).run();
  assert.equal((await call(env, "get_brief", {})).data.companies_waiting, 1);
  const read = await call(env, "read_page", { url: "https://blocked.example/careers" });
  assert.equal(read.error, true);
  assert.match(read.data, /marked blocked/);
  assert.equal(env.DB.sql.prepare("SELECT status FROM companies WHERE id='x'").get().status, "blocked");
  assert.equal((await call(env, "get_brief", {})).data.companies_waiting, 0);
});

test("job-ad and staffing companies are not leads, and a LinkedIn job already live is not published twice", async (t) => {
  const site = `<html><body><h1>Scoutit</h1><p>Scoutit builds hiring software in Pune.</p>
    <a href="https://www.linkedin.com/company/scoutit/">LinkedIn</a></body></html>`;
  const env = setup(t, { "https://scoutit.example/": site });
  putLead(env, lead("l21", { company: "Joveo AI", title: "Fresher Java Developer" }));
  putLead(env, lead("l22", { company: "Prime Staffing Solutions", title: "Java Developer Fresher" }));
  putLead(env, lead("l23", { location: "Pune District" }));
  putLead(env, lead("l24", { location: "India" }));
  putLead(env, lead("l25", { location: "India", checkedAt: Date.now() - 7200_000 }));
  const brief = (await call(env, "get_brief", {})).data;
  // The two staffing leads are left out; the three city copies are listed once.
  assert.equal(brief.leads_to_find_on_company_sites.length, 1);
  assert.equal(brief.leads_to_find_on_company_sites[0].company, "Scoutit");
  assert.match((await call(env, "publish_linkedin_job", { job_id: "l21", company_website: "https://scoutit.example/", note: "Company site." })).data, /title rules it out/);
  const publish = (job_id) => call(env, "publish_linkedin_job", { job_id, company_website: "https://scoutit.example/", note: "Real company site with its LinkedIn." });
  assert.equal((await publish("l23")).data.outcome, "published");
  // Its copies for other cities are closed at once.
  for (const id of ["l24", "l25"])
    assert.equal(env.DB.sql.prepare("SELECT status FROM jobs WHERE id=?").get(id).status, "rejected");
  // A copy that arrives later is answered as a duplicate.
  putLead(env, lead("l26", { location: "Bengaluru" }));
  const again = (await publish("l26")).data;
  assert.equal(again.outcome, "duplicate_of_live_job");
  assert.equal(again.live_job_id, "l23");
  assert.equal(env.DB.sql.prepare("SELECT status FROM jobs WHERE id='l26'").get().status, "rejected");
});

test("only hand-approved live jobs older than 2 days are given to the agent to re-check", async (t) => {
  const env = setup(t, {});
  const now = Date.now();
  const handJob = (id, over) => ({ ...lead(id), status: "verified", applyRoute: "company", reviewTier: "staff-checked",
    leadChecks: { linkOpen: true, companyReal: true, fresher: true, india: true }, indiaEligible: true, track: "Software Engineer",
    companyApplyUrl: "https://scoutit.example/jobs/1", reviewedBy: "google:1", ...over });
  putLead(env, handJob("h1", { staffCheckedAt: now - 3 * 86400000 }));
  putLead(env, handJob("h2", { staffCheckedAt: now - 3600_000 }));
  const brief = (await call(env, "get_brief", {})).data;
  assert.deepEqual(brief.live_jobs.map((j) => j.job_id).sort(), ["h1", "h2"]);
  assert.deepEqual(brief.live_jobs_to_recheck.map((j) => [j.job_id, j.url]), [["h1", "https://scoutit.example/jobs/1"]]);
});

test("a company on Keka needs no agent: it stays off the agent's list, and a Keka page is answered, not submitted", async (t) => {
  const env = setup(t, {});
  const add = (id, name, website, careers, payload) => env.DB.sql.prepare(`INSERT INTO companies (id,name,website,careers_url,source,status,checked_at,next_check_at,payload)
    VALUES (?,?,?,?,'agent','ok',1,1,?)`).run(id, name, website, careers, payload);
  add("k", "Softmason", "https://softmason.keka.com/", "https://softmason.keka.com/careers", JSON.stringify({ structured: "keka" }));
  add("p", "Pune Soft", "https://punesoft.example/", "https://punesoft.example/careers", "{}");
  const brief = (await call(env, "get_brief", {})).data;
  assert.equal(brief.companies_waiting, 1);
  assert.deepEqual(brief.watched_companies_with_openings.map((c) => c.company), ["Pune Soft"]);
  const answer = await call(env, "submit_job", job({ url: "https://newco.keka.com/careers/jobdetails/77", company: "NewCo" }));
  assert.equal(answer.data.outcome, "read_by_1st_role");
  assert.match(answer.data.reason, /now on the watched list/);
  assert.equal(env.DB.sql.prepare("SELECT COUNT(*) AS n FROM jobs").get().n, 0);
  assert.deepEqual({ ...env.DB.sql.prepare("SELECT website, careers_url FROM companies WHERE name='NewCo'").get() },
    { website: "https://newco.keka.com/", careers_url: "https://newco.keka.com/careers" });
});
