// Hiring systems that give every company its own address (softmason.keka.com,
// metizsoft.zohorecruit.com). Most small and mid-size Indian IT companies post
// their vacancies on one of these, and Keka publishes each company's list as
// data: one plain request gives every vacancy with its experience range, place,
// job type and the day it was published. No browser and no AI are needed, so
// thousands of companies can be read every day.
// Every request honours robots.txt, names the bot honestly, is paced per system,
// and stops for a while when a system answers "slow down" (HTTP 429).
import { plain, roleFor, assess, digest, experienceRange } from "./policy.mjs";
import { allowedByRobots, BOT_AGENT, BlockedError } from "./page-reader.mjs";

const HOUR = 60 * 60 * 1000;
// Sub-domains that belong to the system itself, never to a customer.
const reserved = new Set(["www", "app", "api", "cdn", "help", "support", "docs", "login", "accounts", "blog", "status", "mail"]);
const SYSTEMS = {
  keka: { host: /^([a-z0-9][a-z0-9-]*)\.keka\.com$/i, careers: (tenant) => `https://${tenant}.keka.com/careers`, gap: 1500 },
  zoho: { host: /^([a-z0-9][a-z0-9-]*)\.zohorecruit\.(com|in|eu)$/i,
    careers: (tenant, tld) => `https://${tenant}.zohorecruit.${tld}/jobs/Careers`, gap: 2500 },
};

// The company account an address belongs to: { system, tenant, careersUrl, origin }.
export function tenantOf(url) {
  let host;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return null; }
  for (const [system, { host: pattern, careers }] of Object.entries(SYSTEMS)) {
    const match = host.match(pattern);
    if (!match || reserved.has(match[1])) continue;
    return { system, tenant: match[1], tld: match[2] || "com", origin: `https://${host}`, careersUrl: careers(match[1], match[2]) };
  }
  return null;
}

// retryable: the recheck of a live job that meets this keeps the job as it is and
// tries again once the hour has passed, instead of treating the job as gone.
export class RateLimited extends Error {
  retryable = true;
  retryAfter = 55 * 60 * 1000;
}

const lastRequest = new Map();
const coolUntil = new Map();
export const coolingOff = (system, now = Date.now()) => (coolUntil.get(system) || 0) > now;
export function coolOff(system, ms = HOUR, now = Date.now()) {
  coolUntil.set(system, Math.max(coolUntil.get(system) || 0, now + ms));
}
export function resetSystems() {
  lastRequest.clear();
  coolUntil.clear();
  snapshots.clear();
}

// One paced request to a hiring system. Redirects are returned, not followed: a
// missing company account answers with one.
async function systemFetch(system, url, env = {}, accept = "application/json") {
  if (coolingOff(system)) throw new RateLimited(`${system} asked us to slow down; its companies are read again later.`);
  if (!(await allowedByRobots(url))) throw new BlockedError("The site's robots.txt does not allow this page.");
  const gap = env.FIRSTROLE_PAGE_PAUSE_MS === undefined ? SYSTEMS[system].gap : Number(env.FIRSTROLE_PAGE_PAUSE_MS);
  const wait = (lastRequest.get(system) || 0) + gap - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastRequest.set(system, Date.now());
  const response = await fetch(url, {
    redirect: "manual",
    headers: { "User-Agent": BOT_AGENT, Accept: accept },
    signal: AbortSignal.timeout(20000),
  });
  if (response.status === 429) {
    const after = Number(response.headers.get("retry-after"));
    coolOff(system, Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 6 * HOUR) : HOUR);
    throw new RateLimited(`${system} asked us to slow down (HTTP 429); its companies are read again later.`);
  }
  return response;
}

const indiaDate = (value) => {
  const at = Date.parse(value || "");
  return Number.isFinite(at) ? new Date(at + 330 * 60_000).toISOString().slice(0, 10) : null;
};
const SKILLS = ["Java", "Python", "SQL", "Spring", "Power BI", "Tableau", "Pandas", "Excel", "Machine Learning",
  "React", "Angular", "Node.js", "JavaScript", ".NET", "C#", "Selenium"];
