// The research agent. A job alert or search result usually carries only a title,
// a company and a city. For each such lead the agent searches the web, reads the
// pages it finds (structured JobPosting data first, AI reading when a page has
// none), and then:
//   - rejects the lead when any matching description asks for experience,
//   - publishes it as official when the posting sits on the employer's own site,
//   - otherwise keeps it for staff with the evidence it found.
// Rejecting never exposes a wrong job, so any matching copy may reject; only the
// employer's own page may publish.
import { plain, postingDates, assess, keepFullTime, validHTTPS, experienceConflict, leadExclusion, leadTooOld, postedTooLongAgo, newJobDays, paymentDemand, levelledTitle,
  linkedInJobUrl, relativePosted, indiaDateDaysAgo, judged } from "./policy.mjs";

// The policy's experience rules hold anything unclear for a person ("6 months
// training", "internship experience mandatory"). The agent rejects on its own only
// when a description plainly asks for a year or more.
const years = String.raw`(\d+(?:\.\d+)?)\s*(?:\+|plus)?\s*(?:(?:-|–|—|to)\s*\d+(?:\.\d+)?\s*)?(?:years?|yrs?)\b`;
const yearsBeforeExperience = new RegExp(years + String.raw`[^.]{0,40}\bexperience`, "gi");
const experienceBeforeYears = new RegExp(String.raw`\bexperience\b[^.\d]{0,25}` + years, "gi");
export function requiredYears(text = "") {
  const t = text.replace(/\b0\s*(?:[-–—]|to)\s*1\s*(?:years?|yrs?)\b/gi, " ");
  const found = [...t.matchAll(yearsBeforeExperience), ...t.matchAll(experienceBeforeYears)]
    .map((match) => Number(match[1]))
    // "Citi has more than 200 years of experience" is the company's history.
    .filter((value) => value >= 1 && value <= 30);
  return found.length ? Math.max(...found) : 0;
}
import { jobObjects, officialHTMLJob } from "./lead-intake.mjs";
import { isCourseSite } from "./providers.mjs";
import { recordSource } from "./collection.mjs";
import { spendSearch } from "./search-budget.mjs";
import { readPublicPage } from "./page-reader.mjs";
import { aiAvailable, extractJobs } from "./ai-reader.mjs";
import { SearchDown, searchRefused, markSearchDown, searchDown, searchWorking } from "./search-status.mjs";

const RETRY_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PAGES = 4;
// Sites the agent cannot read or that hold no description of their own.
const unreadable =
  /(?:^|\.)(?:linkedin\.com|naukri\.com|indeed\.com|glassdoor\.[a-z.]+|foundit\.in|ambitionbox\.com|facebook\.com|instagram\.com|x\.com|twitter\.com|youtube\.com)$/i;
const workdayHost = /\.myworkdayjobs\.com$/i;
// Hiring systems that give each company its own address: softmason.keka.com.
const accountHost = /\.(?:keka\.com|zohorecruit\.(?:com|in|eu)|darwinbox\.in|freshteam\.com|recruitee\.com|bamboohr\.com|teamtailor\.com|breezy\.hr)$/i;
const pathBoardHost =
  /^(?:boards\.greenhouse\.io|job-boards\.greenhouse\.io|jobs\.lever\.co|jobs\.ashbyhq\.com|apply\.workable\.com|jobs\.smartrecruiters\.com|careers\.smartrecruiters\.com)$/i;
const genericWords = new Set([
  "india", "group", "inc", "ltd", "limited", "private", "pvt", "the", "and", "services", "service",
  "technologies", "technology", "solutions", "global", "software", "systems", "labs", "company",
  "corporation", "corp", "international", "consulting", "digital", "data", "for", "center", "centre",
]);
const seniorTitle = /\b(?:senior|sr\.?|lead|principal|manager|staff|architect|director|head)\b/i;

const words = (value = "") =>
  String(value).toLowerCase().replace(/&/g, " ").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);

