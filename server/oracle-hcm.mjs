// Oracle Recruiting Cloud: the careers system of large employers such as EXL and
// eClerx ("…oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_2"). The careers
// site itself is filled in by JavaScript from a public list that the same site
// reads, so the list is read directly: every vacancy with the day the employer
// posted it and, where the employer fills it in, an "Experience (In Years)" field.
// No browser and no AI are needed.
// Every request honours robots.txt, names the bot honestly, is paced per site, and
// stops for an hour when the site answers "slow down" (HTTP 429).
import { plain, roleFor, assess, digest, experienceRange, heldOnlyForFullTime } from "./policy.mjs";
import { allowedByRobots, BOT_AGENT, BlockedError } from "./page-reader.mjs";
import { RateLimited } from "./hiring-systems.mjs";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const GAP_MS = 1200;
const PAGE = 100;
// A careers site's address on Oracle: host and site number.
const SITE_LINK = /https:\/\/([a-z0-9-]+\.fa\.[a-z0-9-]+\.oraclecloud\.com)\/hcmUI\/CandidateExperience\/[a-zA-Z_-]{2,8}\/sites\/([A-Za-z0-9_-]{1,40})(?![A-Za-z0-9_-])/i;
const BOARD = /^([a-z0-9-]+\.fa\.[a-z0-9-]+\.oraclecloud\.com)\/([A-Za-z0-9_-]{1,40})$/;

// The Oracle careers site an address or a page's HTML points to:
// { host, site, board, careersUrl }, or null.
export function oracleSiteOf(text) {
  const match = String(text || "").match(SITE_LINK);
  if (!match) return null;
  const host = match[1].toLowerCase(), site = match[2];
  return { host, site, board: `${host}/${site}`, careersUrl: `https://${host}/hcmUI/CandidateExperience/en/sites/${site}/jobs` };
}
const siteOfBoard = (board) => {
  const match = String(board || "").match(BOARD);
  if (!match) throw new Error("Not an Oracle careers site.");
  return { host: match[1], site: match[2] };
};
export const oracleJobUrl = (board, id) => {
  const { host, site } = siteOfBoard(board);
  return `https://${host}/hcmUI/CandidateExperience/en/sites/${site}/job/${encodeURIComponent(id)}`;
};

const lastRequest = new Map();
const coolUntil = new Map();
export function resetOracle() {
  lastRequest.clear();
  coolUntil.clear();
}
async function oracleFetch(host, path, env = {}) {
  if ((coolUntil.get(host) || 0) > Date.now())
    throw new RateLimited("The careers system asked us to slow down; it is read again later.");
  const url = `https://${host}${path}`;
  if (!(await allowedByRobots(url))) throw new BlockedError("The site's robots.txt does not allow this page.");
  const gap = env.FIRSTROLE_PAGE_PAUSE_MS === undefined ? GAP_MS : Number(env.FIRSTROLE_PAGE_PAUSE_MS);
  const wait = (lastRequest.get(host) || 0) + gap - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastRequest.set(host, Date.now());
  let response;
  try {
    response = await fetch(url, { redirect: "manual", headers: { "User-Agent": BOT_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(25000) });
  } catch (error) {
    throw Object.assign(new Error("The careers system could not be reached."), { retryable: true });
  }
  if (response.status === 429) {
    const after = Number(response.headers.get("retry-after"));
    coolUntil.set(host, Date.now() + (Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 6 * HOUR) : HOUR));
    throw new RateLimited("The careers system asked us to slow down (HTTP 429); it is read again later.");
  }
  if (response.status === 401 || response.status === 403) throw new BlockedError(`The site refused automated reading (HTTP ${response.status}).`);
  if (response.status >= 500) throw Object.assign(new Error(`The careers system returned HTTP ${response.status}.`), { retryable: true });
  if (!response.ok) throw new Error(`The careers system returned HTTP ${response.status}.`);
  try {
    return await response.json();
  } catch {
    throw new Error("The careers system did not return a jobs list.");
  }
}

const indiaDate = (value) => {
  const text = String(value || "");
  // A bare date is the employer's own day; a timestamp is turned into the India day.
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const at = Date.parse(text);
  return Number.isFinite(at) ? new Date(at + 330 * 60_000).toISOString().slice(0, 10) : null;
};
const inIndia = (raw) => raw.PrimaryLocationCountry === "IN" || /\bindia\b/i.test(raw.PrimaryLocation || "") ||
  (raw.secondaryLocations || []).some((place) => place?.CountryCode === "IN" || /\bindia\b/i.test(place?.Name || ""));
