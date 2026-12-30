// The company finder. Small companies often post fresher jobs only on their own
// careers page, and they hire a few people every month, so the worker keeps a
// list of companies and reads each careers page every day. A page that has not
// changed since the last full read costs one plain read and no AI.
// The list grows from the Google Sheet contacts, from a few daily web searches
// for IT companies in Indian cities, from company websites the research searches
// come across, and from company names in job alerts.
import { assess, keepFullTime, digest, plain, roleFor, validHTTPS, postedTooLongAgo, newJobDays, indiaPlace, outsideTracks, recruiterCompany,
  MAX_POSTED_DAYS, carryOver, judged, PRIORITY_TRACKS, heldOnlyForFullTime } from "./policy.mjs";
import { jobObjects, postedOnlyAbroad, embeddedJobText } from "./lead-intake.mjs";
import { detectATS } from "./sheet-intake.mjs";
import { isCourseSite, discoverCompany } from "./providers.mjs";
import { recordSource } from "./collection.mjs";
import { spendSearch, indiaDayStart, searchLimit, searchUsage } from "./search-budget.mjs";
import { readPublicPage, renderPage, browserConfigured, BlockedError } from "./page-reader.mjs";
import { judgePosting, officialJob, aiPosting, companyTokens, titlesMatch, isEmployerPage } from "./lead-research.mjs";
import { aiConfigured, aiAvailable, extractJobs, QuotaError } from "./ai-reader.mjs";
import { sitemapPostings } from "./sitemap-jobs.mjs";
import { tenantOf, kekaBoard, kekaOrganisation, zohoOrganisation, RateLimited } from "./hiring-systems.mjs";
import { oracleSiteOf, oracleBoard } from "./oracle-hcm.mjs";
import { searchRefused, markSearchDown, searchDown, searchWorking } from "./search-status.mjs";
import sitemapEmployers from "../config/sitemap-employers.json" with { type: "json" };
import dataEmployers from "../config/data-employers.json" with { type: "json" };

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// "waiting" means the page needs the AI and today's AI reads are used up.
const RECHECK = { ok: DAY, "no-jobs": DAY, waiting: HOUR, "no-careers": 14 * DAY, blocked: 30 * DAY, error: 3 * DAY };
// A hiring system's list costs one plain request, so those companies are read more
// often: every 6 hours while they have a vacancy freshers can apply to, every 12
// hours while they list jobs in our tracks, and less often once they stay empty.
const SYSTEM_RECHECK = { fresh: 6 * HOUR, ok: 12 * HOUR, "no-jobs": DAY, quiet: 3 * DAY };
// Checks in a row without a job in our tracks before a company counts as quiet.
const QUIET_AFTER = 7;
// Raising this makes every careers page count as changed once, so a better reader
// looks at all of them again.
// 3: .NET, web and testing tracks; Zoho Recruit page data.
const READER_VERSION = 3;
// Job pages read per check; a careers page with more is read on over the next hours.
const MAX_DETAIL_PAGES = 20;
const MAX_DETAIL_LINKS = 200;
// A job page with a known result is not read again for this long.
const REREAD_AFTER = 30 * DAY;
// Job pages remembered per company for the Agent activity page.
const LOG_SIZE = 250;
const CITIES = ["Pune", "Hyderabad", "Bengaluru", "Mumbai", "Nashik", "Aurangabad", "Nagpur", "Chennai", "Noida",
  "Gurugram", "Ahmedabad", "Indore", "Kolhapur", "Coimbatore", "Kochi", "Kolkata", "Jaipur", "Chandigarh"];
const QUERIES = [
  // The owner's priority tracks first.
  (city) => `careers "freshers" "data analyst" ${city}`,
  (city) => `"data science" OR "data analytics" company careers freshers ${city}`,
  (city) => `"current openings" freshers software company ${city}`,
  (city) => `careers "freshers" "python developer" ${city}`,
  (city) => `careers "freshers" "java developer" ${city}`,
  (city) => `"we are hiring" freshers developer IT company ${city}`,
  (city) => `"careers at" software company ${city}`,
  // Companies whose careers are on a hiring system 1St-Role reads as data or page data.
  (city) => `site:keka.com careers software developer ${city}`,
  (city) => `site:zohorecruit.in OR site:zohorecruit.com careers software ${city}`,
  (city) => `site:keka.com careers fresher OR trainee ${city}`,
];
// Each search is also asked for its second page of results.
const RESULT_PAGES = 2;
// Sites that list other companies or jobs, never an employer's own website.
const notEmployer =
  /(?:^|\.)(?:linkedin\.com|naukri\.com|indeed\.com|glassdoor\.[a-z.]+|foundit\.in|internshala\.com|shine\.com|timesjobs\.com|monster\.com|apna\.co|cutshort\.io|instahyre\.com|wellfound\.com|ambitionbox\.com|justdial\.com|sulekha\.com|indiamart\.com|clutch\.co|goodfirms\.co|zaubacorp\.com|tofler\.in|crunchbase\.com|tracxn\.com|wikipedia\.org|youtube\.com|facebook\.com|instagram\.com|quora\.com|reddit\.com|medium\.com|freshersworld\.com|jobaaj\.com|hirist\.tech|iimjobs\.com|github\.com|google\.com|economictimes\.indiatimes\.com|business-standard\.com|yourstory\.com|inc42\.com|simplyhired\.[a-z.]+|hiredoor\.in|gullyhire\.in|weekday\.works|workindia\.in|placementindia\.com|quikr\.com|interviewbit\.com|faceprep\.in|builtin[a-z]*\.(?:com|in)|myinternships\.in|hirearrive\.in|productbased\.in|askbengaluru\.com|businessmatters\.in|mapmyhyd\.com|tcsion\.com|lpu\.in|jooble\.org|careerjet\.[a-z.]+|adzuna\.[a-z.]+|freshersnow\.com|fresherslive\.com|offcampusjobs4u\.com|jobsarkari\.com|sarkariresult\.com|news\.ycombinator\.com|ycombinator\.com|jobfound\.org|thejobcompany\.co\.in|elitmus\.com|jobcode\.in|techjobalert\.in|freejobshunt\.in|takeofftalent\.com|job4freshers\.co\.in|fresherflow\.in|talentd\.in|careersat\.tech|carrerlift\.in|lastminuteai\.in|rezifi\.[a-z.]+|kitjob\.in|findmyjobss\.[a-z.]+|hirejobs\.in|apify\.com|vestaff\.com|scoutit\.[a-z.]+|quikhire\.[a-z.]+|careerxperts\.com|mhtechin\.com|[a-z-]+\.(?:ac|edu|gov|nic)\.in)$/i;
// Domains named after jobs rather than after a company (freshersvoice.com,
// jobfound.org, hirejobs.in, techjobalert.in) are job boards and blogs, whatever
// they call themselves. The check reads only the registered name, so
// jobs.citi.com and careers.zinfi.com stay employers.
const jobBoardName =
  /fresher|naukri|vacanc|walk-?ins?(?![a-z])|off-?campus|sarkari|rozgar|jobs|job(?:alert|found|code|hunt|portal|search|seek|vacan|opening|4|for|z\b)|(?:^|-)job(?:-|$)|[a-z]job$|recruitment|placement|hiring|careers?(?:xpert|lift|guide|power|360|wala)/i;
// Hiring systems companies use for their careers pages. A link to one from the
// company's own site is the company's careers page.
const hiringSystemHost =
  /(?:^|\.)(?:keka\.com|zohorecruit\.(?:com|in|eu)|darwinbox\.in|freshteam\.com|recruitee\.com|breezy\.hr|bamboohr\.com|turbohire\.co|teamtailor\.com|personio\.(?:de|com)|workable\.com|lever\.co|greenhouse\.io|ashbyhq\.com|smartrecruiters\.com|oraclecloud\.com|myworkdayjobs\.com|successfactors\.(?:com|eu)|icims\.com|jobvite\.com|taleo\.net|eightfold\.ai|phenompeople\.com)$/i;
// Big employers' hiring systems list hundreds of jobs and change every day. Reading
// the whole list with the AI would use the day's budget on senior roles; the
// research agent looks those jobs up one by one instead.
const largeListHost = /(?:^|\.)(?:myworkdayjobs\.com|successfactors\.(?:com|eu)|icims\.com|taleo\.net|eightfold\.ai|phenompeople\.com|jobvite\.com)$/i;
// Result titles of lists, guides and job boards rather than one company's page.
const listingTitle =
  /\b(?:top|best|list of|\d+\+?\s+(?:it|software|startups?|companies|jobs|openings)|companies|jobs in|openings in|hiring in|vacancies|salary|internships?|courses?|institute|university|college|builders?|real estate)\b|\d{1,3},\d{3}/i;
