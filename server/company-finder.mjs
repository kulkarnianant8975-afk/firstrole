// The company finder. Small companies often post fresher jobs only on their own
// careers page, so the worker keeps a list of companies and reads each careers
// page about once a week. The list grows from the Google Sheet contacts and from a
// few daily web searches for IT companies in Indian cities.
import { assess, digest, plain, roleFor, validHTTPS, postedTooLongAgo, newJobDays } from "./policy.mjs";
import { jobObjects } from "./lead-intake.mjs";
import { findCareerPage, detectATS } from "./sheet-intake.mjs";
import { isCourseSite, discoverCompany } from "./providers.mjs";
import { recordSource } from "./collection.mjs";
import { spendSearch } from "./search-budget.mjs";
import { readPublicPage, BlockedError } from "./page-reader.mjs";
import { judgePosting, officialJob, aiPostings } from "./lead-research.mjs";
import { sitemapPostings } from "./sitemap-jobs.mjs";
import sitemapEmployers from "../config/sitemap-employers.json" with { type: "json" };

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const RECHECK = { ok: 7 * DAY, "no-jobs": 7 * DAY, "no-careers": 30 * DAY, blocked: 30 * DAY, error: 3 * DAY };
const MAX_DETAIL_PAGES = 8;
// Job pages remembered per company for the Agent activity page.
const LOG_SIZE = 100;
const CITIES = ["Pune", "Bengaluru", "Hyderabad", "Chennai", "Noida", "Mumbai", "Ahmedabad", "Indore",
  "Nagpur", "Coimbatore", "Kochi", "Gurugram", "Kolkata", "Jaipur", "Chandigarh", "Nashik", "Aurangabad"];
const QUERIES = [
  (city) => `"careers at" software company ${city}`,
  (city) => `"join our team" IT services company ${city} careers`,
  (city) => `startup ${city} "careers" "we are hiring" developer`,
];
// Sites that list other companies or jobs, never an employer's own website.
const notEmployer =
  /(?:^|\.)(?:linkedin\.com|naukri\.com|indeed\.com|glassdoor\.[a-z.]+|foundit\.in|internshala\.com|shine\.com|timesjobs\.com|monster\.com|apna\.co|cutshort\.io|instahyre\.com|wellfound\.com|ambitionbox\.com|justdial\.com|sulekha\.com|indiamart\.com|clutch\.co|goodfirms\.co|zaubacorp\.com|tofler\.in|crunchbase\.com|tracxn\.com|wikipedia\.org|youtube\.com|facebook\.com|instagram\.com|quora\.com|reddit\.com|medium\.com|freshersworld\.com|jobaaj\.com|hirist\.tech|iimjobs\.com|github\.com|google\.com|economictimes\.indiatimes\.com|business-standard\.com|yourstory\.com|inc42\.com|simplyhired\.[a-z.]+|hiredoor\.in|gullyhire\.in|weekday\.works|workindia\.in|placementindia\.com|quikr\.com|interviewbit\.com|faceprep\.in|builtin[a-z]*\.(?:com|in)|myinternships\.in|hirearrive\.in|productbased\.in|askbengaluru\.com|businessmatters\.in|mapmyhyd\.com|tcsion\.com|lpu\.in|jooble\.org|careerjet\.[a-z.]+|adzuna\.[a-z.]+|freshersnow\.com|fresherslive\.com|offcampusjobs4u\.com|jobsarkari\.com|sarkariresult\.com|[a-z-]+\.(?:ac|edu|gov|nic)\.in)$/i;
// Result titles of lists, guides and job boards rather than one company's page.
const listingTitle =
  /\b(?:top|best|list of|\d+\+?\s+(?:it|software|startups?|companies|jobs|openings)|companies|jobs in|openings in|hiring in|vacancies|salary|internships?|courses?|institute|university|college|builders?|real estate)\b|\d{1,3},\d{3}/i;
