// Tools for the AI research agent (Claude, through the 1St-Role MCP server).
// The agent searches the web and reads pages itself; it hands 1St-Role a job's
// address and the passages it copied. 1St-Role then reads the page twice on its
// own, checks that every passage and date is really there, and applies the same
// fixed rules as for every other job. The agent decides; the rules still gate.
import { assess, digest, plain, companyLink, validHTTPS, datesIn, heldOnlyForFullTime, keepFullTime, visible,
  TRACKS, MAX_POSTED_DAYS, leadExclusion, leadTooOld } from "./policy.mjs";
import { officialJob, recheckOfficialPage, squash } from "./lead-research.mjs";
import { jobObjects } from "./lead-intake.mjs";
import { readPublicPage, BlockedError } from "./page-reader.mjs";
import { recordSource } from "./collection.mjs";
import { spendSearch, searchUsage } from "./search-budget.mjs";
import { addCompany, absorbLeads } from "./company-finder.mjs";

export const AGENT = "claude-agent";
const DAY = 24 * 60 * 60 * 1000;
const MIN_EXCERPT = 150;

class ToolError extends Error {}
const fail = (message) => { throw new ToolError(message); };
const text = (value, max = 4000) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const decode = (row) => ({ ...JSON.parse(row.payload), status: row.status });
const onPage = (pageText, passage) => squash(pageText).includes(squash(passage));
const brief = (job) => ({
  job_id: job.id, company: job.company, title: job.title, track: job.track || null,
  location: job.location, posted: job.postedDate || null, url: job.officialUrl || job.discoveryUrl,
  reason: job.reason,
});

async function save(db, job) {
  await db.prepare(`INSERT INTO jobs (id,status,checked_at,payload) VALUES (?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET status=excluded.status,checked_at=excluded.checked_at,payload=excluded.payload`)
    .bind(job.id, job.status, job.checkedAt, JSON.stringify(job)).run();
}

async function replace(db, job, previousPayload) {
  const result = await db.prepare("UPDATE jobs SET status=?,checked_at=?,payload=? WHERE id=? AND payload=?")
    .bind(job.status, job.checkedAt, JSON.stringify(job), job.id, previousPayload).run();
  if (!result.meta.changes) fail("The job changed while this tool ran. Try again.");
}

// Publishes when every rule passes: the agent stands in for the staff review.
function decide(job) {
  let next = { ...job, ...assess(job) };
  if (next.eligibleForApproval) next = { ...next, staffReviewed: true, reviewedBy: AGENT };
  next = { ...next, ...assess(next) };
  delete next.eligibleForApproval;
  return next;
}

const outcomeOf = (job) => visible(job) ? "published" : job.status === "rejected" ? "rejected" : "held";