export function companyTokens(name = "") {
  const all = words(name);
  const tokens = all.filter((word) => word.length >= 3 && !genericWords.has(word));
  const joined = all.filter((word) => !["india", "inc", "ltd", "limited", "pvt", "private", "the"].includes(word)).join("");
  return [...new Set([...tokens, ...(joined.length >= 4 ? [joined] : [])])];
}

// True when the URL belongs to the employer: its own domain, or its account on a
// hiring system (Workday subdomain, Greenhouse/Lever/Ashby/Workable board path).
export function isEmployerPage(url, company) {
  const tokens = companyTokens(company);
  if (!tokens.length) return false;
  const { hostname, pathname } = new URL(url);
  const labels = hostname.toLowerCase().split(".");
  if (workdayHost.test(hostname)) return tokens.includes(labels[0]);
  if (accountHost.test(hostname))
    return tokens.some((token) => labels[0] === token || (token.length >= 4 && labels[0].startsWith(token)));
  if (pathBoardHost.test(hostname)) {
    const board = pathname.split("/").filter(Boolean)[0]?.toLowerCase() || "";
    return tokens.some((token) => board === token || board.startsWith(token));
  }
  const site = labels.length > 2 && ["co", "com", "org", "net", "ac", "gov"].includes(labels.at(-2))
    ? labels.at(-3)
    : labels.at(-2);
  return tokens.some((token) => site === token || (token.length >= 4 && site.startsWith(token)));
}

function sameOrganisation(posting, company) {
  const name = posting.hiringOrganization?.name || posting.hiringOrganization?.alternateName;
  if (!name) return true;
  const expected = companyTokens(company);
  return companyTokens(name).some((token) => expected.includes(token));
}

// Sites add their name or the company to titles ("Data Scientist - Weekday AI",
// "Python Developer at Kipplo | Jobfound"), so the shorter title must be almost
// fully contained in the longer one, without the longer one being a different job.
export function titlesMatch(a, b) {
  const x = new Set(words(cleanTitle(a))), y = new Set(words(cleanTitle(b)));
  if (!x.size || !y.size) return false;
  const shared = [...x].filter((word) => y.has(word)).length;
  return shared / Math.min(x.size, y.size) >= 0.8 && shared / new Set([...x, ...y]).size >= 0.4;
}

export function cleanTitle(title = "") {
  return String(title)
    .split(/\s+[|]\s+/)[0]
    .replace(/\s+at\s+[^(]+(?:\([^)]*\))?$/i, "")
    .replace(/[🔥⭐✅]/gu, "")
    .trim();
}

const readPage = (url, env = {}) => readPublicPage(url, env);