// Titles worth opening: ours by name, or a general title ("Analyst", "Associate")
// whose description decides. Senior titles are not opened at all.
const general = /\b(?:analyst|analytics|mis|data|developer|engineer|programmer|tester|testing|qa|trainee|graduate|fresher|associate)\b/i;
const senior = /\b(?:senior|sr\.?|lead|principal|manager|head|director|architect|vp|president|supervisor|specialist|consultant|expert)\b/i;
const worthOpening = (title) => !senior.test(title) && Boolean(roleFor(title, "") || general.test(title));

// The newest vacancies of one careers site, newest first, back to `days` ago.
async function oracleList({ host, site }, env, { days = 30, maxPages = 12, now = Date.now() } = {}) {
  const cutoff = new Date(now + 330 * 60_000 - days * DAY).toISOString().slice(0, 10);
  const entries = [];
  let total = 0, complete = false;
  for (let page = 0; page < maxPages; page++) {
    const data = await oracleFetch(host, "/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true" +
      "&expand=requisitionList.secondaryLocations" +
      `&finder=findReqs;siteNumber=${encodeURIComponent(site)},limit=${PAGE},offset=${page * PAGE},sortBy=POSTING_DATES_DESC`, env);
    const item = data?.items?.[0];
    const list = Array.isArray(item?.requisitionList) ? item.requisitionList : null;
    if (!list) throw new Error("The careers system did not return a jobs list.");
    total = Number(item.TotalJobsCount) || total;
    for (const raw of list)
      if (raw && raw.Id !== undefined && typeof raw.Title === "string" && raw.Title.trim())
        entries.push({ id: String(raw.Id), title: raw.Title.trim(), postedDate: indiaDate(raw.PostedDate), india: inIndia(raw) });
    const oldest = entries.at(-1)?.postedDate;
    if (list.length < PAGE || (oldest && oldest < cutoff)) {
      complete = true;
      break;
    }
  }
  return { entries: entries.filter((entry) => !entry.postedDate || entry.postedDate >= cutoff), total, complete };
}

// Big business-process employers call most of their operations staff "Analyst".
// The title and a mention of Excel are not enough there: the employer's own labels
// for the work decide ("Data Analytics", "Order to Cash-Collections").
const dataInTitle = /\b(?:data|analytics|business intelligence|bi|power\s*bi|tableau|sql|mis|reporting|insights?|machine learning|ml|ai|scientist|statistic\w*)\b/i;
const dataWork = /\b(?:data|analytics|business intelligence|reporting|mis|insights?|decision science|statistic\w*|modell?ing|machine learning)\b/i;
const otherWork = /\b(?:order to cash|procure to pay|record to report|collections?|accounts? (?:payable|receivable)|finance (?:&|and) accounting|back office|claims?|underwriting|premium audit|customer (?:service|support|care)|voice|payroll|recruit\w*|medical coding|billing|travel|kyc|aml)\b/i;
const DATA_TRACKS = ["Data Science", "Data Analyst"];
// The track of a vacancy, or null when it is not ours.
export function oracleTrack(title, description, labels = "") {
  const track = roleFor(title, description);
  if (!track) return null;
  // Filed by the employer under finance or operations work, whatever the title says.
  if (otherWork.test(labels)) return null;
  // "Analyst", "Associate - Business Analyst": a data job only when the employer
  // files it under data or analytics. With no label at all it is not taken.
  if (DATA_TRACKS.includes(track) && !dataInTitle.test(title) && !dataWork.test(labels)) return null;
  // An apprenticeship named only in the text ("Job Title: Analyst_Apprentice").
  if (/(?:^|[^a-z])(?:apprentice(?:ship)?|intern(?:ship)?)(?![a-z])/i.test(title + " " + description.slice(0, 300))) return null;
  return track;
}

const SKILLS = ["Java", "Python", "SQL", "Spring", "Power BI", "Tableau", "Pandas", "Excel", "Machine Learning",
  "React", "Angular", "Node.js", "JavaScript", ".NET", "C#", "Selenium"];