export async function getBrief(db, env, now = Date.now()) {
  const rows = (await db.prepare(`SELECT id,status,payload FROM jobs WHERE status IN ('verified','review')
    ORDER BY checked_at DESC LIMIT 1500`).all()).results.map(decode);
  const live = rows.filter((job) => visible(job, now));
  const held = rows.filter((job) => job.official && job.status === "review" && !visible(job, now));
  const leads = rows.filter((job) => !job.official && job.status === "review" && validHTTPS(job.discoveryUrl) &&
    !leadExclusion(job) && !leadTooOld(job, env, now));
  const submitted = (await db.prepare(`SELECT id,status,payload FROM jobs WHERE json_extract(payload,'$.foundBy')=?
    AND checked_at>=? ORDER BY checked_at DESC LIMIT 200`).bind(AGENT, now - 14 * DAY).all()).results.map(decode);
  const usage = (await searchUsage(db, env, now)).agent;
  // Employers 1St-Role watches whose careers pages list vacancies in our tracks.
  const watched = (await db.prepare(`SELECT name, website, careers_url FROM companies WHERE status='ok'
    ORDER BY checked_at DESC LIMIT 80`).all()).results;
  const reasons = {};
  for (const job of held) reasons[job.reason] = (reasons[job.reason] || 0) + 1;
  return {
    goal: "Find full-time IT jobs in India that freshers (0 years, or 0–1 years) can apply for, posted in the last few days, on the employer's own website or its own hiring system. Submit each with submit_job.",
    tracks: TRACKS,
    rules: [
      "The job page must be on the company's own website or its hiring system (Greenhouse, Lever, Zoho Recruit, Keka, Darwinbox, Workday and the like). Never LinkedIn, Naukri, Indeed, Internshala or other job sites, blogs or 'job alert' sites.",
      "The page must say freshers can apply, or 0 years / 0–1 years. '0–2 years', '1+ years' and similar are held.",
      `The employer must have posted it within ${MAX_POSTED_DAYS} days. Prefer jobs from the last 7 days; give the posted date shown on the page.`,
      "Full-time, in India (or remote from India). Not an internship, apprenticeship, contract, freelance or part-time role.",
      "No fee, deposit, training charge, bond or keeping original certificates.",
      "Copy passages exactly as they appear on the page; 1St-Role checks them word for word.",
    ],
    submissions_today: usage,
    live_jobs: live.map(brief),
    held_only_for_full_time: held.filter((job) => heldOnlyForFullTime(job, now)).map(brief),
    held_reasons: reasons,
    watched_companies_with_openings: watched.map((c) => ({ company: c.name, careers_url: c.careers_url || c.website })),
    leads_to_find_on_company_sites: leads.slice(0, 40).map((job) => ({
      company: job.company, title: job.title, location: job.location, seen_on: job.source || job.discoveryUrl,
    })),
    already_submitted_last_14_days: submitted.map((job) => ({ url: job.officialUrl, outcome: outcomeOf(job), reason: job.reason })),
  };
}

export async function submitJob(db, env, input, now = Date.now()) {
  const url = text(input.url, 2000), company = text(input.company, 120), title = text(input.title, 200),
    location = text(input.location, 200), excerpt = text(input.description_excerpt, 6000),
    quote = text(input.experience_quote, 600), employment = text(input.employment_type, 60),
    postedDate = text(input.posted_date, 10), fullTimeReason = text(input.full_time_reason, 500),
    careersUrl = text(input.careers_url, 2000);
  if (!validHTTPS(url)) fail("url must be an https address.");
  if (!companyLink(url)) fail("That address is a job site or social network. Find the same job on the company's own website or hiring system.");
  if (!company || !title || !location) fail("company, title and location are required.");
  if (excerpt.length < MIN_EXCERPT) fail(`description_excerpt must be at least ${MIN_EXCERPT} characters copied from the page.`);
  if (!quote) fail("experience_quote is required: the exact sentence that says freshers or 0–1 years can apply.");
  if (postedDate && !/^\d{4}-\d{2}-\d{2}$/.test(postedDate)) fail("posted_date must be YYYY-MM-DD.");
  // Only a submission 1St-Role stored blocks a repeat: a refused one can be corrected and sent again.
  const stored = await db.prepare("SELECT status,payload FROM jobs WHERE id=?").bind(await digest(url)).first();
  const storedJob = stored && JSON.parse(stored.payload);
  if (storedJob?.foundBy === AGENT && stored.status !== "rejected" && now - storedJob.checkedAt < 20 * 60 * 60 * 1000)
    return { outcome: "already_submitted", reason: storedJob.reason, job_id: storedJob.id };
  const ticket = await spendSearch(db, env, "agent", url + " " + now, { now });
  if (!ticket.ok) fail("Today's submission limit is used up.");

  let page;
  try {
    page = await readPublicPage(url, env);
  } catch (error) {
    fail(error instanceof BlockedError ? "The site refuses automated reading, so 1St-Role cannot verify it." : "1St-Role could not open the page: " + error.message);
  }
  const pageText = plain(page.html);
  if (!onPage(pageText, excerpt.slice(0, 600)))
    fail("The first 600 characters of description_excerpt are not on the page as 1St-Role reads it. Copy one continuous passage word for word.");
  if (!onPage(pageText, quote)) fail("experience_quote is not on the page word for word.");
  const postings = jobObjects(page.html);
  const structuredDates = new Set(postings.map((item) => String(item.datePosted || "").slice(0, 10)).filter(Boolean));
  if (postedDate && !datesIn(pageText).has(postedDate) && !structuredDates.has(postedDate))
    fail(`The page does not show the date ${postedDate}. Leave posted_date out if the page gives none.`);

  // Structured data from the page wins over the agent's copy.
  const structured = postings.find((item) => squash(item.title || "") === squash(title));
  const posting = structured || {
    "@type": "JobPosting", title,
    // The page check reads the description as one passage, so the quote (found
    // elsewhere on the page) travels as the experience requirement.
    description: excerpt,
    ...(squash(excerpt).includes(squash(quote)) ? {} : { experienceRequirements: quote }),
    hiringOrganization: { name: company },
    jobLocation: { address: location },
    ...(employment ? { employmentType: employment } : {}),
    ...(postedDate ? { datePosted: postedDate } : {}),
    experienceQuote: quote, url, readBy: "ai",
  };
  let job = await officialJob(page, posting, company, env, url, url);
  job = { ...job, foundBy: AGENT, reader: "claude",
    research: { checkedAt: now, outcome: "official", evidenceUrl: url, evidenceText: quote, note: "Found and read by the Claude research agent." } };

  const existing = await db.prepare("SELECT status,payload FROM jobs WHERE id=?").bind(job.id).first();
  if (existing?.status === "verified" && visible(decode(existing), now))
    return { outcome: "already_live", job_id: job.id };
  const before = existing ? JSON.parse(existing.payload) : null;
  if (before) job = keepFullTime(before, job);
  // Pages without a posted date count their 30 days from when 1St-Role first found the job.
  job = { ...job, firstFoundAt: before?.firstFoundAt || now };
  if (fullTimeReason && heldOnlyForFullTime({ ...job, ...assess(job), status: "review" }, now))
    job = { ...job, fullTimeConfirmed: { by: AGENT, at: now, hash: job.hash, reason: fullTimeReason } };
  job = decide(job);
  await save(db, job);
  await recordSource(db, job.id, url, "official");
  if (job.status !== "rejected") await absorbLeads(db, job);
  if (validHTTPS(careersUrl) && companyLink(careersUrl))
    await addCompany(db, { name: company, website: careersUrl, careersUrl, source: "agent" });
  return { outcome: outcomeOf(job), reason: job.reason, job_id: job.id, track: job.track || null,
    posted: job.postedDate || null };
}