async function search(query, key) {
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.search = new URLSearchParams({ q: query, count: "10", country: "IN" });
  const response = await fetch(url, {
    headers: { "X-Subscription-Token": key, Accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  });
  if (searchRefused(response.status)) throw markSearchDown(response.status);
  if (!response.ok) throw new Error(`Search returned HTTP ${response.status}.`);
  searchWorking();
  return (await response.json()).web?.results || [];
}

export function postingText(posting) {
  const experience = posting.experienceRequirements;
  const months = experience?.monthsOfExperience;
  return plain(String(posting.description || "") +
    (typeof experience === "string" ? " Experience requirements: " + experience
      : Number(months) > 0 ? " Required experience: " + months + " months." : ""));
}

export function evidenceSentence(text) {
  const sentence = text.split(/(?<=[.!?•])\s+/).find((part) => /\b(?:years?|yrs?|experience|fresher|graduate)\b/i.test(part));
  return (sentence || text).slice(0, 280);
}

const knownCompany = (company) => company && company !== "Employer to confirm";

// Decides one posting read from a page. Only a plain year requirement or a senior
// title rejects; anything unclear goes to a person; only the employer's own page
// can make an official job.
export function judgePosting(posting, pageUrl, company) {
  const text = postingText(posting);
  const host = new URL(pageUrl).hostname.replace(/^www\./, "");
  const evidenceText = evidenceSentence(posting.experienceQuote || text);
  const demand = paymentDemand(text);
  if (demand) return { outcome: "rejected", evidenceUrl: pageUrl, evidenceText, reason: `The agent read the job on ${host}: ${demand}` };
  const asked = requiredYears(text);
  if (seniorTitle.test(posting.title) || levelledTitle.test(posting.title) || asked)
    return { outcome: "rejected", evidenceUrl: pageUrl, evidenceText,
      reason: `The agent read the full job description on ${host}: ` +
        (asked ? `it asks for ${asked}+ years of experience.` : "the full title is a senior role.") };
  const unclear = experienceConflict(text);
  if (unclear) return { outcome: "unclear", evidenceUrl: pageUrl, evidenceText, host, unclear };
  if (company && isEmployerPage(pageUrl, company)) return { outcome: "employer", evidenceUrl: pageUrl, evidenceText, host };
  return { outcome: "copy", evidenceUrl: pageUrl, evidenceText, host };
}

// A JobPosting-shaped record built from text the AI copied off the page.
export function aiPosting(job) {
  const quote = job.experienceQuote && !job.excerpt.includes(job.experienceQuote) ? " " + job.experienceQuote : "";
  return {
    "@type": "JobPosting",
    title: job.title,
    description: job.excerpt + quote,
    ...(job.company ? { hiringOrganization: { name: job.company } } : {}),
    ...(job.location ? { jobLocation: { address: job.location } } : {}),
    ...(job.employmentType ? { employmentType: job.employmentType } : {}),
    experienceQuote: job.experienceQuote,
    ...(job.url ? { url: job.url } : {}),
    readBy: "ai",
  };
}

// Words only: a passage copied from a page matches even when bullets, quotes or
// line breaks came out differently.
export const squash = (text) => String(text).toLowerCase().replace(/&amp;/g, "&").replace(/[^a-z0-9]+/g, " ").trim();

// Reads an employer page a second time and builds the official job. Structured
// data must be identical; AI-read text must still be on the page.
// jobUrl names the vacancy when one page lists several ("careers#python-developer");
// it is still read at page.url. rereads (a Map) keeps the second read of a page for
// the caller's whole run: a page listing 500 vacancies is read twice, not 501 times.
export async function officialJob(page, posting, company, env, discoveryUrl, jobUrl = page.url, rereads = null) {
  let second = rereads?.get(page.url);
  if (!second) {
    second = readPage(page.url, env);
    // A failed read is kept too, so it is not tried again for every vacancy on the page.
    second.catch(() => {});
    rereads?.set(page.url, second);
  }
  const again = await second;
  const text = plain(again.html);
  // Structured data: the same posting, whole, must be on the page again (a list
  // can give one title in several cities, so the title alone does not pick it).
  const same = JSON.stringify(posting);
  const verified = posting.readBy === "ai"
    ? squash(text).includes(squash(posting.description.slice(0, 600)))
    : jobObjects(again.html).some((item) => JSON.stringify(item) === same);
  let job = await officialHTMLJob({ company, careerUrl: new URL(page.url).origin + "/" }, jobUrl, posting, verified);
  // The AI copies the description, not the page's "Date opened" line: take the
  // posted date from the page when it gives exactly one.
  if (!job.postedDate) {
    const dates = postingDates(text);
    if (dates.postedDate && !dates.dateConflict) job = { ...job, postedDate: dates.postedDate, postedDateFrom: "page" };
    // A page for this one vacancy that says only "Posted 3 weeks ago" gives its age.
    // A list page gives each vacancy's age in the vacancy's own text instead.
    const ago = !dates.postedDate && !dates.dateConflict && jobUrl.split("#")[0] === page.url.split("#")[0] && !jobUrl.includes("#")
      ? relativePosted(text) : null;
    if (ago && !ago.conflict) job = { ...job, postedDate: indiaDateDaysAgo(ago.days), postedDateFrom: "relative" };
  }
  return { ...job, provider: "official-page", discoveryUrl, sourcePosting: posting,
    ...(posting.readBy === "ai" ? { readBy: "ai" } : {}) };
}

// Asks the AI to read a page that has no structured data, within the daily AI budget.
export async function aiPostings(page, env, hint, spend) {
  if (!aiAvailable(env) || !(await spend("ai", page.url))) return [];
  try {
    return (await extractJobs(page, env, { hint })).jobs.map(aiPosting);
  } catch {
    return [];
  }
}

// Reads the given pages until one settles the lead. A rejection or an official
// posting settles it; a copy is remembered in state and the search goes on.
async function examine(lead, addresses, state) {
  const { env } = state;
  for (const address of addresses) {
    if (state.read.has(address) || state.read.size >= MAX_PAGES) continue;
    state.read.add(address);
    let page;
    try {
      page = await readPage(address, env);
    } catch {
      continue;
    }
    const matches = (item) => typeof item.title === "string" && titlesMatch(lead.title, item.title) &&
      (!knownCompany(lead.company) || sameOrganisation(item, lead.company));
    let posting = jobObjects(page.html).find(matches);
    // No structured data: let the AI read the page, but only if it mentions this job.
    if (!posting && squash(plain(page.html)).includes(squash(cleanTitle(lead.title))))
      posting = (await aiPostings(page, env, `${cleanTitle(lead.title)} at ${lead.company}`, state.spend)).find(matches);
    if (!posting) continue;
    const company = knownCompany(lead.company) ? lead.company : posting.hiringOrganization?.name;
    const verdict = judgePosting(posting, page.url, company);
    if (verdict.outcome === "rejected") return verdict;
    if (verdict.outcome === "employer")
      return { outcome: "official", evidenceUrl: page.url, evidenceText: verdict.evidenceText,
        job: await officialJob(page, posting, company, env, lead.discoveryUrl) };
    state.copy ??= verdict;
  }
  return null;
}

const readable = (url) => validHTTPS(url) && !isCourseSite(url) && !unreadable.test(new URL(url).hostname);

// spend(kind, query) reserves a paid search or AI read and returns false when that
// budget is used up.
export async function researchLead(lead, env, spend = async () => true) {
  const state = { copy: null, read: new Set(), env, spend };
  // The page the lead came from costs nothing to read and often settles it.
  if (readable(lead.discoveryUrl)) {
    const settled = await examine(lead, [lead.discoveryUrl], state);
    if (settled) return { ...settled, searched: false };
  }
  const city = String(lead.location || "").split(/[,|/]/)[0].replace(/\b(?:division|area|city|greater)\b/gi, "").trim();
  const query = [`"${cleanTitle(lead.title)}"`, knownCompany(lead.company) ? lead.company : "", city].filter(Boolean).join(" ");
  if (!(await spend("research", query))) return { outcome: "deferred", query };
  const results = await search(query, env.BRAVE_SEARCH_API_KEY);
  // The company's own website, when the search shows it, is kept so the company
  // finder can read its careers page every day for free.
  const employerSites = knownCompany(lead.company) ? results.map((result) => result.url).filter((url) =>
    readable(url) && isEmployerPage(url, lead.company) &&
    !workdayHost.test(new URL(url).hostname) && !pathBoardHost.test(new URL(url).hostname)) : [];
  const settled = await examine(lead, results.map((result) => result.url).filter(readable), state);
  if (settled) return { ...settled, query, searched: true, employerSites };
  const { copy } = state;
  return copy
    ? { outcome: "needs-staff", query, searched: true, employerSites, evidenceUrl: copy.evidenceUrl, evidenceText: copy.evidenceText,
      reason: copy.unclear
        ? `The description on ${copy.host} needs a person to read it: ${copy.unclear}`
        : `A copy of this job on ${copy.host} shows no experience requirement. Check the original before publishing.` }
    : { outcome: "not-found", query, searched: true, employerSites,
      reason: "The agent could not find this job's full description. Check it by hand." };
}

// Recheck for a job found on an employer page that is not a configured source.
export async function recheckOfficialPage(old, env = {}) {
  const page = await readPage(old.officialUrl, env);
  const stored = old.sourcePosting;
  const posting = stored?.readBy === "ai"
    ? (squash(plain(page.html)).includes(squash(stored.description.slice(0, 600))) ? stored : null)
    : jobObjects(page.html).find((item) => item.title === old.title);
  if (!posting) throw new Error("This vacancy is no longer on the employer's page.");
  // The job keeps its address (and so its id) even when the page redirects.
  return officialJob(page, posting, old.company, env, old.discoveryUrl, old.officialUrl);
}

async function replacePayload(db, id, previousPayload, job) {
  const result = await db.prepare("UPDATE jobs SET status=?,checked_at=?,payload=? WHERE id=? AND payload=?")
    .bind(job.status, job.checkedAt, JSON.stringify(job), id, previousPayload).run();
  return Boolean(result.meta.changes);
}

// Leads for the same job at the same company are researched once.
function groupKey(lead) {
  return knownCompany(lead.company)
    ? words(cleanTitle(lead.title)).join(" ") + "@" + words(lead.company).join(" ")
    : lead.discoveryUrl;
}

// Titles that say outright the role is for freshers. The daily search budget is far
// smaller than the number of leads, so these are checked first.
const fresherTitle = /\b(?:fresher|freshers|graduate|grad|trainee|intern|internship|entry[\s-]?level|junior|jr\.?|apprentice|campus|0\s*-\s*[12]\s*(?:years?|yrs?))\b/i;

function priority(group) {
  const [{ lead }] = group;
  return (fresherTitle.test(lead.title) ? 4 : 0) + (seniorTitle.test(lead.title) ? -4 : 0) +
    (knownCompany(lead.company) ? 1 : 0) + Math.min(group.length - 1, 3);
}

// Leads waiting for the agent, in the order it will check them: fresher titles
// first, then jobs seen in several alerts, newest first within each.
export async function researchQueue(db, now = Date.now(), env = {}) {
  const rows = (await db.prepare(`SELECT * FROM jobs WHERE status='review' AND json_extract(payload,'$.official')=0
    AND json_extract(payload,'$.discoveryUrl') LIKE 'https://%' ORDER BY checked_at DESC LIMIT 1500`).bind().all()).results;
  const groups = new Map();
  for (const row of rows) {
    const lead = JSON.parse(row.payload);
    if (lead.reviewTier === "staff-checked" || leadExclusion(lead)) continue;
    if (lead.research && now - lead.research.checkedAt <= RETRY_MS) continue;
    // Only recently posted openings are worth a search.
    if (!Number.isFinite(lead.checkedAt) || leadTooOld(lead, env, now)) continue;
    const key = groupKey(lead);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ row, lead });
  }
  return [...groups.values()]
    .map((group, order) => ({ group, order, score: priority(group) }))
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .map(({ group }) => group);
}

