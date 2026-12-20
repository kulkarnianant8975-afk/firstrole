// The company finder. Small companies often post fresher jobs only on their own
// careers page, and they hire a few people every month, so the worker keeps a
// list of companies and reads each careers page every day. A page that has not
// changed since the last full read costs one plain read and no AI.
// The list grows from the Google Sheet contacts, from a few daily web searches
// for IT companies in Indian cities, from company websites the research searches
// come across, and from company names in job alerts.
import { assess, keepFullTime, digest, plain, roleFor, validHTTPS, postedTooLongAgo, newJobDays, indiaPlace, outsideTracks, recruiterCompany } from "./policy.mjs";
import { jobObjects } from "./lead-intake.mjs";
import { detectATS } from "./sheet-intake.mjs";
import { isCourseSite, discoverCompany } from "./providers.mjs";
import { recordSource } from "./collection.mjs";
import { spendSearch, indiaDayStart } from "./search-budget.mjs";
import { readPublicPage, renderPage, browserConfigured, BlockedError } from "./page-reader.mjs";
import { judgePosting, officialJob, aiPosting, companyTokens, titlesMatch, isEmployerPage } from "./lead-research.mjs";
import { aiConfigured, aiAvailable, extractJobs, QuotaError } from "./ai-reader.mjs";
import { sitemapPostings } from "./sitemap-jobs.mjs";
import sitemapEmployers from "../config/sitemap-employers.json" with { type: "json" };

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// "waiting" means the page needs the AI and today's AI reads are used up.
const RECHECK = { ok: DAY, "no-jobs": DAY, waiting: HOUR, "no-careers": 14 * DAY, blocked: 30 * DAY, error: 3 * DAY };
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
  (city) => `"current openings" freshers software company ${city}`,
  (city) => `careers "freshers" "python developer" ${city}`,
  (city) => `careers "freshers" "java developer" ${city}`,
  (city) => `"we are hiring" freshers developer IT company ${city}`,
  (city) => `"careers at" software company ${city}`,
];
// Each search is also asked for its second page of results.
const RESULT_PAGES = 2;
// Sites that list other companies or jobs, never an employer's own website.
const notEmployer =
  /(?:^|\.)(?:linkedin\.com|naukri\.com|indeed\.com|glassdoor\.[a-z.]+|foundit\.in|internshala\.com|shine\.com|timesjobs\.com|monster\.com|apna\.co|cutshort\.io|instahyre\.com|wellfound\.com|ambitionbox\.com|justdial\.com|sulekha\.com|indiamart\.com|clutch\.co|goodfirms\.co|zaubacorp\.com|tofler\.in|crunchbase\.com|tracxn\.com|wikipedia\.org|youtube\.com|facebook\.com|instagram\.com|quora\.com|reddit\.com|medium\.com|freshersworld\.com|jobaaj\.com|hirist\.tech|iimjobs\.com|github\.com|google\.com|economictimes\.indiatimes\.com|business-standard\.com|yourstory\.com|inc42\.com|simplyhired\.[a-z.]+|hiredoor\.in|gullyhire\.in|weekday\.works|workindia\.in|placementindia\.com|quikr\.com|interviewbit\.com|faceprep\.in|builtin[a-z]*\.(?:com|in)|myinternships\.in|hirearrive\.in|productbased\.in|askbengaluru\.com|businessmatters\.in|mapmyhyd\.com|tcsion\.com|lpu\.in|jooble\.org|careerjet\.[a-z.]+|adzuna\.[a-z.]+|freshersnow\.com|fresherslive\.com|offcampusjobs4u\.com|jobsarkari\.com|sarkariresult\.com|news\.ycombinator\.com|ycombinator\.com|jobfound\.org|thejobcompany\.co\.in|elitmus\.com|jobcode\.in|techjobalert\.in|freejobshunt\.in|takeofftalent\.com|job4freshers\.co\.in|fresherflow\.in|talentd\.in|careersat\.tech|carrerlift\.in|lastminuteai\.in|rezifi\.[a-z.]+|kitjob\.in|findmyjobss\.[a-z.]+|hirejobs\.in|apify\.com|vestaff\.com|scoutit\.[a-z.]+|quikhire\.[a-z.]+|careerxperts\.com|mhtechin\.com|[a-z-]+\.(?:ac|edu|gov|nic)\.in)$/i;
// Hiring systems companies use for their careers pages. A link to one from the
// company's own site is the company's careers page.
const hiringSystemHost =
  /(?:^|\.)(?:keka\.com|zohorecruit\.(?:com|in|eu)|darwinbox\.in|freshteam\.com|recruitee\.com|breezy\.hr|bamboohr\.com|turbohire\.co|teamtailor\.com|personio\.(?:de|com)|workable\.com|lever\.co|greenhouse\.io|ashbyhq\.com|smartrecruiters\.com|myworkdayjobs\.com|successfactors\.(?:com|eu)|icims\.com|jobvite\.com|taleo\.net|eightfold\.ai|phenompeople\.com)$/i;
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