const skillsIn = (text) => SKILLS.filter((skill) =>
  new RegExp(`(?:^|[^a-z0-9])${skill.replace(/[.#+]/g, "\\$&")}(?![a-z0-9])`, "i").test(text));

// One vacancy as 1St-Role keeps jobs, or null when the site no longer has it.
async function oracleJob(c, id, env) {
  const { host, site } = siteOfBoard(c.board);
  const data = await oracleFetch(host, "/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true" +
    `&finder=ById;Id=%22${encodeURIComponent(id)}%22,siteNumber=${encodeURIComponent(site)}`, env);
  const raw = data?.items?.[0];
  if (!raw || String(raw.Id) !== String(id) || typeof raw.Title !== "string") return null;
  // Employers often paste the same text into two of the three boxes: each part once.
  const parts = [...new Set([raw.ExternalDescriptionStr, raw.ExternalResponsibilitiesStr, raw.ExternalQualificationsStr]
    .map((part) => plain(part || "")).filter(Boolean))];
  const description = parts.join(" ");
  const flex = Object.fromEntries((Array.isArray(raw.requisitionFlexFields) ? raw.requisitionFlexFields : [])
    .filter((field) => field && typeof field.Prompt === "string").map((field) => [field.Prompt.trim().toLowerCase(), String(field.Value ?? "").trim()]));
  // "Experience (In Years)": "0-3". Only a field that is plainly about experience is used.
  const years = Object.entries(flex).find(([prompt, value]) => /^(?:total\s+|work\s+|required\s+)?experience\b/.test(prompt) && /\d/.test(value))?.[1] || "";
  const experience = years ? (/year|yr|month/i.test(years) ? years : `${years} years`).slice(0, 80) : "";
  const places = [raw.PrimaryLocation, ...(raw.secondaryLocations || []).map((place) => place?.Name)].filter(Boolean);
  const employment = [raw.JobSchedule, raw.JobType, raw.ContractType, raw.WorkerType].filter((value) => typeof value === "string" && value).join(" ");
  const title = raw.Title.trim();
  const category = typeof raw.Category === "string" ? raw.Category.slice(0, 80) : "";
  const jobRole = String(flex["job role"] || raw.JobFunction || "").slice(0, 120);
  const job = {
    id: `oracle:${c.board}:${id}`,
    company: c.company,
    title,
    description,
    track: oracleTrack(title, description, `${category} ${jobRole}`.trim()),
    location: [...new Set(places)].slice(0, 3).join(" / ") || "Location not specified",
    employment,
    experienceRequirements: experience,
    experienceRange: experienceRange(experience),
    // The employer's own labels for the work: "Data Analytics", "Order to Cash-Collections".
    category,
    jobRole,
    postedDate: indiaDate(raw.ExternalPostedStartDate),
    openingDate: null,
    closingDate: indiaDate(raw.ExternalPostedEndDate),
    dateConflict: false,
    indiaEligible: inIndia(raw),
    official: true,
    sourceLinked: true,
    independentCheck: false,
    active: true,
    checkedAt: Date.now(),
    staffReviewed: false,
    provider: "oracle",
    board: c.board,
    requisitionId: String(id),
    officialUrl: oracleJobUrl(c.board, id),
    careerUrl: c.careerUrl || oracleSiteOf(`https://${host}/hcmUI/CandidateExperience/en/sites/${site}`).careersUrl,
    // Shown to students as where the job is posted: the company's own careers address.
    source: (() => { try { return new URL(c.careerUrl).hostname; } catch { return host; } })(),
    skills: [...new Set([...(Array.isArray(raw.skills) ? raw.skills.map((skill) => skill?.Skill).filter((skill) => typeof skill === "string") : []),
      ...skillsIn(description)])].slice(0, 12),
  };
  job.hash = await digest(JSON.stringify([job.title, description, job.location, employment, experience, job.postedDate]));
  return job;
}