// A page as 1St-Role reads it: the same text that submit_job checks passages
// against, the dates on it, any structured job postings, and its links.
const BREAK = "\u0000";
export async function readPage(db, env, input, now = Date.now()) {
  const url = text(input.url, 2000);
  if (!validHTTPS(url)) fail("url must be an https address.");
  if (!companyLink(url)) fail("Use WebSearch or WebFetch for job sites; read_page is for employers' own pages.");
  const ticket = await spendSearch(db, env, "agentPages", url + " " + now, { now });
  if (!ticket.ok) fail("Today's page-reading limit is used up.");
  let page;
  try {
    page = await readPublicPage(url, env);
  } catch (error) {
    fail(error instanceof BlockedError ? "The site refuses automated reading (robots.txt), so 1St-Role cannot use it." : "Could not open the page: " + error.message);
  }
  const html = String(page.html);
  const lines = plain(html.replace(/<\/(?:p|div|li|h[1-6]|tr|section|article|header|footer|ul|ol|table)>|<br\s*\/?>/gi, (tag) => tag + BREAK))
    .split(BREAK).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  const full = lines.join("\n");
  const offset = Math.max(0, Number(input.offset) || 0);
  const links = [];
  const seen = new Set();
  for (const [, href, label] of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let target;
    try { target = new URL(href, page.url).href; } catch { continue; }
    if (!/^https?:/.test(target) || seen.has(target)) continue;
    seen.add(target);
    links.push({ url: target, text: plain(label).replace(/\s+/g, " ").trim().slice(0, 80) });
  }
  const jobby = (link) => /career|job|opening|vacanc|position|hiring|apply|join|recruit|requisition/i.test(link.url + " " + link.text);
  return {
    url: page.url,
    title: plain(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").trim(),
    dates_on_page: [...datesIn(plain(html))].sort(),
    structured_job_postings: jobObjects(html).slice(0, 20).map((job) => ({
      title: job.title, date_posted: job.datePosted || null, valid_through: job.validThrough || null,
      employment_type: job.employmentType || null })),
    text: full.slice(offset, offset + 15000),
    text_length: full.length,
    ...(full.length > offset + 15000 ? { next_offset: offset + 15000 } : {}),
    links: [...links.filter(jobby), ...links.filter((link) => !jobby(link))].slice(0, 120),
  };
}

export async function listJobs(db, input = {}, now = Date.now()) {
  const status = ["live", "held", "rejected"].includes(input.status) ? input.status : "live";
  const limit = Math.min(Math.max(Number(input.limit) || 30, 1), 100);
  const query = text(input.query, 100).toLowerCase();
  const rows = (await db.prepare("SELECT id,status,payload FROM jobs WHERE status=? ORDER BY checked_at DESC LIMIT 1500")
    .bind(status === "live" ? "verified" : status === "held" ? "review" : "rejected").all()).results.map(decode);
  return rows
    .filter((job) => status === "live" ? visible(job, now) : status === "held" ? job.official && !visible(job, now) : true)
    .filter((job) => !query || [job.company, job.title, job.reason, job.location].join(" ").toLowerCase().includes(query))
    .slice(0, limit).map(brief);
}

export async function removeJob(db, input, now = Date.now()) {
  const reason = text(input.reason, 300);
  if (reason.length < 10) fail("Give the reason in a sentence: what on the page shows the job should not be shown.");
  const row = await db.prepare("SELECT id,status,payload FROM jobs WHERE id=?").bind(text(input.job_id, 300)).first();
  if (!row) fail("No job with that job_id.");
  const old = decode(row);
  const job = { ...old, status: "rejected", active: false, staffReviewed: false, reviewedBy: AGENT, checkedAt: now,
    reason: "Removed by the research agent: " + reason };
  await replace(db, job, row.payload);
  return { outcome: "removed", job_id: job.id };
}

export async function confirmFullTime(db, env, input, now = Date.now()) {
  const reason = text(input.reason, 500);
  if (reason.length < 10) fail("Say what on the page shows it is a regular full-time job.");
  const row = await db.prepare("SELECT id,status,payload FROM jobs WHERE id=?").bind(text(input.job_id, 300)).first();
  if (!row) fail("No job with that job_id.");
  const old = decode(row);
  if (old.provider !== "official-page") fail("Only jobs read from a company's own page can be confirmed here.");
  if (!heldOnlyForFullTime(old, now)) fail("This job is not held only because its page does not say full-time.");
  let job;
  try {
    job = await recheckOfficialPage(old, env);
  } catch (error) {
    fail("1St-Role could not re-read the job: " + error.message);
  }
  if (job.hash !== old.hash) fail("The page changed since it was read. Submit it again with submit_job.");
  job = { ...old, ...job, research: old.research, foundBy: old.foundBy,
    fullTimeConfirmed: { by: AGENT, at: now, hash: job.hash, reason } };
  job = decide(job);
  await replace(db, job, row.payload);
  return { outcome: outcomeOf(job), reason: job.reason, job_id: job.id };
}

export async function addCompanies(db, input) {
  const list = Array.isArray(input.companies) ? input.companies.slice(0, 50) : [];
  if (!list.length) fail("companies must list at least one company.");
  const results = [];
  for (const item of list) {
    const name = text(item?.name, 120), website = text(item?.website, 2000), careers = text(item?.careers_url, 2000);
    if (!name || !validHTTPS(website) || !companyLink(website)) {
      results.push({ name, website, result: "invalid: needs a name and the company's own https website" });
      continue;
    }
    const added = await addCompany(db, { name, website, careersUrl: validHTTPS(careers) && companyLink(careers) ? careers : null, source: "agent" });
    results.push({ name, website, result: added ? "added" : "already watched (or not an employer site)" });
  }
  return { added: results.filter((r) => r.result === "added").length, results };
}

export { ToolError };
