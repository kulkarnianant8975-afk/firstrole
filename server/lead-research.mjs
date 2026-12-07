// The research agent. A job alert or search result usually carries only a title,
// a company and a city. For each such lead the agent searches the web, reads the
// structured JobPosting data on the pages it finds, and then:
//   - rejects the lead when any matching description asks for experience,
//   - publishes it as official when the posting sits on the employer's own site,
//   - otherwise keeps it for staff with the evidence it found.
// Rejecting never exposes a wrong job, so any matching copy may reject; only the
// employer's own page may publish.
import { plain, assess, validHTTPS, experienceConflict, leadExclusion } from "./policy.mjs";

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
    .filter((value) => value >= 1);
  return found.length ? Math.max(...found) : 0;
}
import { jobObjects, officialHTMLJob } from "./lead-intake.mjs";
import { isCourseSite } from "./providers.mjs";
import { recordSource } from "./collection.mjs";
import { spendSearch } from "./search-budget.mjs";

const RETRY_MS = 7 * 24 * 60 * 60 * 1000;
const FRESH_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_PAGES = 4;
const MAX_BYTES = 3_000_000;
// Sites the agent cannot read or that hold no description of their own.
const unreadable =
  /(?:^|\.)(?:linkedin\.com|naukri\.com|indeed\.com|glassdoor\.[a-z.]+|foundit\.in|ambitionbox\.com|facebook\.com|instagram\.com|x\.com|twitter\.com|youtube\.com)$/i;
const workdayHost = /\.myworkdayjobs\.com$/i;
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

// Follows up to four redirects, checking every hop is a public HTTPS address.
async function readPage(url) {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    if (!validHTTPS(current)) throw new Error("Unsafe or invalid page address.");
    const response = await fetch(current, {
      redirect: "manual",
      headers: { "User-Agent": "FirstRoleBot/1.0 (+https://firstrole.pioneersdma.in)", Accept: "text/html" },
      signal: AbortSignal.timeout(12000),
    });
    if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
      current = new URL(response.headers.get("location"), current).href;
      continue;
    }
    if (!response.ok) throw new Error(`Page returned HTTP ${response.status}.`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let html = "", size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) {
        await reader.cancel();
        break;
      }
      html += decoder.decode(value, { stream: true });
    }
    return { url: current, html };
  }
  throw new Error("Too many redirects.");
}

