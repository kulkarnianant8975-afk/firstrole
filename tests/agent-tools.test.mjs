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