// onEmployerSite(company, url) hears of each company website the searches show.
// employerCheck(job) marks a job found on an employer's page with its company and
// with whether that company is a confirmed employer. Without one the job is held:
// a page a search turned up is not trusted on its own.
export async function researchLeads(db, env, { concurrency = 4, maxGroups = 300, now = Date.now(), onEmployerSite, employerCheck } = {}) {
  if (!env.BRAVE_SEARCH_API_KEY) return { skipped: true };
  const queue = (await researchQueue(db, now, env)).slice(0, maxGroups);
  const counts = { researched: 0, rejected: 0, published: 0, official: 0, needsStaff: 0, notFound: 0,
    errors: 0, searches: 0, aiReads: 0, freeReads: 0, deferred: 0, linkedinRoute: 0 };
  // Companies whose own careers page sends applicants to LinkedIn (found by the
  // company finder). Their LinkedIn jobs are on no other site, so no search is spent.
  const routes = (await db.prepare(`SELECT website, payload FROM companies
    WHERE json_extract(payload,'$.linkedin.page') IS NOT NULL`).bind().all()).results
    .map((row) => ({ website: row.website, ...JSON.parse(row.payload).linkedin }));
  const routeFor = (lead) => knownCompany(lead.company) && linkedInJobUrl(lead.discoveryUrl)
    ? routes.find((route) => isEmployerPage(route.website, lead.company)) : null;
  // While the search service refuses us, only leads that need no search are settled.
  let budgetUsed = Boolean(searchDown(now));
  let refused = searchDown(now)?.reason || null;
  const spend = async (kind, query) => {
    if (kind === "research" && budgetUsed) return false;
    const ticket = await spendSearch(db, env, kind, query, { now });
    if (kind !== "research") {
      if (ticket.ok) counts.aiReads++;
      return ticket.ok;
    }
    if (!ticket.ok) budgetUsed = true;
    else counts.searches++;
    return ticket.ok;
  };

  async function settle(group) {
    const [{ lead: first }] = group;
    let found;
    const route = routeFor(first);
    if (route) {
      counts.linkedinRoute += group.length;
      found = { outcome: "not-found", companyCareersUrl: route.page,
        reason: `${first.company}'s own careers page (${new URL(route.page).hostname.replace(/^www\./, "")}) sends applicants ` +
          "to LinkedIn, so this job is only on LinkedIn. Open it there; if freshers can apply, approve it with " +
          "\"The company takes applications through LinkedIn\"." };
    } else try {
      found = await researchLead(first, env, spend);
    } catch (error) {
      // The search service refusing us is not this lead's fault: it waits untouched.
      if (error instanceof SearchDown) {
        budgetUsed = true;
        refused = error.message;
        found = { outcome: "deferred" };
      } else {
        found = { outcome: "error", reason: "Research failed: " + error.message };
        counts.errors++;
      }
    }
    // Over budget: leave the leads untouched so tomorrow's budget picks them up.
    if (found.outcome === "deferred") {
      counts.deferred += group.length;
      return;
    }
    // An official page posted before the window is not a new opening.
    if (found.outcome === "official" && postedTooLongAgo(found.job, env))
      found = { ...found, outcome: "rejected",
        reason: `The employer's page says it was posted on ${found.job.postedDate}, more than ${newJobDays(env)} days ago.` };
    if (found.searched === false) counts.freeReads++;
    for (const url of found.employerSites || []) onEmployerSite?.(first.company, url);
    counts.researched += group.length;
    const research = {
      checkedAt: Date.now(), outcome: found.outcome, query: found.query,
      evidenceUrl: found.evidenceUrl, evidenceText: found.evidenceText, note: found.reason,
      companyCareersUrl: found.companyCareersUrl,
    };
    if (found.outcome === "official") {
      let job = { ...found.job, research };
      job = judged(employerCheck ? await employerCheck(job) : { ...job, employerUnconfirmed: true });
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
      if (existing?.status !== "verified")
        await db.prepare(`INSERT INTO jobs (id,status,checked_at,payload) VALUES (?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET status=excluded.status,checked_at=excluded.checked_at,payload=excluded.payload`)
          .bind(job.id, job.status, job.checkedAt, JSON.stringify(job)).run();
      await recordSource(db, job.id, job.officialUrl, "official");
      for (const { row, lead } of group) {
        await recordSource(db, job.id, lead.discoveryUrl, lead.sourceKind || "indexed-web");
        await db.prepare("DELETE FROM jobs WHERE id=? AND payload=?").bind(row.id, row.payload).run();
      }
      counts.official += group.length;
      if (job.status === "verified") counts.published++;
      return;
    }
    for (const { row, lead } of group) {
      const updated = found.outcome === "rejected"
        ? { ...lead, research, status: "rejected", reason: found.reason }
        : { ...lead, research };
      await replacePayload(db, row.id, row.payload, updated);
    }
    if (found.outcome === "rejected") counts.rejected += group.length;
    else if (found.outcome === "needs-staff") counts.needsStaff += group.length;
    else if (found.outcome === "not-found") counts.notFound += group.length;
  }

  // Pages and searches are network waits, so a few leads run side by side. Once the
  // day's searches are used up, only leads that need no search are settled.
  let skipped = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (queue.length) {
      const group = queue.shift();
      if (budgetUsed && !routeFor(group[0].lead)) skipped += group.length;
      else await settle(group);
    }
  }));
  counts.waiting = skipped + counts.deferred;
  return refused ? { ...counts, searchDown: refused } : counts;
}