async function search(query, key) {
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.search = new URLSearchParams({ q: query, count: "10", country: "IN" });
  const response = await fetch(url, {
    headers: { "X-Subscription-Token": key, Accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Search returned HTTP ${response.status}.`);
  return (await response.json()).web?.results || [];
}

function postingText(posting) {
  const experience = posting.experienceRequirements;
  const months = experience?.monthsOfExperience;
  return plain(String(posting.description || "") +
    (typeof experience === "string" ? " Experience requirements: " + experience
      : Number(months) > 0 ? " Required experience: " + months + " months." : ""));
}

function evidenceSentence(text) {
  const sentence = text.split(/(?<=[.!?•])\s+/).find((part) => /\b(?:years?|yrs?|experience|fresher|graduate)\b/i.test(part));
  return (sentence || text).slice(0, 280);
}

const knownCompany = (company) => company && company !== "Employer to confirm";

// Reads the given pages until one settles the lead. A rejection or an official
// posting settles it; a copy is remembered in state and the search goes on.
async function examine(lead, addresses, state) {
  for (const address of addresses) {
    if (state.read.has(address) || state.read.size >= MAX_PAGES) continue;
    state.read.add(address);
    let page;
    try {
      page = await readPage(address);
    } catch {
      continue;
    }
    const posting = jobObjects(page.html).find((item) =>
      typeof item.title === "string" && titlesMatch(lead.title, item.title) &&
      (!knownCompany(lead.company) || sameOrganisation(item, lead.company)));
    if (!posting) continue;
    const text = postingText(posting);
    const host = new URL(page.url).hostname.replace(/^www\./, "");
    const asked = requiredYears(text);
    if (seniorTitle.test(posting.title) || asked)
      return { outcome: "rejected", evidenceUrl: page.url, evidenceText: evidenceSentence(text),
        reason: `The agent read the full job description on ${host}: ` +
          (asked ? `it asks for ${asked}+ years of experience.` : "the full title is a senior role.") };
    const unclear = experienceConflict(text);
    if (unclear) {
      state.copy ??= { evidenceUrl: page.url, evidenceText: evidenceSentence(text), host, unclear };
      continue;
    }
    const company = knownCompany(lead.company) ? lead.company : posting.hiringOrganization?.name;
    if (company && isEmployerPage(page.url, company)) {
      const again = jobObjects((await readPage(page.url)).html)
        .find((item) => item.title === posting.title);
      const job = await officialHTMLJob(
        { company, careerUrl: new URL(page.url).origin + "/" },
        page.url, posting, Boolean(again) && JSON.stringify(again) === JSON.stringify(posting),
      );
      return { outcome: "official", evidenceUrl: page.url, evidenceText: evidenceSentence(text),
        job: { ...job, provider: "official-page", discoveryUrl: lead.discoveryUrl } };
    }
    state.copy ??= { evidenceUrl: page.url, evidenceText: evidenceSentence(text), host };
  }
  return null;
}

const readable = (url) => validHTTPS(url) && !isCourseSite(url) && !unreadable.test(new URL(url).hostname);

// spend(query) reserves a paid search and returns false when the budget is used up.
export async function researchLead(lead, env, spend = async () => true) {
  const state = { copy: null, read: new Set() };
  // The page the lead came from costs nothing to read and often settles it.
  if (readable(lead.discoveryUrl)) {
    const settled = await examine(lead, [lead.discoveryUrl], state);
    if (settled) return { ...settled, searched: false };
  }
  const city = String(lead.location || "").split(/[,|/]/)[0].replace(/\b(?:division|area|city|greater)\b/gi, "").trim();
  const query = [`"${cleanTitle(lead.title)}"`, knownCompany(lead.company) ? lead.company : "", city].filter(Boolean).join(" ");
  if (!(await spend(query))) return { outcome: "deferred", query };
  const results = await search(query, env.BRAVE_SEARCH_API_KEY);
  const settled = await examine(lead, results.map((result) => result.url).filter(readable), state);
  if (settled) return { ...settled, query, searched: true };
  const { copy } = state;
  return copy
    ? { outcome: "needs-staff", query, searched: true, evidenceUrl: copy.evidenceUrl, evidenceText: copy.evidenceText,
      reason: copy.unclear
        ? `The description on ${copy.host} needs a person to read it: ${copy.unclear}`
        : `A copy of this job on ${copy.host} shows no experience requirement. Check the original before publishing.` }
    : { outcome: "not-found", query, searched: true,
      reason: "The agent could not find this job's full description. Check it by hand." };
}

// Recheck for a job the agent found on an employer page that is not a configured source.
export async function recheckOfficialPage(old) {
  const first = jobObjects((await readPage(old.officialUrl)).html).find((item) => item.title === old.title);
  if (!first) throw new Error("This vacancy is no longer on the employer's page.");
  const second = jobObjects((await readPage(old.officialUrl)).html).find((item) => item.title === old.title);
  const job = await officialHTMLJob({ company: old.company, careerUrl: old.careerUrl }, old.officialUrl, second || first,
    Boolean(second) && JSON.stringify(first) === JSON.stringify(second));
  return { ...job, provider: "official-page", discoveryUrl: old.discoveryUrl };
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

export async function researchLeads(db, env, { concurrency = 4, maxGroups = 300, now = Date.now() } = {}) {
  if (!env.BRAVE_SEARCH_API_KEY) return { skipped: true };
  const rows = (await db.prepare(`SELECT * FROM jobs WHERE status='review' AND json_extract(payload,'$.official')=0
    AND json_extract(payload,'$.discoveryUrl') LIKE 'https://%' ORDER BY checked_at DESC LIMIT 1500`).bind().all()).results;
  const groups = new Map();
  for (const row of rows) {
    const lead = JSON.parse(row.payload);
    if (lead.reviewTier === "staff-checked" || leadExclusion(lead)) continue;
    if (lead.research && now - lead.research.checkedAt <= RETRY_MS) continue;
    // Alerts older than two weeks have usually closed; they are not worth a search.
    if (!Number.isFinite(lead.checkedAt) || now - lead.checkedAt > FRESH_MS) continue;
    const key = groupKey(lead);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ row, lead });
  }
  const queue = [...groups.values()].slice(0, maxGroups);
  const counts = { researched: 0, rejected: 0, published: 0, official: 0, needsStaff: 0, notFound: 0,
    errors: 0, searches: 0, freeReads: 0, deferred: 0 };
  let budgetUsed = false;
  const spend = async (query) => {
    if (budgetUsed) return false;
    const ticket = await spendSearch(db, env, "research", query, { now });
    if (!ticket.ok) budgetUsed = true;
    else counts.searches++;
    return ticket.ok;
  };

  async function settle(group) {
    const [{ lead: first }] = group;
    let found;
    try {
      found = await researchLead(first, env, spend);
    } catch (error) {
      found = { outcome: "error", reason: "Research failed: " + error.message };
      counts.errors++;
    }
    // Over budget: leave the leads untouched so tomorrow's budget picks them up.
    if (found.outcome === "deferred") {
      counts.deferred += group.length;
      return;
    }
    if (found.searched === false) counts.freeReads++;
    counts.researched += group.length;
    const research = {
      checkedAt: Date.now(), outcome: found.outcome, query: found.query,
      evidenceUrl: found.evidenceUrl, evidenceText: found.evidenceText, note: found.reason,
    };
    if (found.outcome === "official") {
      let job = { ...found.job, research };
      if (env.FIRSTROLE_AUTO_APPROVE_OFFICIAL === "1" && job.eligibleForApproval) {
        job = { ...job, staffReviewed: true, reviewedBy: "auto-official-policy" };
        job = { ...job, ...assess(job) };
      }
      const existing = await db.prepare("SELECT status FROM jobs WHERE id=?").bind(job.id).first();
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

  // Pages and searches are network waits, so a few leads run side by side.
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (queue.length && !budgetUsed) await settle(queue.shift());
  }));
  counts.waiting = queue.reduce((total, group) => total + group.length, 0) + counts.deferred;
  return counts;
}