const skillsIn = (text) => SKILLS.filter((skill) =>
  new RegExp(`(?:^|[^a-z0-9])${skill.replace(/[.#+]/g, "\\$&")}(?![a-z0-9])`, "i").test(text));

// Keka's company name for an address, or { exists: false } when no company uses it.
export async function kekaOrganisation(tenant, env = {}) {
  const response = await systemFetch("keka", `https://${tenant}.keka.com/careers/api/organization/default/careerportalinfo`, env);
  if (response.status !== 200) return { exists: false };
  try {
    const info = await response.json();
    const name = String(info?.name || info?.shortName || "").trim();
    return name ? { exists: true, name: name.slice(0, 120), website: String(info.companyWebsite || "") } : { exists: false };
  } catch {
    return { exists: false };
  }
}

// One Keka vacancy as 1St-Role keeps jobs. Its id is the digest of the job's own
// page, the same id a job read from that page gets, so the two never show twice.
async function kekaJob(raw, c, checkedAt) {
  const description = plain(raw.description || "");
  const places = (Array.isArray(raw.jobLocations) ? raw.jobLocations : []).filter(Boolean);
  const india = places.some((place) => place.countryCode === "IN" || /^india$/i.test(place.countryName || ""));
  const cities = [...new Set(places.map((place) => place.city || place.name).filter(Boolean))].slice(0, 4);
  const country = india ? "India" : places[0]?.countryName || "";
  const officialUrl = `https://${c.board}.keka.com/careers/jobdetails/${raw.id}`;
  const experience = String(raw.experience || "").trim().slice(0, 80);
  const job = {
    id: await digest(officialUrl),
    company: c.company,
    title: String(raw.title).trim(),
    description,
    track: roleFor(String(raw.title), description),
    location: cities.length ? cities.join(" / ") + (country ? ", " + country : "") : "Location not specified",
    // Keka has two job types: 2 is full time, 1 is part time.
    employment: raw.jobType === 2 ? "Full-time" : raw.jobType === 1 ? "Part-time" : "",
    experienceRequirements: experience,
    experienceRange: experienceRange(experience),
    postedDate: indiaDate(raw.publishedOn),
    openingDate: null,
    closingDate: null,
    dateConflict: false,
    indiaEligible: india,
    official: true,
    sourceLinked: true,
    independentCheck: false,
    active: true,
    checkedAt,
    staffReviewed: false,
    provider: "keka",
    board: c.board,
    requisitionId: String(raw.id),
    officialUrl,
    careerUrl: c.careerUrl || `https://${c.board}.keka.com/careers`,
    // Shown to students as where the job is posted: the company's own careers address.
    source: `${c.board}.keka.com`,
    skills: skillsIn(description),
  };
  // What the vacancy says; a changed hash means the employer edited it.
  job.hash = await digest(JSON.stringify([job.title, description, job.location, job.employment, experience, job.postedDate]));
  return job;
}

// Every active vacancy of one Keka company, or { gone: true } when the company
// no longer has a Keka careers page.
export async function kekaJobs(c, env = {}) {
  const response = await systemFetch("keka", `https://${c.board}.keka.com/careers/api/jobs/default/active`, env);
  if (response.status >= 300 && response.status < 400) return { gone: true, jobs: [] };
  if (response.status === 401 || response.status === 403) throw new BlockedError(`The site refused automated reading (HTTP ${response.status}).`);
  if (!response.ok) throw new Error(`Keka returned HTTP ${response.status}.`);
  let list;
  try { list = await response.json(); } catch { throw new Error("Keka did not return a jobs list."); }
  if (!Array.isArray(list)) throw new Error("Keka did not return a jobs list.");
  const checkedAt = Date.now();
  const jobs = [];
  for (const raw of list.slice(0, 500))
    if (raw && (typeof raw.id === "number" || typeof raw.id === "string") && typeof raw.title === "string" && raw.title.trim())
      jobs.push(await kekaJob(raw, c, checkedAt));
  return { gone: false, jobs };
}