const jobPath = /\/(?:jobs?|careers?|openings?|positions?|vacanc(?:y|ies)|opportunit(?:y|ies))\/[^/?#]{3,}/i;
const careersPath = /\/(?:careers?|jobs?|join-?us|work-?with-?us|hiring|current-?openings|openings?|vacanc(?:y|ies)|opportunit(?:y|ies))(?:[/.?#-]|$)/i;
const careersWords = /\b(?:careers?|jobs|join\s+(?:us|our\s+team)|work\s+with\s+us|we(?:'|’)?re\s+hiring|we\s+are\s+hiring|current\s+openings|job\s+openings|openings|vacancies|opportunities)\b/i;
// Words a careers page with IT vacancies is sure to contain.
const itWords = /\b(?:developer|engineer|programmer|analyst|python|java|software|data|trainee|fresher)\b/i;
const vacancyWords = /\b(?:opening|openings|vacanc(?:y|ies)|positions?|hiring|apply|experience|qualification|requirements?|job\s+description)\b/i;
// Names taken from search results that describe a page, not a company.
const genericName =
  /^(?:current\s+openings|(?:job\s+)?openings|careers?|jobs?|join\s+(?:us|our\s+team)|work\s+with\s+us|we(?:'|’| a)re\s+hiring|home|about(?:\s+us)?|apply\s+now|vacancies|opportunities)$/i;
const indiaCity =
  /\b(?:bengaluru|bangalore|navi mumbai|mumbai|pune|hyderabad|chennai|gurgaon|gurugram|noida|new delhi|delhi|kolkata|ahmedabad|jaipur|kochi|cochin|indore|chandigarh|mohali|coimbatore|nagpur|nashik|aurangabad|chhatrapati sambhajinagar|thane|mysuru|mysore|bhubaneswar|lucknow|vadodara|surat|trivandrum|thiruvananthapuram|visakhapatnam|vizag|bhopal|goa|parbhani|nanded|latur|solapur|kolhapur)\b/gi;
const foreignPlace =
  /\b(?:usa|u\.s\.a?\.|united states|united kingdom|uk|london|canada|toronto|australia|sydney|melbourne|dubai|uae|abu dhabi|singapore|germany|berlin|munich|france|paris|netherlands|amsterdam|ireland|dublin|new york|california|texas|new jersey|japan|tokyo|china|philippines|manila|malaysia|kuala lumpur|vietnam|poland|romania|mexico|brazil|saudi|qatar|doha|kenya|nigeria|south africa)\b/i;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const titleCase = (text) => text.toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase());

// True for job boards, blogs, directories and course sellers: never an employer's own site.
export function notAnEmployerSite(url) {
  let host;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return true; }
  if (hiringSystemHost.test(host)) return false;
  return notEmployer.test(host) || isCourseSite(url) || jobBoardName.test(siteOf(host).split(".")[0]);
}

export function looksLikeEmployer(name, website) {
  return !notAnEmployerSite(website) && !listingTitle.test(name) && !recruiterCompany.test(name || "");
}

// A job site can carry any name (mailermen.com lists 200 jobs from 80 companies),
// so its own pages are asked. Each of these is a sign:
//   - it invites employers to post jobs or sign in;
//   - it has a directory of companies (/companies/<name>, three or more);
//   - it has pages of jobs by city or role (/jobs-in-pune, /react-developer-jobs, three or more);
//   - its title or opening words say it gathers jobs from many companies.
// One sign proves nothing (a payroll product has an employer login, a large
// employer has jobs-by-city pages). Two different signs make a job site.
const postJobLink = /\/(?:employers?|recruiters?)\/(?:log-?in|sign-?up|sign-?in|register)\b|\/post-?(?:a-)?jobs?\b|\/for-employers\b/i;
const postJobWords = /\bpost (?:a |your )?(?:job|vacancy)\b|\b(?:employer|recruiter)s? (?:log ?in|sign ?up|sign ?in|registration|zone)\b|\bfor (?:employers|recruiters)\b/i;
const jobSiteWords =
  /\bjob (?:board|portal|aggregator|search engine)\b|\bwe (?:crawl|aggregate)\b[^.]{0,100}\b(?:career pages?|jobs|vacancies)\b|\bjobs? (?:from|at|across) (?:\d[\d,]*\+?|top|leading|hundreds of|thousands of) (?:companies|employers|startups)\b|\b\d[\d,]*\+?\s+(?:open\s+)?jobs\b[^.]{0,60}\b\d[\d,]*\+?\s+companies\b/i;
export function jobSiteSigns(html, url) {
  const source = String(html || "");
  let origin;
  try { origin = new URL(url).origin; } catch { return []; }
  if (hiringSystemHost.test(new URL(url).hostname)) return [];
  const paths = new Set(), labels = [];
  for (const match of source.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let link;
    try { link = new URL(match[1].replace(/&amp;/g, "&"), url); } catch { continue; }
    if (link.origin !== origin) continue;
    paths.add(link.pathname.toLowerCase());
    labels.push(plain(match[2]).slice(0, 60));
  }
  const list = [...paths];
  const count = (shape) => list.filter((path) => shape.test(path)).length;
  const signs = [];
  if (list.some((path) => postJobLink.test(path)) || labels.some((label) => postJobWords.test(label)))
    signs.push("it invites employers to post jobs");
  if (count(/^\/(?:companies|employers)\/(?!log-?in|sign-?up|sign-?in|register)[a-z0-9][a-z0-9-]{1,80}\/?$/) >= 3)
    signs.push("it has a directory of companies");
  if (count(/^\/(?:[a-z0-9-]+\/)?(?:jobs-in-[a-z-]+|[a-z0-9-]+-jobs(?:-in-[a-z-]+)?)\/?$/) >= 3)
    signs.push("it has pages of jobs by city or role");
  const head = plain((source.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "") + " " +
    Array.from(source.matchAll(/<meta\b[^>]*>/gi), ([tag]) =>
      /(?:name|property)\s*=\s*["'](?:description|og:description|og:title)["']/i.test(tag) ? tag.match(/content\s*=\s*["']([^"']*)["']/i)?.[1] || "" : "").join(" "));
  if (jobSiteWords.test(head) || jobSiteWords.test(plain(source).slice(0, 4000))) signs.push("it describes itself as a job site");
  return signs;
}
export const isJobSite = (html, url) => jobSiteSigns(html, url).length >= 2;

// Whether a watched company is known to be an employer. A company on the owner's
// list, one the research agent or staff added, and one holding its own account on
// a hiring system are. One a program found (from a name in a job alert, a web
// search or a blog link) is not, until the agent or a member of staff confirms it
// once: until then its jobs are read and judged, and held.
const VOUCHED_SOURCES = new Set(["sheet", "agent", "sitemap", "staff"]);
export function employerConfirmed(company, saved = null) {
  const payload = saved || JSON.parse(company.payload || "{}");
  if (payload.confirmed || VOUCHED_SOURCES.has(company.source)) return true;
  return Boolean(tenantOf(company.careers_url || "") || tenantOf(company.website) ||
    boardOf(company.careers_url || "") || boardOf(company.website));
}

// Newly found companies waiting for their first read; above this, only names from
// the priority tracks are looked up.
const MAX_UNREAD_COMPANIES = 150;

// AI page reads are one daily allowance shared by every company. Companies known
// to be employers come first: a third of the allowance is kept for them until the
// last three hours of the India day, so a rush of newly found companies cannot
// use it up and leave a known employer's new vacancy unread until tomorrow.
const AI_SHARE_KEPT = 0.35;
export function aiCapForNewCompanies(env, now = Date.now()) {
  const limit = searchLimit(env, "ai");
  return now - indiaDayStart(now) >= 21 * HOUR ? limit : limit - Math.ceil(limit * AI_SHARE_KEPT);
}

// Companies due for a read that are not on Keka, known employers first. Newly
// found companies that were never read wait in line (queued) once their share of
// the day's AI reads is used: fetching them would only end at "limit reached".
async function dueOrdinary(db, { now, limit, newShareSpent }) {
  const rows = (await db.prepare(`SELECT id, source, website, careers_url, status, json_extract(payload,'$.confirmed') AS confirmed,
    json_extract(payload,'$.dataEmployer') AS dataEmployer
    FROM companies WHERE next_check_at<=? AND (careers_url IS NULL OR careers_url NOT LIKE ?) ORDER BY next_check_at ASC`)
    .bind(now, kekaAddress).all()).results;
  const known = [], found = [];
  for (const row of rows) (employerConfirmed(row, { confirmed: row.confirmed }) ? known : found).push(row);
  const unread = (row) => ["new", "waiting"].includes(row.status);
  // Within each group, companies seen hiring in the priority tracks go first.
  const priorityFirst = (list) => [...list.filter((row) => row.dataEmployer), ...list.filter((row) => !row.dataEmployer)];
  const taken = [...priorityFirst(known), ...priorityFirst(newShareSpent ? found.filter((row) => !unread(row)) : found)].slice(0, limit);
  const companies = [];
  for (const { id } of taken) companies.push(await db.prepare("SELECT * FROM companies WHERE id=?").bind(id).first());
  return { companies: companies.filter(Boolean), queued: newShareSpent ? found.filter(unread).length : 0 };
}

// The watched list in numbers, for the daily email. queued: newly found companies
// not read yet; they are not counted as overdue, because the AI allowance sets their pace.
export async function directoryNumbers(db, now = Date.now()) {
  const rows = (await db.prepare(`SELECT source, website, careers_url, status, next_check_at, json_extract(payload,'$.confirmed') AS confirmed
    FROM companies WHERE status NOT IN ('not-employer','duplicate')`).all()).results;
  const queued = (row) => ["new", "waiting"].includes(row.status) && !employerConfirmed(row, { confirmed: row.confirmed });
  return {
    total: rows.length,
    keka: rows.filter((row) => /^https:\/\/[^/]+\.keka\.com\//.test(row.careers_url || "")).length,
    zoho: rows.filter((row) => /^https:\/\/[^/]+\.zohorecruit\./.test(row.careers_url || "")).length,
    due: rows.filter((row) => row.next_check_at <= now && !queued(row)).length,
    queued: rows.filter(queued).length,
  };
}

// The agent or staff vouch for a company: it is read afresh in the next run, so
// the jobs held for it are judged again and shown.
export async function confirmEmployer(db, id, by, now = Date.now()) {
  const row = await db.prepare("SELECT id,status,payload FROM companies WHERE id=?").bind(id).first();
  if (!row || ["not-employer", "duplicate"].includes(row.status)) return false;
  const { pageHash, ...rest } = JSON.parse(row.payload || "{}");
  if (rest.confirmed) return false;
  await db.prepare("UPDATE companies SET next_check_at=0, payload=? WHERE id=?")
    .bind(JSON.stringify({ ...rest, confirmed: { by, at: now } }), id).run();
  return true;
}

// The watched company a page belongs to: its own site, or its account on a hiring system.
export async function companyOfPage(db, url) {
  if (!validHTTPS(url)) return null;
  const page = new URL(url);
  const tenant = tenantOf(url), board = boardOf(url);
  const rows = (await db.prepare("SELECT id,name,website,careers_url,source,status,payload FROM companies WHERE status NOT IN ('duplicate')").all()).results;
  const base = (value) => String(value || "").replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
  return rows.find((row) => {
    if (tenant) return [row.careers_url, row.website].some((own) => { const t = tenantOf(own || ""); return t && t.system === tenant.system && t.tenant === tenant.tenant; });
    if (board) return [row.careers_url, row.website].some((own) => base(own) === base(board));
    if (!validHTTPS(row.website) || hiringSystemHost.test(new URL(row.website).hostname)) return false;
    return siteOf(new URL(row.website).hostname) === siteOf(page.hostname);
  }) || null;
}

// Marks a job read outside the company check (a blog's employer link) with its
// company and with whether that company is confirmed. A page with no watched
// company behind it is held too: nothing vouches for it.
export async function withEmployerCheck(db, job, pageUrl) {
  const company = await companyOfPage(db, pageUrl);
  const { employerUnconfirmed, ...rest } = job;
  if (company && employerConfirmed(company)) return { ...rest, companyId: company.id };
  return { ...rest, ...(company ? { companyId: company.id } : {}), employerUnconfirmed: true };
}

// Companies whose jobs pass every rule and wait only for someone to confirm the
// site is the employer's own, with those jobs. The research agent's brief and the
// daily email both use this list.
export async function companiesToConfirm(db, now = Date.now()) {
  const rows = (await db.prepare(`SELECT id,checked_at,payload FROM jobs WHERE status='review'
    AND json_extract(payload,'$.employerUnconfirmed')=1 ORDER BY checked_at DESC LIMIT 2000`).all()).results;
  const byCompany = new Map();
  for (const row of rows) {
    const { employerUnconfirmed, ...job } = JSON.parse(row.payload);
    if (!job.companyId) continue;
    // Evidence age is ignored: confirming re-reads the page.
    const current = { ...job, checkedAt: now, staffReviewed: false };
    // A job that would still need its full-time confirmation counts too: the
    // research agent sees those only once the company is confirmed.
    if (!assess(current, now).eligibleForApproval && !assess({ ...current, independentCheck: true }, now).eligibleForApproval &&
        !heldOnlyForFullTime({ ...current, independentCheck: true, status: "review" }, now)) continue;
    if (!byCompany.has(job.companyId)) byCompany.set(job.companyId, []);
    byCompany.get(job.companyId).push({ job_id: row.id, title: job.title, url: job.officialUrl, heldSince: job.firstFoundAt || row.checked_at });
  }
  const list = [];
  for (const [id, jobs] of byCompany) {
    const company = await db.prepare("SELECT id,name,website,careers_url,source,status,payload FROM companies WHERE id=?").bind(id).first();
    if (!company || ["not-employer", "duplicate"].includes(company.status) || employerConfirmed(company)) continue;
    list.push({ company_id: id, company: company.name, website: company.website, careers_url: company.careers_url || null,
      found_from: company.source, waitingSince: Math.min(...jobs.map((job) => job.heldSince)),
      jobs: jobs.slice(0, 5).map(({ job_id, title, url }) => ({ job_id, title, url })) });
  }
  return list.sort((a, b) => a.waitingSince - b.waitingSince);
}

// Pages of sites found not to be employers (by their own words, by the agent or
// by staff), whatever the site is called. Addresses shared by many companies
// (jobs.lever.co and the like) are never matched whole.
export async function droppedSitePages(db) {
  const rows = (await db.prepare("SELECT website, careers_url FROM companies WHERE status='not-employer'").all()).results;
  const hosts = new Set();
  for (const url of rows.flatMap((row) => [row.website, row.careers_url]).filter(validHTTPS)) {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    if (!pathBoardHost.test(host)) hosts.add(host);
  }
  return (url) => validHTTPS(url) && hosts.has(new URL(url).hostname.toLowerCase().replace(/^www\./, ""));
}

// A site that turned out not to be an employer leaves the list for good.
export async function dropCompany(db, id, note, now = Date.now()) {
  const done = await db.prepare(`UPDATE companies SET status='not-employer', next_check_at=?,
    payload=json_set(payload,'$.note',?) WHERE id=? AND status<>'not-employer'`)
    .bind(now + 3650 * DAY, String(note).slice(0, 300), id).run();
  return Boolean(done.meta.changes);
}

// Hiring systems that keep every company under one address, by path:
// jobs.lever.co/brillio, boards.greenhouse.io/acme.
const pathBoardHost =
  /^(?:boards\.greenhouse\.io|job-boards\.greenhouse\.io|jobs\.lever\.co|jobs\.ashbyhq\.com|apply\.workable\.com|jobs\.smartrecruiters\.com|careers\.smartrecruiters\.com)$/i;
// The company's board there ("https://jobs.lever.co/brillio"), or null.
export function boardOf(url) {
  try {
    const { hostname, pathname } = new URL(url);
    const board = pathname.split("/").filter(Boolean)[0];
    return pathBoardHost.test(hostname) && board && /^[a-zA-Z0-9_-]{1,80}$/.test(board) ? `https://${hostname.toLowerCase()}/${board}` : null;
  } catch {
    return null;
  }
}

export async function companyId(website) {
  return digest((boardOf(website) || new URL(website).origin).toLowerCase());
}

// One company, one row: a company on a hiring system is kept under its account
// there (https://softmason.keka.com/), whichever of its pages was found first.
export async function addCompany(db, { name, website, careersUrl = null, source }) {
  if (!validHTTPS(website) || notAnEmployerSite(website) || recruiterCompany.test(name || "")) return false;
  const tenant = tenantOf(careersUrl || "") || tenantOf(website);
  if (tenant) {
    website = tenant.origin + "/";
    careersUrl = tenant.careersUrl;
    const known = await db.prepare("SELECT id FROM companies WHERE careers_url=? OR website=? LIMIT 1").bind(careersUrl, website).first();
    if (known) return false;
  }
  // A company known only by its board on a shared hiring system keeps the board as its address.
  const board = boardOf(website);
  if (board) {
    const known = await db.prepare("SELECT id FROM companies WHERE careers_url=? OR careers_url=? LIMIT 1").bind(board, board + "/").first();
    if (known) return false;
    careersUrl = board;
  }
  const origin = board || new URL(website).origin + "/";
  const result = await db.prepare(`INSERT INTO companies (id,name,website,careers_url,source,status,checked_at,next_check_at,payload)
    VALUES (?,?,?,?,?,'new',0,0,'{}') ON CONFLICT(id) DO NOTHING`)
    .bind(await companyId(origin), String(name).slice(0, 120), origin, careersUrl, source).run();
  return Boolean(result.meta.changes);
}

// The registrable part of a host name: "careers.example.co.in" → "example.co.in".
function siteOf(hostname) {
  const labels = hostname.toLowerCase().replace(/^www\./, "").split(".");
  const take = labels.length > 2 && ["co", "com", "org", "net", "ac", "gov"].includes(labels.at(-2)) ? 3 : 2;
  return labels.slice(-take).join(".");
}

// The research agent read a page: mark the watched company it belongs to (its careers
// page, or any page on its own website), so the agent's brief stops listing it for a day.
// A page refusing automated reading (robots.txt) marks its company blocked instead,
// so it leaves the agent's list for good.
export async function markAgentRead(db, urls, now = Date.now(), { blocked = false } = {}) {
  const pages = urls.filter(validHTTPS).map((url) => new URL(url));
  if (!pages.length) return 0;
  const rows = (await db.prepare("SELECT id, website, careers_url FROM companies WHERE status='ok'").all()).results;
  const base = (url) => url.replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
  let marked = 0;
  for (const row of rows) {
    const own = validHTTPS(row.website) && !hiringSystemHost.test(new URL(row.website).hostname) ? siteOf(new URL(row.website).hostname) : null;
    const careers = validHTTPS(row.careers_url) ? base(row.careers_url) : null;
    if (!pages.some((page) => (own && siteOf(page.hostname) === own) || (careers && base(page.href).startsWith(careers)))) continue;
    await db.prepare(blocked
      ? "UPDATE companies SET status='blocked', payload=json_set(payload,'$.agentReadAt',?) WHERE id=?"
      : "UPDATE companies SET payload=json_set(payload,'$.agentReadAt',?) WHERE id=?").bind(now, row.id).run();
    marked++;
  }
  return marked;
}

// The careers link on a company's home page: an address or a link text that says
// careers, a careers subdomain, or the company's account on a hiring system.
export function careersLink(html, baseUrl) {
  const base = new URL(baseUrl);
  const candidates = [];
  for (const match of String(html).matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let url;
    try {
      url = new URL(match[1].replace(/&amp;/g, "&"), base);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || url.href === base.href) continue;
    const system = hiringSystemHost.test(url.hostname);
    if (!system && siteOf(url.hostname) !== siteOf(base.hostname)) continue;
    const label = plain(match[2]);
    let score = 0;
    if (careersPath.test(url.pathname)) score += 2;
    if (label.length <= 40 && careersWords.test(label)) score += 2;
    if (/^(?:careers?|jobs)\./i.test(url.hostname)) score += 2;
    if (system) score += 3;
    if (score >= 2) candidates.push({ url: url.href, score });
  }
  return candidates.sort((a, b) => b.score - a.score)[0]?.url || null;
}

function metaContent(html, name) {
  const tag = String(html).match(new RegExp(`<meta[^>]+(?:property|name)\\s*=\\s*["']${name}["'][^>]*>`, "i"))?.[0];
  return tag ? plain(tag.match(/content\s*=\s*["']([^"']*)["']/i)?.[1] || "") : "";
}

// The company's name as its own website gives it.
export function siteName(html, url) {
  const labels = new URL(url).hostname.replace(/^www\./, "").split(".");
  const label = labels.length > 2 && ["co", "com", "org", "net"].includes(labels.at(-2)) ? labels.at(-3) : labels.at(-2) || labels[0];
  const named = metaContent(html, "og:site_name") || metaContent(html, "application-name");
  if (named && named.length <= 60 && !genericName.test(named) && !poorName(named)) return named;
  const title = plain(String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "");
  const compact = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
  const part = title.split(/\s+[|–—-]\s+|\s*\|\s*/).map((piece) => piece.trim())
    .find((piece) => piece && piece.length <= 60 && compact(piece).includes(compact(label)) && !poorName(piece));
  return part || label.charAt(0).toUpperCase() + label.slice(1);
}

// True when the stored name came from a page title rather than the company.
export function poorName(name = "") {
  const text = String(name).trim();
  return !text || genericName.test(text) || listingTitle.test(text) ||
    // Pieces of a page title: "at SUPERCODE®", "in IT Services", "End-to-End IT Services | DEV IT".
    /^(?:at|in)\s/i.test(text) || /\|/.test(text) || /\bsoftware development\b/i.test(text) ||
    /\b(?:details|openings?|engineer|developer|analyst|hiring|vacanc(?:y|ies))\b/i.test(text) || /^www\.|\.[a-z]{2,3}$/i.test(text) ||
    // A bare word like "Company", or a description: "Web Development Company in Coimbatore".
    /^(?:company|home|welcome|careers?|about)$/i.test(text) || /\b(?:company|services?|agency|solutions?)\s+in\s+[a-z]/i.test(text) ||
    text.split(/\s+/).length > 6;
}

// Links on a company's page that send applicants to LinkedIn: its LinkedIn jobs
// page or a LinkedIn job, or a LinkedIn link named like applying or openings.
// A LinkedIn icon in the footer ("Follow us") is not one.
export function linkedinApplyLinks(html, baseUrl) {
  const found = new Set();
  for (const match of String(html).matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let url;
    try {
      url = new URL(match[1].replace(/&amp;/g, "&"), baseUrl);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || !/(?:^|\.)linkedin\.com$/i.test(url.hostname)) continue;
    const jobsAddress = /^\/(?:company\/[^/]+\/jobs|jobs)(?:\/|$)/i.test(url.pathname);
    const applyLabel = /\b(?:apply|openings?|vacanc(?:y|ies)|positions?|jobs|careers?|hiring|roles)\b/i.test(plain(match[2]));
    if (jobsAddress || applyLabel) found.add(url.href);
  }
  return [...found];
}

// The Indian cities a careers page names, when it names no other country.
export function placesOnPage(text = "") {
  if (foreignPlace.test(text)) return "";
  const cities = [...new Set([...String(text).matchAll(indiaCity)].map((match) => titleCase(match[0])))];
  return cities.length && cities.length <= 3 ? cities.join(" / ") : "";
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
  if (searchDown(now)) return { added, searches, searchDown: searchDown(now).reason };
  // Rotate through city, query and result-page triples so each runs about once in
  // three weeks.
  const day = Math.floor(now / DAY);
  const total = CITIES.length * QUERIES.length * RESULT_PAGES;
  for (let i = 0; i < total; i++) {
    const n = (day * 7 + i) % total;
    const query = QUERIES[n % QUERIES.length](CITIES[Math.floor(n / QUERIES.length) % CITIES.length]);
    const offset = Math.floor(n / (QUERIES.length * CITIES.length));
    const ticket = await spendSearch(db, env, "companies", query + (offset ? ` (results page ${offset + 1})` : ""),
      { now, repeatWithinMs: 18 * DAY });
    if (ticket.reason === "budget") break;
    if (!ticket.ok) continue;
    searches++;
    const url = new URL("https://api.search.brave.com/res/v1/web/search");
    url.search = new URLSearchParams({ q: query, count: "20", country: "IN", ...(offset ? { offset: String(offset) } : {}) });
    let results = [];
    try {
      const response = await fetch(url, {
        headers: { "X-Subscription-Token": env.BRAVE_SEARCH_API_KEY, Accept: "application/json" },
        signal: AbortSignal.timeout(15000),
      });
      if (searchRefused(response.status)) return { added, searches, searchDown: markSearchDown(response.status, now).message };
      if (response.ok) {
        searchWorking();
        results = (await response.json()).web?.results || [];
      }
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

// Company websites the research agent's searches came across (free).
export async function rememberCompanies(db, sites = []) {
  let added = 0;
  for (const { company, url } of sites) {
    if (!validHTTPS(url) || !company || hiringSystemHost.test(new URL(url).hostname)) continue;
    const { origin, pathname } = new URL(url);
    const careers = /^\/(?:careers?|jobs?)\/?$/i.test(pathname) ? url : null;
    if (await addCompany(db, { name: company, website: origin + "/", careersUrl: careers, source: "research" })) added++;
  }
  return added;
}

// Words that say nothing about which company it is.
const nameNoise = new Set(["pvt", "private", "ltd", "limited", "llp", "inc", "incorporated", "corp", "corporation", "co",
  "the", "and", "of", "in", "india"]);
const commonWords = new Set([...nameNoise, "company", "technologies", "technology", "tech", "solutions", "services",
  "software", "systems", "labs", "global", "consulting", "consultancy", "infotech", "infosystems", "it", "digital", "group"]);
// Recruitment agencies post for other companies; their own sites list no jobs of ours.
const agencyName = /\b(?:consultan(?:cy|ts)|staffing|placements?|recruit\w*|manpower|hr\s+services|talent\s+(?:solutions|acquisition)|outsourcing)\b/i;
const fresherTitle = /\b(?:fresher|freshers|graduate|grad|trainee|entry[\s-]?level|junior|jr\.?|apprentice|campus|associate|0\s*(?:-|to)\s*1\s*(?:years?|yrs?))\b/i;
const parked =
  /\b(?:domain(?: name)? (?:is )?for sale|buy this domain|this domain (?:may be|is) for sale|parked (?:free|domain)|hugedomains|sedo|afternic|coming soon|under construction)\b/i;
const businessWords = /\b(?:software|technolog\w*|it services|digital|develop\w*|engineering|solutions|data|cloud|analytics|platform|products?|consult\w*|services|careers)\b/i;

const nameWords = (name = "") => String(name).toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9 ]+/g, " ")
  .split(/\s+/).filter(Boolean);

// Likely website addresses for a company name, most likely first.
export function guessAddresses(name) {
  const all = nameWords(name);
  const core = all.filter((word) => !commonWords.has(word));
  const named = all.filter((word) => !nameNoise.has(word));
  const stems = [...new Set([core.join(""), named.join(""), core[0]])]
    .filter((stem) => stem && stem.length >= 4 && stem.length <= 30);
  return stems.flatMap((stem) => [".com", ".in", ".co.in", ".io"].map((tld) => `https://${stem}${tld}/`)).slice(0, 8);
}

// True when a home page is the named company's: its title or site name contains
// every word of the company's name, and it reads like a working business site.
export function homePageMatches(html, name) {
  const words = nameWords(name).filter((word) => !nameNoise.has(word));
  if (!words.length) return false;
  const identity = [metaContent(html, "og:site_name"), plain(String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || ""),
    plain(String(html).match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || "")].join(" ").toLowerCase().replace(/[^a-z0-9]/g, "");
  const text = plain(html);
  return words.every((word) => identity.includes(word)) && text.length > 300 && !parked.test(text) && businessWords.test(text);
}

// Two spellings of one company: one name starts with the other, and what is left
// over is a general word ("Softmason" and "Softmason Technologies Inc") or, after
// a name of some length, a single word ("Intangles" and "Intangles Lab"). Two
// names that only share their first word ("Unified Mentor", "Unified Infotech";
// "Tata Consultancy Services", "Tata Motors") are different companies.
export function sameCompanyName(a, b) {
  const named = (name) => nameWords(name).filter((word) => !nameNoise.has(word));
  const x = named(a), y = named(b);
  if (!x.length || !y.length) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (!short.every((word, index) => long[index] === word)) return false;
  const rest = long.slice(short.length);
  return rest.every((word) => commonWords.has(word) || word === "lab") ||
    (rest.length === 1 && short.join("").length >= 6);
}

// Likely account names of a company on a hiring system: "Softmason Technologies"
// → softmason, softmasontechnologies.
export function accountNames(name) {
  const all = nameWords(name);
  const core = all.filter((word) => !commonWords.has(word)).join("");
  const named = all.filter((word) => !nameNoise.has(word));
  return [...new Set([core.length >= 3 ? core : named.slice(0, 2).join(""), named.join("")])]
    .filter((stem) => /^[a-z0-9]{3,30}$/.test(stem)).slice(0, 2);
}

// The company's account on Keka or Zoho Recruit, when its name is one. The
// account must carry the same company name, so a different company that
// happens to use the address is never taken.
export async function hiringSystemAccount(name, env = {}) {
  const names = accountNames(name);
  for (const account of names) {
    const found = await kekaOrganisation(account, env);
    if (found.exists && sameCompanyName(found.name, name))
      return { name: found.name, website: `https://${account}.keka.com/`, careersUrl: `https://${account}.keka.com/careers` };
  }
  for (const tld of names.length ? ["in", "com"] : []) {
    const found = await zohoOrganisation(names[0], tld, env);
    if (found.exists && sameCompanyName(found.name, name))
      return { name: found.name, website: `https://${names[0]}.zohorecruit.${tld}/`, careersUrl: found.careersUrl };
  }
  return null;
}

// Company names from recent job alerts for IT work in India are remembered: a
// company hiring developers this week often hires freshers next month. Each name
// is looked up once, with no paid search: first its account on a hiring system
// (Keka, Zoho Recruit), then likely website addresses.
export async function findAlertCompanies(db, env, { now = Date.now(), limit = 30, budgetMs = 8 * 60_000, employers = dataEmployers } = {}) {
  const nameKey = (name) => nameWords(name).filter((word) => !nameNoise.has(word)).join(" ");
  // Looked up first: companies on the starter list of data and analytics employers
  // (config/data-employers.json), and names seen with a vacancy in the priority tracks.
  const priority = new Set(), listed = new Map();
  for (const employer of employers) {
    const key = nameKey(employer.name);
    if (!key) continue;
    priority.add(key);
    listed.set(key, validHTTPS(employer.website) ? employer.website : null);
    await db.prepare(`INSERT INTO company_names (key,name,first_seen_at,last_seen_at,status,website,tried_at)
      VALUES (?,?,?,?,'new',NULL,0) ON CONFLICT(key) DO NOTHING`).bind(key, String(employer.name).slice(0, 120), now, now).run();
  }
  const rows = (await db.prepare(`SELECT payload FROM jobs WHERE checked_at>?
    AND json_extract(payload,'$.sourceKind')='job-alert-email' ORDER BY checked_at DESC LIMIT 8000`)
    .bind(now - 7 * DAY).all()).results;
  const count = async () => (await db.prepare("SELECT COUNT(*) AS n FROM company_names").first())?.n || 0;
  const before = await count();
  for (const row of rows) {
    const lead = JSON.parse(row.payload);
    const name = String(lead.company || "").trim();
    if (!name || name.length > 80 || agencyName.test(name) || recruiterCompany.test(name) ||
        outsideTracks(lead.title || "") || !indiaPlace.test(lead.location || "")) continue;
    const key = nameKey(name);
    if (!key) continue;
    if (PRIORITY_TRACKS.includes(roleFor(lead.title || "", lead.description || ""))) priority.add(key);
    await db.prepare(`INSERT INTO company_names (key,name,first_seen_at,last_seen_at,status,website,tried_at)
      VALUES (?,?,?,?,'new',NULL,0) ON CONFLICT(key) DO UPDATE SET last_seen_at=MAX(company_names.last_seen_at,excluded.last_seen_at)`)
      .bind(key, name.slice(0, 120), now, now).run();
  }
  const learned = (await count()) - before;
  // A company found earlier and now seen with a vacancy in the priority tracks is marked, so it is read first.
  const marked = new Set((await db.prepare("SELECT website FROM companies WHERE json_extract(payload,'$.dataEmployer') IS NOT NULL").all())
    .results.map((row) => row.website));
  for (const row of (await db.prepare("SELECT key, website FROM company_names WHERE status='found' AND website IS NOT NULL").all()).results)
    if (priority.has(row.key) && !marked.has(row.website)) await markDataEmployer(db, row.website);
  // While many newly found companies still wait for their first read, more names
  // would only join the line: then only the priority tracks' names are looked up.
  const inLine = (await directoryNumbers(db, now)).queued;
  const paused = inLine >= MAX_UNREAD_COMPANIES;
  const due = (await db.prepare("SELECT * FROM company_names WHERE status='new' ORDER BY last_seen_at DESC").all()).results
    .filter((entry) => !paused || priority.has(entry.key))
    .sort((a, b) => priority.has(b.key) - priority.has(a.key)).slice(0, limit);
  if (!due.length) return { learned, tried: 0, found: 0, onSystems: 0, ...(paused ? { paused: inLine } : {}) };
  const known = (await db.prepare("SELECT website FROM companies").bind().all()).results.map((row) => row.website);
  const started = Date.now();
  let tried = 0, found = 0, onSystems = 0, deferred = 0, priorityTracks = 0;
  for (const entry of due) {
    if (Date.now() - started > budgetMs) break;
    let website = known.find((site) => isEmployerPage(site, entry.name)) || null;
    let account = null;
    if (!website) {
      try {
        account = await hiringSystemAccount(entry.name, env);
      } catch (error) {
        // The hiring system asked us to slow down: this name is tried again next run.
        if (error instanceof RateLimited) {
          deferred++;
          continue;
        }
      }
    }
    tried++;
    if (priority.has(entry.key)) priorityTracks++;
    // A company on the starter list is tried at the address the list gives first.
    for (const address of website || account ? [] : [listed.get(entry.key), ...guessAddresses(entry.name)].filter(Boolean)) {
      try {
        const page = await readPublicPage(address, env, { render: "never" });
        if (!homePageMatches(page.html, entry.name)) continue;
        // The name belongs to a job site (its own pages say so): nothing to watch.
        if (isJobSite(page.html, page.url)) break;
        website = new URL(page.url).origin + "/";
        break;
      } catch {
        /* No site at this address, or it refuses automated reading. */
      }
    }
    const source = listed.has(entry.key) ? "list" : "alert";
    if (account) {
      onSystems++;
      website = account.website;
      await addCompany(db, { name: account.name, website: account.website, careersUrl: account.careersUrl, source });
    } else if (website) await addCompany(db, { name: entry.name, website, source });
    if (website) found++;
    if (website && priority.has(entry.key)) await markDataEmployer(db, account?.careersUrl || website);
    await db.prepare("UPDATE company_names SET status=?,website=?,tried_at=? WHERE key=?")
      .bind(website ? "found" : "not-found", website, now, entry.key).run();
  }
  return { learned, tried, found, onSystems, ...(priorityTracks ? { priorityTracks } : {}), ...(deferred ? { deferred } : {}),
    ...(paused ? { paused: inLine } : {}) };
}

// Job pages linked from a careers page: links named like a job in our tracks come
// first (careers lists often link titles only), then job-shaped addresses.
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
  return [...named, ...shaped].slice(0, MAX_DETAIL_LINKS);
}

const heading = (html) => plain(String(html).match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ||
  String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").split(/\s+[|–—]\s+/)[0].slice(0, 160);
const slug = (title) => String(title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "job";

// AI reading within the daily budget. state.waiting records why a page that
// needed the AI was not read, so the company is tried again instead of being
// marked as having no jobs.
async function aiRead(page, env, hint, spend, state) {
  if (!aiConfigured(env)) return [];
  if (!aiAvailable(env) || !(await spend("ai", page.url))) {
    state.waiting = "limit";
    return [];
  }
  try {
    return (await extractJobs(page, env, { hint })).jobs.map(aiPosting);
  } catch (error) {
    state.waiting = error instanceof QuotaError ? "limit" : "busy";
    return [];
  }
}

// A company on Keka: its whole list in one plain request, every field (experience,
// place, job type, day published) given by the employer. No browser, no AI.
async function readKeka(company, tenant, saved, env, now) {
  const careersUrl = tenant.careersUrl;
  const gone = { status: "no-careers", careersUrl, postings: [], keep: { structured: "keka" },
    note: "The company no longer has a Keka careers page." };
  let name = saved.keka?.name;
  if (!name) {
    const organisation = await kekaOrganisation(tenant.tenant, env);
    if (!organisation.exists) return gone;
    name = organisation.name;
  }
  const board = await kekaBoard({ company: name, board: tenant.tenant, careerUrl: careersUrl }, env);
  if (board.gone) return { ...gone, name };
  const fresh = board.jobs.filter((job) => job.status === "verified" || job.eligibleForApproval).length;
  const empty = board.jobs.length ? 0 : (saved.empty || 0) + 1;
  return {
    status: board.jobs.length ? "ok" : "no-jobs", careersUrl, postings: [], boardJobs: board.jobs, name,
    keep: { structured: "keka", keka: { name }, fresh },
    nextCheckIn: fresh ? SYSTEM_RECHECK.fresh : board.jobs.length ? SYSTEM_RECHECK.ok
      : empty >= QUIET_AFTER ? SYSTEM_RECHECK.quiet : SYSTEM_RECHECK["no-jobs"],
    note: `Keka lists ${board.total} ${board.total === 1 ? "vacancy" : "vacancies"}: ${board.jobs.length} in our tracks, ${fresh} that freshers can apply to.`,
  };
}

// A company whose careers site runs on Oracle Recruiting Cloud (EXL, eClerx): its
// list of the last 30 days, with the employer's posting day and experience field.
// No browser, no AI. `careersUrl` stays the company's own careers page when that
// is where the Oracle site was found.
async function readOracle(company, site, saved, env, now, careersUrl) {
  const board = await oracleBoard({ company: company.name, board: site.board, careerUrl: careersUrl || site.careersUrl }, env,
    { seen: saved.oracle?.seen || {}, now });
  const fresh = board.jobs.filter((job) => job.status === "verified" || job.eligibleForApproval).length;
  const kept = board.jobs.filter((job) => job.status !== "rejected");
  return {
    status: kept.length ? "ok" : "no-jobs", careersUrl: careersUrl || site.careersUrl, postings: [], boardJobs: board.jobs, name: company.name,
    keep: { structured: "oracle", oracle: { board: site.board, seen: board.seen }, fresh },
    // More vacancies than one run opens: come back next hour for the rest.
    nextCheckIn: board.more ? HOUR : fresh ? SYSTEM_RECHECK.fresh : kept.length ? SYSTEM_RECHECK.ok : SYSTEM_RECHECK["no-jobs"],
    note: `Oracle careers site: ${board.india} India vacancies in the last 30 days, ${board.candidates} with a title that could be ours; ` +
      `${board.opened} opened this time, ${kept.length} kept` + (board.more ? "; more are opened next hour." : "."),
  };
}

// Reads one company's careers page and the job pages it links to. Returns the
// in-track postings found, each with the page it came from, and the other
// vacancies seen.
async function readCareers(company, env, spend, now, { force = false } = {}) {
  const saved = JSON.parse(company.payload || "{}");
  if (saved.sitemap) {
    const read = await sitemapPostings(saved.sitemap, { seen: saved.seen,
      limit: Number(env.FIRSTROLE_SITEMAP_PAGES_PER_RUN) || 30, newerThanDays: newJobDays(env) });
    const postings = read.found.filter(({ posting }) => roleFor(posting.title, plain(posting.description || "")))
      .map((entry) => ({ ...entry, url: entry.page.url }));
    return {
      status: read.blocked ? "blocked" : postings.length ? "ok" : "no-jobs",
      careersUrl: company.careers_url, postings, pagesRead: read.pagesRead, pages: read.pages,
      keep: { sitemap: saved.sitemap, seen: read.seen, progress: { jobs: read.candidates, unread: read.remaining } },
      // Come back next hour while unread job pages remain, otherwise tomorrow.
      nextCheckIn: read.blocked ? RECHECK.blocked : read.remaining > 0 ? HOUR : DAY,
      note: `${read.candidates} India IT jobs in the sitemap; ${read.remaining} not read yet.`,
    };
  }
  const tenant = tenantOf(company.careers_url || "") || tenantOf(company.website);
  if (tenant?.system === "keka") return readKeka(company, tenant, saved, env, now);
  const oracleOwn = oracleSiteOf(company.careers_url || "");
  if (oracleOwn) return readOracle(company, oracleOwn, saved, env, now, null);
  let careersUrl = company.careers_url;
  let home = null;
  if (!careersUrl) {
    home = await readPublicPage(company.website, env);
    careersUrl = careersLink(home.html, home.url);
    if (!careersUrl) {
      const linkedin = linkedinApplyLinks(home.html, home.url)[0];
      return { status: "no-careers", postings: [], name: poorName(company.name) ? siteName(home.html, home.url) : company.name,
        keep: linkedin ? { linkedin: { link: linkedin, page: home.url } } : {},
        note: linkedin ? "No careers page; the home page sends applicants to LinkedIn." : "The home page has no careers or jobs link." };
    }
  }
  let careers;
  try {
    careers = await readPublicPage(careersUrl, env);
  } catch (error) {
    // A saved careers address that has gone: look for the link on the home page again.
    if (error instanceof BlockedError || home || !/HTTP (?:404|410)\b/.test(error.message)) throw error;
    home = await readPublicPage(company.website, env);
    careersUrl = careersLink(home.html, home.url);
    if (!careersUrl || careersUrl === company.careers_url)
      return { status: "no-careers", postings: [], name: poorName(company.name) ? siteName(home.html, home.url) : company.name,
        note: "The saved careers page is gone and the home page has no other careers link." };
    careers = await readPublicPage(careersUrl, env);
  }
  // Jobs shown by JavaScript: the plain page has no job words, so open it in the browser.
  if (!itWords.test(plain(careers.html)) && careers.via !== "browser" && browserConfigured(env)) {
    try {
      careers = await renderPage(careers.url, env);
    } catch (error) {
      if (error instanceof BlockedError) throw error;
    }
  }
  const name = poorName(company.name) ? siteName((home || careers).html, (home || careers).url) : company.name;
  // A site whose own pages say it lists other employers' jobs is not an employer.
  const signs = [home, careers].filter(Boolean).map((page) => jobSiteSigns(page.html, page.url)).find((found) => found.length >= 2);
  if (signs)
    return { status: "not-employer", careersUrl: careers.url, postings: [], name, nextCheckIn: 3650 * DAY,
      note: `This is a job site, not an employer: ${signs.join("; ")}.` };
  // An Oracle careers site linked from the company's own careers page is theirs.
  const oracle = oracleSiteOf(careers.html);
  if (oracle) return readOracle({ ...company, name }, oracle, saved, env, now, careers.url);
  // A job board linked from the company's own careers page is theirs, and its
  // public feed gives complete, structured jobs at no cost.
  const ats = detectATS(careers.html, careers.url);
  if (ats) {
    const board = await discoverCompany({ company: name, careerUrl: careers.url, ...ats });
    return { status: board.jobs.length ? "ok" : "no-jobs", careersUrl: careers.url, postings: [], boardJobs: board.jobs, name,
      note: `Jobs are listed on ${ats.provider}; ${board.jobs.length} in our tracks.` };
  }
  const text = plain(careers.html);
  // Staff may publish this company's LinkedIn jobs with the LinkedIn link.
  const linkedinLink = linkedinApplyLinks(careers.html, careers.url)[0];
  const linkedin = linkedinLink ? { link: linkedinLink, page: careers.url } : null;
  // Jobs a hiring system keeps as data on the page (Zoho Recruit) are part of what
  // can change, though they are not in the page's words.
  const embedded = embeddedJobText(careers.html);
  const pageHash = await digest(`${READER_VERSION}\n${text}${embedded ? "\n" + embedded : ""}`);
  // force: the company was confirmed while jobs of an unchanged page were held for it.
  if (saved.pageHash === pageHash && saved.complete && !force)
    return { unchanged: true, careersUrl: careers.url, name, linkedin };

  const state = { waiting: null };
  const found = [], others = [], abroad = [];
  let more = false, goodBefore = false;
  const take = (posting, page, url) => {
    // A careers link that ends on a job portal is not the employer's own page.
    if (typeof posting?.title !== "string" || notAnEmployerSite(page.url)) return;
    // A vacancy the page places in another country is left out here. A list that
    // gives one title in many countries would otherwise overwrite its India entry.
    if (plainlyAbroad(posting)) abroad.push({ url, title: posting.title });
    else if (roleFor(posting.title, plain(posting.description || ""))) found.push({ posting, page, url });
    else others.push({ url, title: posting.title });
  };
  // Several vacancies on one page each get their own address on that page.
  const onPage = (page, posting) => `${page.url.split("#")[0]}#${slug(posting.title)}`;
  // Zoho Recruit's list gives each vacancy's title and place but no description:
  // such an entry is read on the vacancy's own page, like a linked job page.
  const thin = [];
  for (const posting of jobObjects(careers.html)) {
    const own = plain(posting.description || "") ? null : zohoJobPage(careers.url, posting);
    if (!own) take(posting, careers, onPage(careers, posting));
    else if (plainlyAbroad(posting)) abroad.push({ url: own, title: posting.title });
    // One vacancy listed once for each city is read once.
    else if (roleFor(posting.title) && !thin.some((link) => link.label === posting.title))
      thin.push({ url: own, label: posting.title, identifier: String(posting.identifier) });
    else if (!roleFor(posting.title)) others.push({ url: own, title: posting.title });
  }
  if (!found.length || thin.length) {
    const known = new Map((saved.log || []).map((entry) => [entry.url, entry]));
    let read = 0;
    for (const link of thin.length ? thin : detailLinks(careers.html, careers.url)) {
      const before = known.get(link.url);
      if (before?.result && now - before.at < REREAD_AFTER) {
        goodBefore ||= before.tone === "good";
        continue;
      }
      if (read >= MAX_DETAIL_PAGES) {
        more = true;
        break;
      }
      read++;
      try {
        await pause(env.FIRSTROLE_PAGE_PAUSE_MS === undefined ? 800 : Number(env.FIRSTROLE_PAGE_PAUSE_MS));
        const page = await readPublicPage(link.url, env);
        // A Zoho job page may also carry the list: only its own vacancy is taken, under its own address.
        const postings = jobObjects(page.html).filter((posting) => !link.identifier || String(posting.identifier) === link.identifier);
        for (const posting of postings) take(posting, page, link.identifier ? link.url : page.url);
        if (postings.length) continue;
        // No structured data: the AI reads the page, but only for a job in our tracks.
        const title = roleFor(link.label) ? link.label : roleFor(heading(page.html)) ? heading(page.html) : "";
        if (title) for (const posting of await aiRead(page, env, title, spend, state)) take(posting, page, page.url);
        else others.push({ url: page.url, title: heading(page.html) || link.label || "Job page" });
      } catch (error) {
        if (error instanceof BlockedError) break;
      }
    }
  }
  // Still nothing: the AI reads the careers page itself, when it mentions IT
  // vacancies and is not a big employer's list of hundreds of jobs.
  if (!found.length && itWords.test(text) && vacancyWords.test(text) && !largeListHost.test(new URL(careers.url).hostname))
    for (const posting of await aiRead(careers, env, "", spend, state)) take(posting, careers, onPage(careers, posting));
  // Vacancies found on earlier checks still count while their pages are known.
  const status = found.length || goodBefore ? "ok" : state.waiting ? "waiting" : "no-jobs";
  const seen = others.length ? ` Other vacancies seen: ${others.slice(0, 5).map((item) => item.title).join(", ")}.` : "";
  const away = abroad.length ? ` ${abroad.length} outside India ${abroad.length === 1 ? "was" : "were"} left out.` : "";
  return {
    status, careersUrl: careers.url, postings: found, others, abroad, name,
    // India places on the page fill in a missing job location.
    places: placesOnPage(text + " " + (home ? plain(home.html) : "")),
    keep: { pageHash, complete: !state.waiting && !more, ...(linkedin ? { linkedin } : {}) },
    nextCheckIn: state.waiting === "limit" ? indiaDayStart(now) + DAY + 30 * 60_000 - now : more ? HOUR : undefined,
    note: state.waiting === "limit"
      ? "Today's AI reading limit was reached before this page was read. It is read again tomorrow."
      : state.waiting === "busy" ? "The AI could not read the page just now. It is tried again next hour."
      : `${found.length} ${found.length === 1 ? "vacancy" : "vacancies"} in our tracks.${away}${seen}` +
        (linkedin ? " The page sends applicants to LinkedIn." : ""),
  };
}

// A Zoho Recruit vacancy's own page: /jobs/Careers/<id>/<title>. null for other pages.
function zohoJobPage(listUrl, posting) {
  if (!/zohorecruit\.|\/jobs\/Careers\b/i.test(listUrl) || !/^\d+$/.test(String(posting.identifier || ""))) return null;
  return new URL(`/jobs/Careers/${posting.identifier}/${String(posting.title).replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")}`, listUrl).href;
}

// True when the page itself places the job in another country: its structured
// data gives only other countries, or every place it names in words is abroad.
// A job with no place, or just "Remote", is not judged here.
function plainlyAbroad(posting) {
  if (postedOnlyAbroad(posting)) return true;
  const places = [posting.jobLocation].flat().map((place) => place?.address).filter(Boolean);
  return places.length > 0 && places.every((address) => typeof address === "string" && foreignPlace.test(address) && !indiaPlace.test(address));
}

// Leads for the same job at the same company (from alerts or searches) are
// folded into the official job, so they are not researched or checked twice.
export async function absorbLeads(db, job) {
  const company = companyTokens(job.company);
  if (!company.length) return 0;
  const rows = (await db.prepare(`SELECT id, payload FROM jobs WHERE status='review'
    AND json_extract(payload,'$.official')=0 AND checked_at>?`).bind(Date.now() - 14 * DAY).all()).results;
  let absorbed = 0;
  for (const row of rows) {
    const lead = JSON.parse(row.payload);
    if (lead.reviewTier === "staff-checked" || !titlesMatch(lead.title || "", job.title) ||
        !companyTokens(lead.company || "").some((token) => company.includes(token))) continue;
    await recordSource(db, job.id, lead.discoveryUrl, lead.sourceKind || "indexed-web");
    const removed = await db.prepare("DELETE FROM jobs WHERE id=? AND payload=?").bind(row.id, row.payload).run();
    if (removed.meta.changes) absorbed++;
  }
  return absorbed;
}

// Job boards, staffing firms and course sellers that reached the list before they were
// blocked: they leave it for good (status not-employer, never checked again).
export async function dropNonEmployers(db, now = Date.now()) {
  const rows = (await db.prepare("SELECT id, name, website, careers_url FROM companies WHERE status NOT IN ('not-employer','duplicate')").all()).results;
  const bad = (url) => validHTTPS(url) && notAnEmployerSite(url);
  let dropped = 0;
  for (const row of rows.filter((r) => bad(r.website) || (r.careers_url && bad(r.careers_url)) || recruiterCompany.test(r.name || ""))) {
    await db.prepare("UPDATE companies SET status='not-employer', next_check_at=? WHERE id=?").bind(now + 3650 * DAY, row.id).run();
    dropped++;
  }
  return dropped;
}

// The same company reached by two addresses (www and non-www, its website and its
// hiring-system account) is read once: the later rows are marked duplicate.
export async function mergeDuplicateCompanies(db, now = Date.now()) {
  const rows = (await db.prepare(`SELECT id, website, careers_url, status FROM companies
    WHERE status NOT IN ('not-employer','duplicate') ORDER BY (status='ok') DESC, (status='no-jobs') DESC, checked_at DESC, id ASC`).all()).results;
  const seen = new Set();
  let merged = 0;
  for (const row of rows) {
    const tenant = tenantOf(row.careers_url || "") || tenantOf(row.website);
    const board = boardOf(row.careers_url || "") || boardOf(row.website);
    let key;
    try {
      key = tenant ? `${tenant.system}:${tenant.tenant}` : board ? board.toLowerCase()
        : new URL(row.website).hostname.toLowerCase().replace(/^www\./, "");
    } catch { continue; }
    if (!seen.has(key)) {
      seen.add(key);
      continue;
    }
    await db.prepare("UPDATE companies SET status='duplicate', next_check_at=? WHERE id=?").bind(now + 3650 * DAY, row.id).run();
    merged++;
  }
  return merged;
}

const kekaAddress = "https://%.keka.com/%";
// What other parts of 1St-Role note on a company survives each rewrite of its
// record: the agent's last visit, the employer confirmation, and that the company
// hires in the priority tracks.
const KEPT_NOTES = ["agentReadAt", "confirmed", "dataEmployer"];
const keeping = (value) => KEPT_NOTES.reduce((sql, key) => `json_set(${sql},'$.${key}',json_extract(payload,'$.${key}'))`, value);

// A company seen hiring in the priority tracks (a data role in a job alert, on its
// careers page, or on the starter list) is looked up and read before the others.
export async function markDataEmployer(db, url) {
  const company = await companyOfPage(db, url);
  if (!company) return false;
  return Boolean((await db.prepare("UPDATE companies SET payload=json_set(payload,'$.dataEmployer',1) WHERE id=? AND json_extract(payload,'$.dataEmployer') IS NULL")
    .bind(company.id).run()).meta.changes);
}

// limit: ordinary careers pages per run (each can take many page reads).
// systemLimit: companies on a hiring system per run (one plain request each).
// budgetMs: the run stops taking new companies after this long; the rest wait for the next run.
export async function checkCompanies(db, env, { limit = 40, systemLimit = 400, budgetMs = 25 * 60_000, now = Date.now() } = {}) {
  const dropped = await dropNonEmployers(db, now);
  const merged = await mergeDuplicateCompanies(db, now);
  const started = Date.now();
  const onSystems = (await db.prepare(`SELECT * FROM companies WHERE next_check_at<=? AND careers_url LIKE ?
    ORDER BY next_check_at ASC LIMIT ?`).bind(now, kekaAddress, systemLimit).all()).results;
  // Newly found companies may use the day's AI reads up to this many in all.
  const aiOn = aiConfigured(env) && searchLimit(env, "ai") > 0;
  const capNew = aiCapForNewCompanies(env, now);
  let newShareSpent = aiOn && (await searchUsage(db, env, now)).ai.today >= capNew;
  const ordinary = await dueOrdinary(db, { now, limit, newShareSpent });
  const due = [...onSystems, ...ordinary.companies];
  const counts = { dropped, merged, checked: 0, unchanged: 0, jobs: 0, published: 0, held: 0, blocked: 0, aiReads: 0, waiting: 0,
    errors: 0, pagesRead: 0, old: 0, leadsAbsorbed: 0, heldNotStored: 0, deferred: 0, onSystems: 0, closed: 0, toConfirm: 0,
    queued: ordinary.queued };
  // Companies with jobs held until the company is confirmed as an employer.
  const heldForCompany = new Set((await db.prepare(`SELECT DISTINCT json_extract(payload,'$.companyId') AS id FROM jobs
    WHERE status='review' AND json_extract(payload,'$.employerUnconfirmed')=1`).all()).results.map((row) => row.id));
  const spender = (capped) => async (kind, query) => {
    const ticket = await spendSearch(db, env, kind, query, { now, ...(capped ? { cap: capNew } : {}) });
    if (ticket.ok) counts.aiReads++;
    else if (capped) newShareSpent = true;
    return ticket.ok;
  };
  for (const [index, company] of due.entries()) {
    if (Date.now() - started > budgetMs) {
      counts.deferred += due.length - index;
      break;
    }
    const saved = JSON.parse(company.payload || "{}");
    const confirmed = employerConfirmed(company, saved);
    // The share of AI reads for newly found companies ran out during this run:
    // the unread ones left wait in line instead of being fetched for nothing.
    if (newShareSpent && !confirmed && ["new", "waiting"].includes(company.status)) {
      counts.queued++;
      continue;
    }
    const spend = spender(aiOn && !confirmed);
    // The second read of a page is shared by every vacancy on it.
    const rereads = new Map();
    // A job from a company not yet confirmed as an employer is held, whatever else passes.
    const gate = (job) => {
      const { employerUnconfirmed, ...rest } = job;
      return { ...rest, companyId: company.id, ...(confirmed ? {} : { employerUnconfirmed: true }) };
    };
    const open = ({ employerUnconfirmed, ...rest }) => rest;
    let waitingJobs = 0;
    let result;
    try {
      result = await readCareers(company, env, spend, now, { force: confirmed && heldForCompany.has(company.id) });
    } catch (error) {
      // A hiring system asking us to slow down says nothing about the company: it
      // keeps its status and is read again in an hour.
      if (error instanceof RateLimited) {
        counts.deferred++;
        await db.prepare("UPDATE companies SET next_check_at=? WHERE id=?").bind(now + HOUR, company.id).run();
        continue;
      }
      result = { status: error instanceof BlockedError ? "blocked" : "error", postings: [], note: error.message };
    }
    counts.checked++;
    if (result.status === "not-employer") counts.dropped++;
    if (result.keep?.structured) counts.onSystems++;
    const pageName = result.name || company.name;
    // When the website gives no usable name, the employer its own postings name is better.
    const name = poorName(pageName)
      ? (result.postings || []).map((p) => String(p.hiringOrganization?.name || "").trim()).find((n) => n && !poorName(n)) || pageName
      : pageName;
    if (result.unchanged) {
      // Same page as at the last full read: nothing new to read.
      counts.unchanged++;
      const { linkedin: _, ...rest } = saved;
      await db.prepare(`UPDATE companies SET name=?,checked_at=?,next_check_at=?, payload=${keeping("?")} WHERE id=?`)
        .bind(name, Date.now(), now + (RECHECK[company.status] || DAY),
          JSON.stringify({ ...rest, ...(result.linkedin ? { linkedin: result.linkedin } : {}), unchangedSince: saved.unchangedSince || now }),
          company.id).run();
      continue;
    }
    counts.pagesRead += result.pagesRead || 0;
    if (result.status === "waiting") counts.waiting++;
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
    for (const other of result.others || []) mark(other.url, other, "Not one of our tracks", "muted");
    // Vacancies abroad are counted; a few are listed so staff can see what was left out.
    counts.blocked += (result.abroad || []).length;
    for (const other of (result.abroad || []).slice(0, 5)) mark(other.url, other, "Not shown: the job is outside India", "bad");
    // Jobs from a hiring system's list. The system gives the exact day the employer
    // published each vacancy, so anything inside the 30 days students are shown
    // counts. A vacancy with no date keeps the short window for new jobs.
    const today = Date.parse(new Date(now + 330 * 60_000).toISOString().slice(0, 10));
    for (const listed of result.boardJobs || []) {
      const existing = await db.prepare("SELECT status, payload FROM jobs WHERE id=?").bind(listed.id).first();
      const before = existing ? JSON.parse(existing.payload) : null;
      const tooOld = listed.postedDate && Number.isFinite(Date.parse(listed.postedDate))
        ? today - Date.parse(listed.postedDate) > MAX_POSTED_DAYS * DAY
        : postedTooLongAgo(listed, env, now);
      if (tooOld && !existing) {
        counts.old++;
        mark(listed.officialUrl, listed, `Posted ${String(listed.postedDate).slice(0, 10)}, more than ${MAX_POSTED_DAYS} days ago`, "muted");
        continue;
      }
      // A vacancy the rules turn down outright (senior title, 1+ years) is noted
      // for staff but not stored.
      if (listed.status === "rejected" && !existing) {
        counts.blocked++;
        mark(listed.officialUrl, listed, ...outcome(listed));
        continue;
      }
      // A vacancy that already had its second check keeps it while it reads the same:
      // a list scan must not send it back to "second check required".
      const sameText = before?.independentCheck && !listed.independentCheck && before.hash &&
        ["title", "description", "location", "employment"].every((field) => before[field] === listed[field]);
      if (sameText) Object.assign(listed, { independentCheck: true, hash: before.hash });
      // Judged now, not against the time this run started (which can be many minutes ago).
      let job = judged(gate(keepFullTime(before, carryOver(before, { ...listed, foundBy: before?.foundBy || "company-finder",
        origin: before?.origin || `system:${listed.provider}` }, now))));
      if (env.FIRSTROLE_AUTO_APPROVE_OFFICIAL === "1" && job.eligibleForApproval)
        job = judged({ ...job, staffReviewed: true, reviewedBy: before?.reviewedBy || "auto-official-policy" });
      // Stored: jobs that are or may soon be shown, and held jobs a person could
      // settle (a fresher-style title with no experience field). The rest (0–5
      // years, posted months ago) would only fill the review list.
      // A job held only because its page never says full-time is one the research
      // agent (or staff) can settle by reading it.
      const promising = job.status === "verified" || assess(open(job)).eligibleForApproval ||
        assess({ ...open(job), independentCheck: true }).eligibleForApproval ||
        heldOnlyForFullTime({ ...open(job), independentCheck: true, status: "review" }, Date.now());
      if (job.employerUnconfirmed && promising) waitingJobs++;
      if (!existing && !promising && !(job.status === "review" && !job.experienceRange && fresherTitle.test(job.title))) {
        counts.heldNotStored++;
        mark(job.officialUrl, job, ...outcome(job));
        continue;
      }
      jobs++;
      // Other systems' live jobs keep their record; the daily recheck looks after them.
      if (existing?.status === "verified" && job.provider !== "keka") {
        mark(job.officialUrl, job, "Already live for students", "good");
        continue;
      }
      mark(job.officialUrl, job, ...outcome(job));
      await db.prepare(`INSERT INTO jobs (id,status,checked_at,payload) VALUES (?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET status=excluded.status,checked_at=excluded.checked_at,payload=excluded.payload`)
        .bind(job.id, job.status, job.checkedAt, JSON.stringify(job)).run();
      await recordSource(db, job.id, job.officialUrl, "official");
      if (job.status === "verified") {
        if (existing?.status !== "verified") counts.published++;
      } else if (job.status === "rejected") counts.blocked++;
      else counts.held++;
      if (job.status !== "rejected" && !existing) counts.leadsAbsorbed += await absorbLeads(db, job);
    }
    // A vacancy the company has taken off its Keka list is closed: it leaves the
    // students' list in this same run.
    if (result.keep?.structured === "keka" && result.boardJobs) {
      const listed = new Set(result.boardJobs.map((job) => job.id));
      const stored = (await db.prepare(`SELECT id,status,payload FROM jobs WHERE status IN ('verified','review')
        AND json_extract(payload,'$.provider')='keka' AND json_extract(payload,'$.board')=?`)
        .bind(tenantOf(result.careersUrl)?.tenant || "").all()).results;
      for (const row of stored.filter((item) => !listed.has(item.id))) {
        const gone = { ...JSON.parse(row.payload), status: "rejected", active: false, checkedAt: now,
          reason: "The employer has taken this vacancy off its careers page." };
        delete gone.eligibleForApproval;
        const done = await db.prepare("UPDATE jobs SET status='rejected',checked_at=?,payload=? WHERE id=? AND payload=?")
          .bind(now, JSON.stringify(gone), row.id, row.payload).run();
        if (done.meta.changes) counts.closed++;
      }
    }
    // A site whose postings name two or more other organisations lists other
    // employers' jobs: it is a job board or blog, not an employer.
    const mine = companyTokens(name);
    const others = new Set(saved.otherEmployers || []);
    for (const { posting, page } of result.postings) {
      const organisation = String(posting.hiringOrganization?.name || "").trim().toLowerCase();
      if (organisation && !companyTokens(organisation).some((token) => mine.includes(token)) && !isEmployerPage(page.url, organisation))
        others.add(organisation.slice(0, 80));
    }
    const jobBoard = others.size >= 2;
    if (jobBoard) {
      for (const { posting, url } of result.postings)
        mark(url, posting, "Not shown: this site posts other employers' jobs", "bad");
      counts.dropped++;
      result = { ...result, status: "not-employer", postings: [], nextCheckIn: 3650 * DAY,
        note: `This site posts jobs for other organisations (${[...others].slice(0, 3).join(", ")}), so it is not an employer.` };
    }
    for (const { posting: found, page, url } of result.postings) {
      let posting = found;
      // A hiring system's own page gives the exact day a vacancy opened (Zoho Recruit,
      // like Keka), so anything inside the 30 days students are shown counts; other
      // pages keep the short window for new jobs.
      const exactDay = hiringSystemHost.test(new URL(page.url).hostname) && posting.datePosted;
      if (exactDay ? today - Date.parse(String(posting.datePosted).slice(0, 10)) > MAX_POSTED_DAYS * DAY
        : postedTooLongAgo({ postedDate: posting.datePosted }, env, now)) {
        counts.old++;
        mark(url, posting, exactDay ? `Posted ${String(posting.datePosted).slice(0, 10)}, more than ${MAX_POSTED_DAYS} days ago` : old(posting), "muted");
        continue;
      }
      const verdict = judgePosting(posting, page.url, name);
      if (verdict.outcome === "rejected") {
        counts.blocked++;
        mark(url, posting, "Rejected: " + verdict.reason.replace(/^.*?: /, ""), "bad");
        continue;
      }
      // An AI-read vacancy that names no place takes the India cities its company's
      // pages give; a page that also names another country gives none.
      const where = posting.jobLocation?.address;
      if (posting.readBy === "ai" && result.places && (!where || /^(?:remote|hybrid|work from home|wfh)\b/i.test(where)))
        posting = { ...posting, jobLocation: { address: where ? `${where}, ${result.places}` : result.places }, locationFrom: "company page" };
      // A careers page reached from the company's own site is the employer's page.
      let job = await officialJob(page, posting, name, env, page.url, url, rereads);
      job = { ...job, careerUrl: company.website, foundBy: "company-finder",
        research: { checkedAt: Date.now(), outcome: verdict.outcome, evidenceUrl: page.url,
          evidenceText: verdict.evidenceText, note: verdict.unclear || null } };
      if (confirmed && env.FIRSTROLE_AUTO_APPROVE_OFFICIAL === "1" && job.eligibleForApproval) {
        job = { ...job, staffReviewed: true, reviewedBy: "auto-official-policy" };
        job = { ...job, ...assess(job) };
      }
      const existing = await db.prepare("SELECT status, payload FROM jobs WHERE id=?").bind(job.id).first();
      // The page gave the vacancy's age only in words ("Posted 1mo ago"): the same
      // window for new jobs applies as for a posting with a date.
      if (!existing && job.postedDateFrom === "relative" && postedTooLongAgo(job, env, now)) {
        counts.old++;
        mark(url, { ...posting, postedDate: job.postedDate }, old({ postedDate: job.postedDate }), "muted");
        continue;
      }
      // A staff full-time confirmation stays while the evidence is the same.
      if (existing && existing.status !== "verified") {
        const kept = keepFullTime(JSON.parse(existing.payload), job);
        if (kept.fullTimeConfirmed) job = { ...kept, ...assess(kept) };
      }
      // Pages without a posted date count their 30 days from the first time the job was found.
      job = judged(gate(carryOver(existing ? JSON.parse(existing.payload) : null, { ...job, origin: "company-page" }, now)));
      // A list entry with no description at all cannot be judged or settled by a
      // person: it is noted, not stored.
      if (!existing && !plain(job.description)) {
        counts.heldNotStored++;
        mark(url, posting, "Held, not stored: the page gives no description for this vacancy", "warn");
        continue;
      }
      if (job.employerUnconfirmed && assess(open(job)).eligibleForApproval) waitingJobs++;
      jobs++;
      // A job already live keeps its record; the daily recheck looks after it.
      if (existing?.status === "verified") {
        mark(url, posting, "Already live for students", "good");
        continue;
      }
      mark(url, posting, ...outcome(job));
      await db.prepare(`INSERT INTO jobs (id,status,checked_at,payload) VALUES (?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET status=excluded.status,checked_at=excluded.checked_at,payload=excluded.payload`)
        .bind(job.id, job.status, job.checkedAt, JSON.stringify(job)).run();
      await recordSource(db, job.id, job.officialUrl, "official");
      if (job.status !== "rejected") counts.leadsAbsorbed += await absorbLeads(db, job);
      if (job.status === "verified") counts.published++;
      else if (job.status === "rejected") counts.blocked++;
      else counts.held++;
    }
    counts.jobs += jobs;
    if (waitingJobs) counts.toConfirm++;
    // A company whose own page lists a vacancy in the priority tracks is read first from now on.
    const dataRoles = (result.boardJobs || []).some((job) => PRIORITY_TRACKS.includes(job.track)) ||
      result.postings.some(({ posting }) => PRIORITY_TRACKS.includes(roleFor(posting.title || "", plain(posting.description || ""))));
    if (result.status === "error") counts.errors++;
    for (const entry of log)
      if (!entry.result) Object.assign(entry, { result: "Not one of our tracks", tone: "muted" });
    const earlier = saved.log || [];
    // A company with nothing in our tracks for a week of checks is read every third day.
    const empty = result.status === "no-jobs" ? (saved.empty || 0) + 1 : 0;
    const wait = result.nextCheckIn ?? (empty >= QUIET_AFTER ? SYSTEM_RECHECK.quiet : RECHECK[result.status] ?? DAY);
    await db.prepare(`UPDATE companies SET name=?,status=?,careers_url=COALESCE(?,careers_url),checked_at=?,next_check_at=?,
      payload=${keeping("?")} WHERE id=?`)
      .bind(name, result.status, result.careersUrl || null, Date.now(), now + wait,
        JSON.stringify({ ...result.keep, jobs, empty, note: result.note || null,
          ...(others.size ? { otherEmployers: [...others].slice(0, 10) } : {}),
          log: [...log, ...earlier].slice(0, LOG_SIZE) }),
        company.id).run();
    if (dataRoles && !saved.dataEmployer)
      await db.prepare("UPDATE companies SET payload=json_set(payload,'$.dataEmployer',1) WHERE id=?").bind(company.id).run();
  }
  return counts;
}

export async function companyStats(db) {
  return (await db.prepare("SELECT status, COUNT(*) AS n FROM companies GROUP BY status").bind().all()).results
    .reduce((all, row) => ({ ...all, [row.status]: row.n }), {});
}