export async function addCompany(db, { name, website, careersUrl = null, source }) {
  if (!validHTTPS(website) || notEmployer.test(new URL(website).hostname) || isCourseSite(website)) return false;
  const origin = new URL(website).origin + "/";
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

// Company names from recent job alerts with an entry-level IT title in India are
// remembered; each is looked up once by trying likely addresses (no paid search).
export async function findAlertCompanies(db, env, { now = Date.now(), limit = 10 } = {}) {
  const rows = (await db.prepare(`SELECT payload FROM jobs WHERE checked_at>?
    AND json_extract(payload,'$.sourceKind')='job-alert-email' ORDER BY checked_at DESC LIMIT 5000`)
    .bind(now - 7 * DAY).all()).results;
  const count = async () => (await db.prepare("SELECT COUNT(*) AS n FROM company_names").first())?.n || 0;
  const before = await count();
  for (const row of rows) {
    const lead = JSON.parse(row.payload);
    const name = String(lead.company || "").trim();
    if (!name || name.length > 80 || agencyName.test(name) || !fresherTitle.test(lead.title || "") ||
        outsideTracks(lead.title || "") || !indiaPlace.test(lead.location || "")) continue;
    const key = nameWords(name).filter((word) => !nameNoise.has(word)).join(" ");
    if (!key) continue;
    await db.prepare(`INSERT INTO company_names (key,name,first_seen_at,last_seen_at,status,website,tried_at)
      VALUES (?,?,?,?,'new',NULL,0) ON CONFLICT(key) DO UPDATE SET last_seen_at=MAX(company_names.last_seen_at,excluded.last_seen_at)`)
      .bind(key, name.slice(0, 120), now, now).run();
  }
  const learned = (await count()) - before;
  const due = (await db.prepare("SELECT * FROM company_names WHERE status='new' ORDER BY last_seen_at DESC LIMIT ?")
    .bind(limit).all()).results;
  if (!due.length) return { learned, tried: 0, found: 0 };
  const known = (await db.prepare("SELECT website FROM companies").bind().all()).results.map((row) => row.website);
  let tried = 0, found = 0;
  for (const entry of due) {
    tried++;
    let website = known.find((site) => isEmployerPage(site, entry.name)) || null;
    for (const address of website ? [] : guessAddresses(entry.name)) {
      try {
        const page = await readPublicPage(address, env, { render: "never" });
        if (homePageMatches(page.html, entry.name)) {
          website = new URL(page.url).origin + "/";
          break;
        }
      } catch {
        /* No site at this address, or it refuses automated reading. */
      }
    }
    if (website) {
      found++;
      await addCompany(db, { name: entry.name, website, source: "alert" });
    }
    await db.prepare("UPDATE company_names SET status=?,website=?,tried_at=? WHERE key=?")
      .bind(website ? "found" : "not-found", website, now, entry.key).run();
  }
  return { learned, tried, found };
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

// Reads one company's careers page and the job pages it links to. Returns the
// in-track postings found, each with the page it came from, and the other
// vacancies seen.
async function readCareers(company, env, spend, now) {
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
  const pageHash = await digest(`${READER_VERSION}\n${text}`);
  if (saved.pageHash === pageHash && saved.complete)
    return { unchanged: true, careersUrl: careers.url, name, linkedin };

  const state = { waiting: null };
  const found = [], others = [];
  let more = false, goodBefore = false;
  const take = (posting, page, url) => {
    // A careers link that ends on a job portal is not the employer's own page.
    if (typeof posting?.title !== "string" || notEmployer.test(new URL(page.url).hostname)) return;
    if (roleFor(posting.title, plain(posting.description || ""))) found.push({ posting, page, url });
    else others.push({ url, title: posting.title });
  };
  // Several vacancies on one page each get their own address on that page.
  const onPage = (page, posting) => `${page.url.split("#")[0]}#${slug(posting.title)}`;
  for (const posting of jobObjects(careers.html)) take(posting, careers, onPage(careers, posting));
  if (!found.length) {
    const known = new Map((saved.log || []).map((entry) => [entry.url, entry]));
    let read = 0;
    for (const link of detailLinks(careers.html, careers.url)) {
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
        const postings = jobObjects(page.html);
        for (const posting of postings) take(posting, page, page.url);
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
  return {
    status, careersUrl: careers.url, postings: found, others, name,
    // India places on the page fill in a missing job location.
    places: placesOnPage(text + " " + (home ? plain(home.html) : "")),
    keep: { pageHash, complete: !state.waiting && !more, ...(linkedin ? { linkedin } : {}) },
    nextCheckIn: state.waiting === "limit" ? indiaDayStart(now) + DAY + 30 * 60_000 - now : more ? HOUR : undefined,
    note: state.waiting === "limit"
      ? "Today's AI reading limit was reached before this page was read. It is read again tomorrow."
      : state.waiting === "busy" ? "The AI could not read the page just now. It is tried again next hour."
      : `${found.length} ${found.length === 1 ? "vacancy" : "vacancies"} in our tracks.${seen}` +
        (linkedin ? " The page sends applicants to LinkedIn." : ""),
  };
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
  const rows = (await db.prepare("SELECT id, name, website, careers_url FROM companies WHERE status<>'not-employer'").all()).results;
  const bad = (url) => { try { return notEmployer.test(new URL(url).hostname) || isCourseSite(url); } catch { return false; } };
  let dropped = 0;
  for (const row of rows.filter((r) => bad(r.website) || (r.careers_url && bad(r.careers_url)) || recruiterCompany.test(r.name || ""))) {
    await db.prepare("UPDATE companies SET status='not-employer', next_check_at=? WHERE id=?").bind(now + 3650 * DAY, row.id).run();
    dropped++;
  }
  return dropped;
}

export async function checkCompanies(db, env, { limit = 40, now = Date.now() } = {}) {
  const dropped = await dropNonEmployers(db, now);
  const due = (await db.prepare("SELECT * FROM companies WHERE next_check_at<=? ORDER BY next_check_at ASC LIMIT ?")
    .bind(now, limit).all()).results;
  const counts = { dropped, checked: 0, unchanged: 0, jobs: 0, published: 0, held: 0, blocked: 0, aiReads: 0, waiting: 0,
    errors: 0, pagesRead: 0, old: 0, leadsAbsorbed: 0 };
  const spend = async (kind, query) => {
    const ticket = await spendSearch(db, env, kind, query, { now });
    if (ticket.ok) counts.aiReads++;
    return ticket.ok;
  };
  for (const company of due) {
    const saved = JSON.parse(company.payload || "{}");
    let result;
    try {
      result = await readCareers(company, env, spend, now);
    } catch (error) {
      result = { status: error instanceof BlockedError ? "blocked" : "error", postings: [], note: error.message };
    }
    counts.checked++;
    const pageName = result.name || company.name;
    // When the website gives no usable name, the employer its own postings name is better.
    const name = poorName(pageName)
      ? (result.postings || []).map((p) => String(p.hiringOrganization?.name || "").trim()).find((n) => n && !poorName(n)) || pageName
      : pageName;
    if (result.unchanged) {
      // Same page as at the last full read: nothing new to read.
      counts.unchanged++;
      const { linkedin: _, ...rest } = saved;
      await db.prepare(`UPDATE companies SET name=?,checked_at=?,next_check_at=?,
        payload=json_set(?,'$.agentReadAt',json_extract(payload,'$.agentReadAt')) WHERE id=?`)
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
    for (const { posting: found, page, url } of result.postings) {
      let posting = found;
      if (postedTooLongAgo({ postedDate: posting.datePosted }, env, now)) {
        counts.old++;
        mark(url, posting, old(posting), "muted");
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
      let job = await officialJob(page, posting, name, env, page.url, url);
      job = { ...job, careerUrl: company.website, foundBy: "company-finder",
        research: { checkedAt: Date.now(), outcome: verdict.outcome, evidenceUrl: page.url,
          evidenceText: verdict.evidenceText, note: verdict.unclear || null } };
      if (env.FIRSTROLE_AUTO_APPROVE_OFFICIAL === "1" && job.eligibleForApproval) {
        job = { ...job, staffReviewed: true, reviewedBy: "auto-official-policy" };
        job = { ...job, ...assess(job) };
      }
      const existing = await db.prepare("SELECT status, payload FROM jobs WHERE id=?").bind(job.id).first();
      // A staff full-time confirmation stays while the evidence is the same.
      if (existing && existing.status !== "verified") {
        const kept = keepFullTime(JSON.parse(existing.payload), job);
        if (kept.fullTimeConfirmed) job = { ...kept, ...assess(kept) };
      }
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
      else counts.held++;
    }
    counts.jobs += jobs;
    if (result.status === "error") counts.errors++;
    for (const entry of log)
      if (!entry.result) Object.assign(entry, { result: "Not one of our tracks", tone: "muted" });
    const earlier = saved.log || [];
    await db.prepare(`UPDATE companies SET name=?,status=?,careers_url=COALESCE(?,careers_url),checked_at=?,next_check_at=?,
      payload=json_set(?,'$.agentReadAt',json_extract(payload,'$.agentReadAt')) WHERE id=?`)
      .bind(name, result.status, result.careersUrl || null, Date.now(), now + (result.nextCheckIn ?? RECHECK[result.status] ?? DAY),
        JSON.stringify({ ...result.keep, jobs, note: result.note || null, log: [...log, ...earlier].slice(0, LOG_SIZE) }),
        company.id).run();
  }
  return counts;
}

export async function companyStats(db) {
  return (await db.prepare("SELECT status, COUNT(*) AS n FROM companies GROUP BY status").bind().all()).results
    .reduce((all, row) => ({ ...all, [row.status]: row.n }), {});
}