const jobPath = /\/(?:jobs?|careers?|openings?|positions?|vacanc(?:y|ies)|opportunit(?:y|ies))\/[^/?#]{3,}/i;

export function looksLikeEmployer(name, website) {
  try {
    const host = new URL(website).hostname;
    return !notEmployer.test(host) && !isCourseSite(website) && !listingTitle.test(name);
  } catch {
    return false;
  }
}

export async function companyId(website) {
  return digest(new URL(website).origin.toLowerCase());
}

async function addCompany(db, { name, website, careersUrl = null, source }) {
  if (!validHTTPS(website) || notEmployer.test(new URL(website).hostname) || isCourseSite(website)) return false;
  const origin = new URL(website).origin + "/";
  const result = await db.prepare(`INSERT INTO companies (id,name,website,careers_url,source,status,checked_at,next_check_at,payload)
    VALUES (?,?,?,?,?,'new',0,0,'{}') ON CONFLICT(id) DO NOTHING`)
    .bind(await companyId(origin), String(name).slice(0, 120), origin, careersUrl, source).run();
  return Boolean(result.meta.changes);
}

// Brings sheet contacts in and spends the daily company-search budget on new names.
export async function findCompanies(db, env, { now = Date.now(), employers = sitemapEmployers } = {}) {
  let added = 0, searches = 0;
  // Employers that list every job in a public sitemap; reading it costs nothing.
  for (const employer of employers) {
    if (!validHTTPS(employer.website) || !validHTTPS(employer.sitemap)) continue;
    const origin = new URL(employer.website).origin + "/";
    const result = await db.prepare(`INSERT INTO companies (id,name,website,careers_url,source,status,checked_at,next_check_at,payload)
      VALUES (?,?,?,?,'sitemap','new',0,0,?)
      ON CONFLICT(id) DO UPDATE SET payload=json_set(companies.payload,'$.sitemap',json_extract(excluded.payload,'$.sitemap'))
      WHERE json_extract(companies.payload,'$.sitemap') IS NOT json_extract(excluded.payload,'$.sitemap')`)
      .bind(await companyId(origin), employer.company, origin, employer.website, JSON.stringify({ sitemap: employer.sitemap })).run();
    if (result.meta.changes) added++;
  }
  for (const row of (await db.prepare("SELECT payload FROM contacts").bind().all()).results) {
    const contact = JSON.parse(row.payload);
    if (!validHTTPS(contact.careerUrl)) continue;
    const careers = new URL(contact.careerUrl).pathname.length > 1 ? contact.careerUrl : null;
    if (await addCompany(db, { name: contact.company || new URL(contact.careerUrl).hostname,
      website: contact.careerUrl, careersUrl: careers, source: "sheet" })) added++;
  }
  if (!env.BRAVE_SEARCH_API_KEY) return { added, searches };
  // Rotate through city and query pairs so each runs about once a month.
  const day = Math.floor(now / DAY);
  for (let i = 0; i < CITIES.length * QUERIES.length; i++) {
    const n = (day * 7 + i) % (CITIES.length * QUERIES.length);
    const query = QUERIES[n % QUERIES.length](CITIES[Math.floor(n / QUERIES.length)]);
    const ticket = await spendSearch(db, env, "companies", query, { now, repeatWithinMs: 25 * DAY });
    if (ticket.reason === "budget") break;
    if (!ticket.ok) continue;
    searches++;
    const url = new URL("https://api.search.brave.com/res/v1/web/search");
    url.search = new URLSearchParams({ q: query, count: "20", country: "IN" });
    let results = [];
    try {
      const response = await fetch(url, {
        headers: { "X-Subscription-Token": env.BRAVE_SEARCH_API_KEY, Accept: "application/json" },
        signal: AbortSignal.timeout(15000),
      });
      if (response.ok) results = (await response.json()).web?.results || [];
    } catch {
      /* A failed search only delays discovery to a later day. */
    }
    for (const result of results) {
      if (!validHTTPS(result.url) || listingTitle.test(plain(result.title || ""))) continue;
      const name = plain(result.title || "").split(/\s+[|–—-]\s+/)[0].replace(/\b(?:careers?|jobs?|home)\b/gi, "").trim() ||
        new URL(result.url).hostname;
      const careers = jobPath.test(new URL(result.url).pathname) || /career|jobs/i.test(new URL(result.url).pathname)
        ? result.url : null;
      if (await addCompany(db, { name, website: result.url, careersUrl: careers, source: "search" })) added++;
    }
  }
  return { added, searches };
}

// Job pages linked from a careers page: links named like a job in the four tracks
// come first (careers lists often link titles only), then job-shaped addresses.
function detailLinks(html, base) {
  const origin = new URL(base).origin;
  const named = [], shaped = [];
  const seen = new Set();
  for (const match of String(html).matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let url;
    try {
      url = new URL(match[1].replace(/&amp;/g, "&").replace(/\\+$/, ""), base);
    } catch {
      continue;
    }
    if (url.origin !== origin || url.href === base || seen.has(url.href)) continue;
    seen.add(url.href);
    const label = plain(match[2]);
    if (label && roleFor(label)) named.push({ url: url.href, label });
    else if (jobPath.test(url.pathname)) shaped.push({ url: url.href, label });
  }
  return [...named, ...shaped].slice(0, MAX_DETAIL_PAGES);
}

// Reads one company's careers page and the job pages it links to. Returns the
// in-track postings found, each with the page it came from.
async function readCareers(company, env, spend) {
  const saved = JSON.parse(company.payload || "{}");
  if (saved.sitemap) {
    const read = await sitemapPostings(saved.sitemap, { seen: saved.seen,
      limit: Number(env.FIRSTROLE_SITEMAP_PAGES_PER_RUN) || 30, newerThanDays: newJobDays(env) });
    const postings = read.found.filter(({ posting }) => roleFor(posting.title, plain(posting.description || "")));
    return {
      status: read.blocked ? "blocked" : postings.length ? "ok" : "no-jobs",
      careersUrl: company.careers_url, postings, pagesRead: read.pagesRead, pages: read.pages,
      keep: { sitemap: saved.sitemap, seen: read.seen, progress: { jobs: read.candidates, unread: read.remaining } },
      // Come back next hour while unread job pages remain, otherwise tomorrow.
      nextCheckIn: read.blocked ? RECHECK.blocked : read.remaining > 0 ? HOUR : DAY,
      note: `${read.candidates} India IT jobs in the sitemap; ${read.remaining} not read yet.`,
    };
  }
  let careersUrl = company.careers_url;
  if (!careersUrl) {
    const home = await readPublicPage(company.website, env);
    careersUrl = findCareerPage(home.html, home.url);
    if (!careersUrl) return { status: "no-careers", postings: [] };
  }
  const careers = await readPublicPage(careersUrl, env);
  // A job board linked from the company's own careers page is theirs, and its
  // public feed gives complete, structured jobs at no cost.
  const ats = detectATS(careers.html, careers.url);
  if (ats) {
    const board = await discoverCompany({ company: company.name, careerUrl: careers.url, ...ats });
    return { status: board.jobs.length ? "ok" : "no-jobs", careersUrl: careers.url, postings: [], boardJobs: board.jobs };
  }
  const found = [];
  const take = (posting, page) => {
    // A careers link that ends on a job portal is not the employer's own page.
    if (typeof posting?.title !== "string" || notEmployer.test(new URL(page.url).hostname)) return;
    if (roleFor(posting.title, plain(posting.description || ""))) found.push({ posting, page });
  };
  for (const posting of jobObjects(careers.html)) take(posting, careers);
  if (!found.length) {
    for (const link of detailLinks(careers.html, careers.url)) {
      try {
        const page = await readPublicPage(link.url, env);
        const postings = jobObjects(page.html);
        for (const posting of postings) take(posting, page);
        // A job page without structured data is read by the AI, named after its link.
        if (!postings.length && link.label)
          for (const posting of await aiPostings(page, env, link.label, spend)) take(posting, page);
      } catch (error) {
        if (error instanceof BlockedError) break;
      }
    }
  }
  // Still nothing: the AI reads the careers page itself.
  if (!found.length)
    for (const posting of await aiPostings(careers, env, "", spend)) take(posting, careers);
  return { status: found.length ? "ok" : "no-jobs", careersUrl: careers.url, postings: found };
}

export async function checkCompanies(db, env, { limit = 15, now = Date.now() } = {}) {
  const due = (await db.prepare("SELECT * FROM companies WHERE next_check_at<=? ORDER BY next_check_at ASC LIMIT ?")
    .bind(now, limit).all()).results;
  const counts = { checked: 0, jobs: 0, published: 0, held: 0, blocked: 0, aiReads: 0, errors: 0, pagesRead: 0, old: 0 };
  const spend = async (kind, query) => {
    const ticket = await spendSearch(db, env, kind, query, { now });
    if (ticket.ok) counts.aiReads++;
    return ticket.ok;
  };
  for (const company of due) {
    let result;
    try {
      result = await readCareers(company, env, spend);
    } catch (error) {
      result = { status: error instanceof BlockedError ? "blocked" : "error", postings: [], note: error.message };
    }
    counts.checked++;
    counts.pagesRead += result.pagesRead || 0;
    let jobs = 0;
    // What happened to each job page read this time, for staff to see.
    const log = (result.pages || []).map((entry) => ({ ...entry, at: now }));
    const mark = (url, posting, result, tone) => {
      const entry = log.find((item) => item.url === url && !item.result);
      const fields = { title: posting.title, posted: String(posting.datePosted || posting.postedDate || "").slice(0, 10), result, tone };
      if (entry) Object.assign(entry, fields);
      else log.push({ url, at: now, ...fields });
    };
    const old = (posting) => `Posted ${String(posting.datePosted || posting.postedDate).slice(0, 10)}, more than ${newJobDays(env)} days ago`;
    const outcome = (job) => job.status === "verified" ? ["Published for students", "good"]
      : job.status === "rejected" ? [`Not shown: ${job.reason}`, "bad"] : [`Held for staff: ${job.reason}`, "warn"];
    // Board jobs carry their own requisition ids; the daily run rechecks the eligible ones.
    for (const job of result.boardJobs || []) {
      if (postedTooLongAgo(job, env, now) && !(await db.prepare("SELECT id FROM jobs WHERE id=?").bind(job.id).first())) {
        counts.old++;
        mark(job.officialUrl, job, old(job), "muted");
        continue;
      }
      mark(job.officialUrl, job, ...outcome(job));
      await db.prepare(`INSERT INTO jobs (id,status,checked_at,payload) VALUES (?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET status=excluded.status,checked_at=excluded.checked_at,payload=excluded.payload
        WHERE jobs.status<>'verified'`)
        .bind(job.id, job.status, job.checkedAt, JSON.stringify({ ...job, foundBy: "company-finder" })).run();
      await recordSource(db, job.id, job.officialUrl, "official");
      jobs++;
      if (job.status === "rejected") counts.blocked++;
      else counts.held++;
    }
    for (const { posting, page } of result.postings) {
      if (postedTooLongAgo({ postedDate: posting.datePosted }, env, now)) {
        counts.old++;
        mark(page.url, posting, old(posting), "muted");
        continue;
      }
      const verdict = judgePosting(posting, page.url, company.name);
      if (verdict.outcome === "rejected") {
        counts.blocked++;
        mark(page.url, posting, "Rejected: " + verdict.reason.replace(/^.*?: /, ""), "bad");
        continue;
      }
      // A careers page reached from the company's own site is the employer's page.
      let job = await officialJob(page, posting, company.name, env, page.url);
      job = { ...job, careerUrl: company.website, foundBy: "company-finder",
        research: { checkedAt: Date.now(), outcome: verdict.outcome, evidenceUrl: page.url,
          evidenceText: verdict.evidenceText, note: verdict.unclear || null } };
      if (env.FIRSTROLE_AUTO_APPROVE_OFFICIAL === "1" && job.eligibleForApproval) {
        job = { ...job, staffReviewed: true, reviewedBy: "auto-official-policy" };
        job = { ...job, ...assess(job) };
      }
      const existing = await db.prepare("SELECT status FROM jobs WHERE id=?").bind(job.id).first();
      jobs++;
      // A job already live keeps its record; the daily recheck looks after it.
      if (existing?.status === "verified") {
        mark(page.url, posting, "Already live for students", "good");
        continue;
      }
      mark(page.url, posting, ...outcome(job));
      await db.prepare(`INSERT INTO jobs (id,status,checked_at,payload) VALUES (?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET status=excluded.status,checked_at=excluded.checked_at,payload=excluded.payload`)
        .bind(job.id, job.status, job.checkedAt, JSON.stringify(job)).run();
      await recordSource(db, job.id, job.officialUrl, "official");
      if (job.status === "verified") counts.published++;
      else counts.held++;
    }
    counts.jobs += jobs;
    if (result.status === "error") counts.errors++;
    for (const entry of log)
      if (!entry.result) Object.assign(entry, { result: "Not one of our four tracks", tone: "muted" });
    const earlier = JSON.parse(company.payload || "{}").log || [];
    await db.prepare("UPDATE companies SET status=?,careers_url=COALESCE(?,careers_url),checked_at=?,next_check_at=?,payload=? WHERE id=?")
      .bind(result.status, result.careersUrl || null, Date.now(), now + (result.nextCheckIn ?? RECHECK[result.status]),
        JSON.stringify({ ...result.keep, jobs, note: result.note || null, log: [...log, ...earlier].slice(0, LOG_SIZE) }),
        company.id).run();
  }
  return counts;
}

export async function companyStats(db) {
  return (await db.prepare("SELECT status, COUNT(*) AS n FROM companies GROUP BY status").bind().all()).results
    .reduce((all, row) => ({ ...all, [row.status]: row.n }), {});
}