// A company's list is fetched once for all of its jobs that are rechecked in the same run.
const SNAPSHOT_MS = 10 * 60 * 1000;
const snapshots = new Map();
async function snapshot(c, env, fresh = false) {
  const held = snapshots.get(c.board);
  if (!fresh && held && Date.now() - held.at < SNAPSHOT_MS) return held;
  const taken = { at: Date.now(), ...(await kekaJobs(c, env)) };
  snapshots.set(c.board, taken);
  if (snapshots.size > 300) snapshots.delete(snapshots.keys().next().value);
  return taken;
}

// The second, independent read of one Keka vacancy: it must still be in the
// company's list and say what the stored job says (previousHash), or what a
// further read confirms.
export async function inspectKeka(board, id, company, careerUrl, env = {}, previousHash = null) {
  const c = { board, company: company || board, careerUrl };
  const first = await snapshot(c, env);
  if (first.gone) throw new Error("The company's Keka careers page is no longer there.");
  const found = first.jobs.find((job) => job.requisitionId === String(id));
  if (!found) throw new Error("This vacancy is absent from the employer's published jobs list.");
  if (previousHash && previousHash === found.hash) return { ...found, independentCheck: true };
  const second = (await snapshot(c, env, true)).jobs.find((job) => job.requisitionId === String(id));
  if (!second || second.hash !== found.hash) throw new Error("The official listing changed during the second check.");
  return { ...second, independentCheck: true };
}

// Reads one Keka company for the company finder: its vacancies in our tracks, each
// judged by the fixed rules. Unless the rules turn every one of them down at once
// (senior titles, 1+ years), the list is read a second time straight away: a
// vacancy that reads the same both times has had its second, independent check,
// so one that passes every rule can be shown in the same hour.
// Each vacancy is judged at the moment it is read, never against the time the
// run started: a long run would otherwise see its own fresh reads as "from the future".
export async function kekaBoard(c, env = {}) {
  const first = await kekaJobs(c, env);
  if (first.gone) return { gone: true, jobs: [], total: 0 };
  let jobs = first.jobs.filter((job) => job.track).map((job) => ({ ...job, ...assess(job) }));
  if (jobs.some((job) => job.status !== "rejected")) {
    const again = new Map((await kekaJobs(c, env)).jobs.map((job) => [job.requisitionId, job]));
    jobs = jobs.map((job) => {
      const twin = again.get(job.requisitionId);
      if (job.status === "rejected" || !twin || twin.hash !== job.hash) return job;
      const checked = { ...twin, independentCheck: true };
      return { ...checked, ...assess(checked) };
    });
  }
  return { gone: false, jobs, total: first.jobs.length };
}

// Zoho Recruit's company name for an address ("Jobs at Metizsoft Solutions Private
// Limited"), or { exists: false }.
export async function zohoOrganisation(tenant, tld, env = {}) {
  const url = SYSTEMS.zoho.careers(tenant, tld);
  const response = await systemFetch("zoho", url, env, "text/html");
  if (response.status !== 200) return { exists: false };
  const html = (await response.text()).slice(0, 400_000);
  const named = html.match(/<meta[^>]+property\s*=\s*["']og:site_name["'][^>]*content\s*=\s*["']([^"']+)["']/i)?.[1] ||
    html.match(/<title[^>]*>\s*Jobs at ([^<]+)<\/title>/i)?.[1];
  const name = plain(named || "").trim();
  return name && !/page does not exist/i.test(html.slice(0, 3000)) ? { exists: true, name: name.slice(0, 120), careersUrl: url } : { exists: false };
}