// Reads one careers site for the company finder: its India vacancies of the last
// 30 days whose title could be in our tracks, each judged by the fixed rules. A
// vacancy that passes them (or is held only because its page never says
// full-time, which the research agent can settle) is read a second time at once,
// so it has had its second, independent check.
// `seen` holds the day each vacancy was last opened and found to be outside our
// tracks, turned down or held for good: those are opened again only after a week
// (the rules may have changed). At most `maxDetails` are opened in one run; `more`
// says the rest are waiting for the next run.
const REOPEN_AFTER_DAYS = 7;
export async function oracleBoard(c, env = {}, { seen = {}, maxDetails = 40, now = Date.now() } = {}) {
  const site = siteOfBoard(c.board);
  const list = await oracleList(site, env, { now });
  const open = list.entries.filter((entry) => entry.india && worthOpening(entry.title));
  const listed = new Set(list.entries.map((entry) => entry.id));
  const today = Math.floor(now / DAY);
  // Forget what has left the list.
  const remembered = Object.fromEntries(Object.entries(seen).filter(([id]) => listed.has(id)));
  const jobs = [];
  let opened = 0, more = false;
  for (const entry of open) {
    if (today - (Number(remembered[entry.id]) || -Infinity) < REOPEN_AFTER_DAYS) continue;
    if (opened >= maxDetails) {
      more = true;
      break;
    }
    opened++;
    const first = await oracleJob(c, entry.id, env);
    if (!first || !first.track) {
      remembered[entry.id] = today;
      continue;
    }
    // Would it be shown, or could the research agent settle it, once it has its second check?
    const tentative = { ...first, independentCheck: true };
    const verdict = assess(tentative);
    const promising = verdict.status === "verified" || verdict.eligibleForApproval === true ||
      heldOnlyForFullTime({ ...tentative, ...verdict });
    if (!promising) {
      remembered[entry.id] = today;
      jobs.push({ ...first, ...assess(first) });
      continue;
    }
    delete remembered[entry.id];
    const twin = await oracleJob(c, entry.id, env);
    jobs.push(twin && twin.hash === first.hash ? { ...twin, independentCheck: true, ...assess({ ...twin, independentCheck: true }) }
      : { ...first, ...assess(first) });
  }
  return { jobs, total: list.total, india: list.entries.filter((entry) => entry.india).length, candidates: open.length, opened, more,
    complete: list.complete, seen: remembered };
}

// The second, independent read of one vacancy: it must still be on the site and
// say what the stored job says (previousHash), or what a further read confirms.
export async function inspectOracle(board, id, company, careerUrl, env = {}, previousHash = null) {
  const c = { board, company: company || siteOfBoard(board).host, careerUrl };
  const first = await oracleJob(c, id, env);
  if (!first) throw new Error("This vacancy is absent from the employer's published jobs list.");
  if (previousHash && previousHash === first.hash) return { ...first, independentCheck: true };
  const second = await oracleJob(c, id, env);
  if (!second || second.hash !== first.hash) throw new Error("The official listing changed during the second check.");
  return { ...second, independentCheck: true };
}

// A vacancy's own page on an Oracle careers site is drawn by JavaScript, so a plain
// read of it is empty. This gives the same vacancy as a simple page of text, for
// the research agent to read: { url, html }, or null when the address is not one.
const JOB_PAGE = /^https:\/\/([a-z0-9-]+\.fa\.[a-z0-9-]+\.oraclecloud\.com)\/hcmUI\/CandidateExperience\/[a-zA-Z_-]{2,8}\/sites\/([A-Za-z0-9_-]{1,40})\/(?:job|requisitions\/preview)\/([A-Za-z0-9_-]{1,40})\/?(?:[?#].*)?$/i;
const escape = (value) => String(value ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export async function oracleJobPage(url, env = {}) {
  const match = String(url || "").match(JOB_PAGE);
  if (!match) return null;
  const board = `${match[1].toLowerCase()}/${match[2]}`;
  const job = await oracleJob({ board, company: "", careerUrl: null }, match[3], env);
  if (!job) throw new Error("This vacancy is no longer on the employer's careers site.");
  const facts = [["Location", job.location], ["Posted", job.postedDate], ["Applications close", job.closingDate],
    ["Experience (In Years)", job.experienceRequirements], ["Category", job.category], ["Job role", job.jobRole], ["Job type", job.employment]]
    .filter(([, value]) => value).map(([label, value]) => `<p>${label}: ${escape(value)}</p>`).join("");
  return { url: oracleJobUrl(board, match[3]), via: "oracle",
    html: `<html><head><title>${escape(job.title)}</title></head><body><h1>${escape(job.title)}</h1>${facts}<div><p>${escape(job.description)}</p></div></body></html>` };
}
