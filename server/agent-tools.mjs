// Tools for the AI research agent (Claude, through the 1St-Role MCP server).
// The agent searches the web and reads pages itself; it hands 1St-Role a job's
// address and the passages it copied. 1St-Role then reads the page twice on its
// own, checks that every passage and date is really there, and applies the same
// fixed rules as for every other job. The agent decides; the rules still gate.
import { assess, digest, plain, companyLink, validHTTPS, datesIn, heldOnlyForFullTime, keepFullTime, visible, carryOver,
  TRACKS, PRIORITY_TRACKS, MAX_POSTED_DAYS, leadExclusion, leadTooOld, roleFor, linkedInJobUrl, indiaPlace, recruiterCompany } from "./policy.mjs";
import { officialJob, recheckOfficialPage, squash, isEmployerPage } from "./lead-research.mjs";
import { jobObjects, embeddedJobText, zohoJobs } from "./lead-intake.mjs";
import { readPublicPage, BlockedError } from "./page-reader.mjs";
import { recordSource } from "./collection.mjs";
import { spendSearch, searchUsage } from "./search-budget.mjs";
import { addCompany, absorbLeads, markAgentRead, jobSiteSigns, companyOfPage, employerConfirmed, confirmEmployer, dropCompany,
  companiesToConfirm } from "./company-finder.mjs";
import { dropBoardJobs } from "./job-quality.mjs";
import { tenantOf } from "./hiring-systems.mjs";
import { inspectATSRequisition } from "./providers.mjs";
import { oracleJobPage } from "./oracle-hcm.mjs";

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

// Very large employers hire through their own portals and campus drives; their
// alert leads are worked last.
const massRecruiter = /\b(?:tcs|tata consultancy|infosys|wipro|accenture|cognizant|capgemini|hcl\s*tech|hcltech|hcl|tech mahindra|ibm|deloitte|ey|ernst|kpmg|pwc|amazon|google|microsoft|oracle|barclays|citi\w*|jpmorgan|jp morgan|fedex|genpact|concentrix|teleperformance|ltimindtree|lti\s*mindtree|mphasis|hexaware|persistent|zensar|walmart|flipkart|paytm|deutsche bank|goldman|morgan stanley|wells fargo|hsbc|ubs|bny|optum|unitedhealth|dell|hp|cisco|intel|qualcomm|sap|siemens|bosch)\b/i;
// A title that itself says the job is for freshers: the only fresher evidence a
// LinkedIn alert carries.
export const fresherTitle = /\b(?:freshers?|fresh\s+graduates?|trainee|graduate\s+(?:engineer|developer|analyst|software)|entry.level|new\s+grads?|campus|0\s*(?:[-–—]|to)\s*1\s*(?:years?|yrs?))\b/i;
// Titles for people starting out that do not say "fresher": worth a look at smaller companies.
const entryTitle = /\b(?:junior|jr\.?|associate|apprentice)\b/i;
const LEAD_RETRY = 7 * DAY;
const COMPANY_REREAD = 20 * 60 * 60 * 1000;
// read_page returns a page in parts this long, so one long page does not fill the agent's memory.
const PAGE_CHUNK = 8000;
const leadKey = (job) => squash(job.company || "") + "|" + squash(job.title || "");
// Leads from alerts and searches that the agent should find on company sites:
// in our tracks, recent, not tried in the last week, and with a title for people
// starting out. In a week of runs the agent worked through 887 alert leads with
// ordinary titles and not one became a job, so those no longer reach it: their
// company names go to the company finder instead, which watches the companies'
// own careers pages. Fresher titles come first; large employers' leads reach the
// agent only with a fresher title (their portals block reading).
export function agentLeads(rows, env, now = Date.now()) {
  const seen = new Set();
  return rows
    .filter((job) => !job.official && job.status === "review" && job.reviewTier !== "staff-checked" &&
      validHTTPS(job.discoveryUrl) && !leadExclusion(job) && !leadTooOld(job, env, now) &&
      !(job.agentTried && now - job.agentTried.at < LEAD_RETRY))
    .map((job) => ({ job, track: TRACKS.includes(job.track) ? job.track : roleFor(job.title || "", job.description || "") }))
    .filter(({ job, track }) => track && !seen.has(leadKey(job)) && seen.add(leadKey(job)))
    .map(({ job, track }) => ({ job, track, fresher: fresherTitle.test(job.title || ""), big: massRecruiter.test(job.company || ""),
      priority: PRIORITY_TRACKS.includes(track) }))
    // In the priority tracks (Data Science, Data Analyst) an ordinary title at a
    // smaller company is worth a look too: "Data Analyst" often takes 0–2 or 0–3 years
    // without saying so in the title. These leads are few, and they come first.
    .filter(({ job, fresher, big, priority }) => fresher || (!big && (priority || entryTitle.test(job.title || ""))))
    .sort((a, b) => (b.priority - a.priority) || (b.fresher - a.fresher) || (a.big - b.big) || (b.job.checkedAt - a.job.checkedAt));
}

const outcomeOf = (job) => visible(job) ? "published" : job.status === "rejected" ? "rejected" : "held";

export async function getBrief(db, env, now = Date.now()) {
  const rows = (await db.prepare(`SELECT id,status,payload FROM jobs WHERE status IN ('verified','review')
    ORDER BY checked_at DESC LIMIT 4000`).all()).results.map(decode);
  const live = rows.filter((job) => visible(job, now));
  const held = rows.filter((job) => job.official && job.status === "review" && !visible(job, now));
  const leads = agentLeads(rows, env, now);
  const submitted = (await db.prepare(`SELECT id,status,payload FROM jobs WHERE json_extract(payload,'$.foundBy')=?
    AND checked_at>=? ORDER BY checked_at DESC LIMIT 200`).bind(AGENT, now - 14 * DAY).all()).results.map(decode);
  const usage = (await searchUsage(db, env, now)).agent;
  // Employers 1St-Role watches whose careers pages list vacancies in our tracks and
  // that the agent has not opened in the last 20 hours.
  const pageOf = (c) => String(c.careers_url || c.website).replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
  // Companies on a hiring system that 1St-Role reads as data (Keka) need no visit:
  // every vacancy, with its experience range and date, is already read exactly.
  // Companies seen hiring in the priority tracks come first.
  const watched = (await db.prepare(`SELECT name, website, careers_url, json_extract(payload,'$.dataEmployer') AS dataEmployer
    FROM companies WHERE status='ok' AND json_extract(payload,'$.structured') IS NULL
    AND COALESCE(json_extract(payload,'$.agentReadAt'),0)<?
    ORDER BY (json_extract(payload,'$.dataEmployer') IS NOT NULL) DESC, checked_at DESC`).bind(now - COMPANY_REREAD).all()).results
    .filter((c, i, list) => list.findIndex((other) => pageOf(other) === pageOf(c)) === i);
  const priorityFirst = (jobs) => [...jobs.filter((job) => PRIORITY_TRACKS.includes(job.track)), ...jobs.filter((job) => !PRIORITY_TRACKS.includes(job.track))];
  const reasons = {};
  for (const job of held) reasons[job.reason] = (reasons[job.reason] || 0) + 1;
  return {
    goal: "Find full-time IT jobs in India that freshers can apply for (0 years, or a range of 0–1, 0–2 or 0–3 years), posted in the last few days, on the employer's own website or its own hiring system. Submit each with submit_job.",
    tracks: TRACKS,
    // The owner's main priority. Their leads and companies are listed first in
    // every list below: work them first, and search for them most.
    priority_tracks: PRIORITY_TRACKS,
    rules: [
      `${PRIORITY_TRACKS.join(" and ")} come first: fresher jobs in these two tracks are 1St-Role's main priority.`,
      "The job page must be on the company's own website or its hiring system (Greenhouse, Lever, Zoho Recruit, Keka, Darwinbox, Workday and the like). Never LinkedIn, Naukri, Indeed, Internshala or other job sites, blogs or 'job alert' sites.",
      "The page must say freshers can apply, or 0 years / 0–1 years / 0–2 years / 0–3 years (0–2 and 0–3 year jobs are shown marked with their range). '0–4 years', '1+ years', '1–3 years' and similar are held.",
      `The employer must have posted it within ${MAX_POSTED_DAYS} days. Prefer jobs from the last 7 days; give the posted date shown on the page.`,
      "Full-time, in India (or remote from India). Not an internship, apprenticeship, contract, freelance or part-time role.",
      "No fee, deposit, training charge, bond or keeping original certificates.",
      "Copy passages exactly as they appear on the page; 1St-Role checks them word for word.",
    ],
    submissions_today: usage,
    live_jobs: live.map(brief),
    // 1St-Role re-reads jobs from company pages and hiring systems every hour itself.
    // Jobs a person approved by hand from an alert are not re-read: after 2 days
    // the agent opens their company page to see whether they are still open.
    live_jobs_to_recheck: live.filter((job) => !job.provider && job.applyRoute !== "linkedin" &&
      validHTTPS(job.companyApplyUrl) && now - (job.staffCheckedAt || 0) > 2 * DAY)
      .map((job) => ({ ...brief(job), url: job.companyApplyUrl })),
    held_only_for_full_time: priorityFirst(held.filter((job) => heldOnlyForFullTime(job, now))).map(brief),
    // Sites a program found (from a name in a job alert, a search or a blog link).
    // Their jobs pass every rule but stay hidden until the site is confirmed, once,
    // as the employer's own.
    companies_to_confirm: (await companiesToConfirm(db, now)).slice(0, 30)
      .map(({ waitingSince, ...company }) => company),
    held_reasons: reasons,
    companies_waiting: watched.length,
    watched_companies_with_openings: watched.slice(0, 150).map((c) => ({ company: c.name, careers_url: c.careers_url || c.website,
      ...(c.dataEmployer ? { priority_track: true } : {}) })),
    leads_waiting: leads.length,
    leads_to_find_on_company_sites: leads.slice(0, 100).map(({ job, track, fresher, big, priority }) => ({
      job_id: job.id, company: job.company, title: job.title, track, location: job.location,
      ...(priority ? { priority_track: true } : {}),
      seen_on: job.source || job.discoveryUrl, ...(linkedInJobUrl(job.discoveryUrl) ? { linkedin_job: true } : {}),
      ...(fresher ? { fresher_in_title: true } : {}), ...(big ? { large_employer: true } : {}),
      ...(fresher && linkedInJobUrl(job.discoveryUrl)
        ? { if_not_on_company_site: "publish_linkedin_job with the company's own website (do not park it)" } : {}),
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
  // A company on Keka is read by 1St-Role itself, with the employer's own experience
  // range and posting date. The company joins the watched list; nothing is submitted.
  const account = tenantOf(url);
  if (account?.system === "keka") {
    const added = await addCompany(db, { name: company, website: account.origin + "/", careersUrl: account.careersUrl, source: "agent" });
    return { outcome: "read_by_1st_role", job_id: await digest(url.split(/[?#]/)[0]),
      reason: "This company uses Keka. 1St-Role reads its whole vacancy list itself every few hours, with the employer's own experience range and posting date, and shows every vacancy that fits. " +
        (added ? "The company is now on the watched list." : "The company is already watched.") + " Do not submit Keka pages; move on." };
  }
  if (excerpt.length < MIN_EXCERPT) fail(`description_excerpt must be at least ${MIN_EXCERPT} characters copied from the page.`);
  if (!quote) fail("experience_quote is required: the exact sentence that says freshers, 0–1, 0–2 or 0–3 years can apply.");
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
  const signs = jobSiteSigns(page.html, page.url);
  if (signs.length >= 2)
    fail(`This page is on a job site, not an employer's own site (${signs.join("; ")}). Find the job on the website of the company that is hiring.`);
  // Jobs some hiring systems keep as data (Zoho Recruit) count as page text.
  const pageText = plain(page.html) + " " + embeddedJobText(page.html);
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
  job = { ...job, firstFoundAt: before?.firstFoundAt || now, origin: before?.origin || "agent" };
  if (fullTimeReason && heldOnlyForFullTime({ ...job, ...assess(job), status: "review" }, now))
    job = { ...job, fullTimeConfirmed: { by: AGENT, at: now, hash: job.hash, reason: fullTimeReason } };
  job = decide(job);
  await save(db, job);
  await recordSource(db, job.id, url, "official");
  if (job.status !== "rejected") await absorbLeads(db, job);
  if (validHTTPS(careersUrl) && companyLink(careersUrl))
    await addCompany(db, { name: company, website: careersUrl, careersUrl, source: "agent" });
  // The agent read this employer's page and its job went live: that vouches for a
  // company a program had found.
  if (visible(job, now)) {
    const watched = await companyOfPage(db, url);
    if (watched && !employerConfirmed(watched)) await confirmEmployer(db, watched.id, AGENT, now);
  }
  return { outcome: outcomeOf(job), reason: job.reason, job_id: job.id, track: job.track || null,
    posted: job.postedDate || null };
}

// The agent looked at a company a program found and says whether the site is the
// employer's own. Yes: its waiting jobs are read again now and shown if every rule
// still passes. No: the site leaves the watched list and its jobs are removed.
export async function confirmEmployerSite(db, env, input, now = Date.now()) {
  const reason = text(input.reason, 500);
  if (typeof input.employer !== "boolean") fail("employer must be true or false.");
  if (reason.length < 10) fail("Say what you saw on the site, in one sentence.");
  const company = await db.prepare("SELECT id,name,website,source,status,payload FROM companies WHERE id=?")
    .bind(text(input.company_id, 200)).first();
  if (!company) fail("No company with that company_id.");
  if (!input.employer) {
    await dropCompany(db, company.id, "The research agent found this is not an employer's own site: " + reason, now);
    return { outcome: "dropped", company: company.name, jobs_removed: await dropBoardJobs(db, now) };
  }
  if (company.status === "not-employer") fail("This site was already found not to be an employer.");
  await confirmEmployer(db, company.id, AGENT, now);
  const rows = (await db.prepare(`SELECT id,status,payload FROM jobs WHERE status='review'
    AND json_extract(payload,'$.companyId')=? AND json_extract(payload,'$.employerUnconfirmed')=1 LIMIT 20`).bind(company.id).all()).results;
  const jobs = [];
  for (const row of rows) {
    const { employerUnconfirmed, ...old } = decode(row);
    const onBoard = ["greenhouse", "lever", "workable", "ashby", "smartrecruiters", "oracle"].includes(old.provider) && old.board && old.requisitionId;
    let job;
    try {
      job = onBoard ? await inspectATSRequisition(old.provider, old.board, old.requisitionId, old.company, old.careerUrl)
        : old.provider === "official-page" ? await recheckOfficialPage(old, env) : null;
    } catch (error) {
      jobs.push({ job_id: old.id, title: old.title, outcome: "held", reason: "1St-Role could not re-read it: " + error.message });
      continue;
    }
    // Other kinds of job are read again by the next hourly run.
    if (!job) continue;
    job = decide(carryOver(old, keepFullTime(old, { ...job, research: old.research, foundBy: old.foundBy })));
    const saved = await db.prepare("UPDATE jobs SET status=?,checked_at=?,payload=? WHERE id=? AND payload=?")
      .bind(job.status, job.checkedAt, JSON.stringify(job), row.id, row.payload).run();
    // Changed meanwhile by the hourly run: that run judges it with the company confirmed.
    jobs.push(saved.meta.changes ? { job_id: row.id, title: job.title, outcome: outcomeOf(job), reason: job.reason }
      : { job_id: row.id, title: job.title, outcome: "held", reason: "It is being re-read by the hourly run." });
  }
  return { outcome: "confirmed", company: company.name, jobs };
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
    // A vacancy on an Oracle careers site is drawn by JavaScript: its text comes from the site's own list.
    page = (await oracleJobPage(url, env)) || (await readPublicPage(url, env));
  } catch (error) {
    if (error instanceof BlockedError) {
      const marked = await markAgentRead(db, [url], now, { blocked: true });
      fail("The site refuses automated reading (robots.txt), so 1St-Role cannot use it." +
        (marked ? " The company is now marked blocked and leaves your list." : ""));
    }
    fail("Could not open the page: " + error.message);
  }
  await markAgentRead(db, [url, page.url], now);
  const html = String(page.html);
  const lines = plain(html.replace(/<(nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<\/(?:p|div|li|h[1-6]|tr|section|article|header|footer|ul|ol|table)>|<br\s*\/?>/gi, (tag) => tag + BREAK))
    .split(BREAK).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  const embedded = embeddedJobText(html);
  // Zoho Recruit list pages do not link each job; its own page is /jobs/Careers/<id>/<title>.
  const zohoPages = /zohorecruit\.|\/jobs\/Careers\b/i.test(page.url) ? zohoJobs(html).filter((job) => /^\d+$/.test(job.identifier))
    .map((job) => ({ url: new URL(`/jobs/Careers/${job.identifier}/${job.title.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")}`, page.url).href,
      text: job.title.slice(0, 80) })) : [];
  const full = lines.join("\n") + (embedded ? "\n\nJobs listed in this page's data (hiring system):\n" + embedded : "");
  const offset = Math.max(0, Number(input.offset) || 0);
  const links = [...zohoPages];
  const seen = new Set(zohoPages.map((link) => link.url));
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
    dates_on_page: [...datesIn(plain(html))].sort().slice(-15),
    structured_job_postings: jobObjects(html).slice(0, 20).map((job) => ({
      title: job.title, date_posted: job.datePosted || null, valid_through: job.validThrough || null,
      employment_type: job.employmentType || null })),
    text: full.slice(offset, offset + PAGE_CHUNK),
    text_length: full.length,
    ...(full.length > offset + PAGE_CHUNK ? { next_offset: offset + PAGE_CHUNK } : {}),
    // Links come with the first part only: job and careers links, then a few others.
    ...(offset ? {} : { links: [...links.filter(jobby).slice(0, 80), ...links.filter((link) => !jobby(link)).slice(0, 10)] }),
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
  // A job on the employer's own page, or on its board at a hiring system (Lever, Greenhouse...).
  const onBoard = ["greenhouse", "lever", "workable", "ashby", "smartrecruiters", "oracle"].includes(old.provider) && old.board && old.requisitionId;
  if (old.provider !== "official-page" && !onBoard) fail("Only jobs read from a company's own page or its hiring-system board can be confirmed here.");
  if (!heldOnlyForFullTime(old, now)) fail("This job is not held only because its page does not say full-time.");
  let job;
  try {
    job = onBoard ? await inspectATSRequisition(old.provider, old.board, old.requisitionId, old.company, old.careerUrl)
      : await recheckOfficialPage(old, env);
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
    if (recruiterCompany.test(name)) {
      results.push({ name, website, result: "not added: a job-advertising or staffing company, not an employer" });
      continue;
    }
    if (!name || !validHTTPS(website) || !companyLink(website)) {
      results.push({ name, website, result: "invalid: needs a name and the company's own https website" });
      continue;
    }
    const added = await addCompany(db, { name, website, careersUrl: validHTTPS(careers) && companyLink(careers) ? careers : null, source: "agent" });
    results.push({ name, website, result: added ? "added" : "already watched (or not an employer site)" });
  }
  return { added: results.filter((r) => r.result === "added").length, results };
}

// What the agent found when it looked for a lead on the company's own site.
const LEAD_OUTCOMES = {
  not_on_company_site: null,
  not_fresher: "The company's own page asks for experience.",
  closed: "The vacancy is closed or no longer listed.",
  not_a_real_vacancy: "Not a genuine vacancy (training seller, consultancy for an unnamed client, fee, or an article).",
  outside_tracks_or_india: "Outside our IT tracks or outside India.",
};
export async function reportLead(db, input, now = Date.now()) {
  const outcome = text(input.outcome, 40), note = text(input.note, 300);
  if (!(outcome in LEAD_OUTCOMES)) fail("outcome must be one of: " + Object.keys(LEAD_OUTCOMES).join(", ") + ".");
  if (note.length < 10) fail("note: say in a sentence what you found.");
  const row = await db.prepare("SELECT id,status,payload FROM jobs WHERE id=?").bind(text(input.job_id, 300)).first();
  if (!row) fail("No job with that job_id.");
  const old = decode(row);
  if (old.official || old.status !== "review") fail("Only waiting leads can be reported.");
  const tried = { at: now, outcome, note };
  const job = LEAD_OUTCOMES[outcome]
    ? { ...old, status: "rejected", agentTried: tried, reason: "Research agent: " + LEAD_OUTCOMES[outcome] + " " + note }
    : { ...old, agentTried: tried };
  await replace(db, job, row.payload);
  // The same job often arrives again from another alert: it gets the same outcome.
  const twins = (await db.prepare(`SELECT id,status,payload FROM jobs WHERE status='review' AND id<>?
    AND json_extract(payload,'$.company')=?`).bind(old.id, old.company || "").all()).results
    .filter((other) => { const twin = decode(other); return !twin.official && leadKey(twin) === leadKey(old); });
  for (const other of twins) {
    const twin = decode(other);
    await db.prepare("UPDATE jobs SET status=?,payload=? WHERE id=? AND payload=?")
      .bind(job.status, JSON.stringify({ ...twin, status: job.status, agentTried: tried, ...(LEAD_OUTCOMES[outcome] ? { reason: job.reason } : {}) }),
        other.id, other.payload).run();
  }
  return { outcome: LEAD_OUTCOMES[outcome] ? "lead_closed" : "lead_parked_for_7_days", job_id: job.id,
    ...(twins.length ? { duplicates_handled: twins.length } : {}) };
}

// A LinkedIn job from a job alert whose company has no own job page. It is
// published for 7 days, with LinkedIn as the apply link, only when the title says
// it is for freshers and the company's own website is real: it names the company
// and links to the company's LinkedIn page or LinkedIn jobs.
export async function publishLinkedInJob(db, env, input, now = Date.now()) {
  const website = text(input.company_website, 2000), note = text(input.note, 300);
  const row = await db.prepare("SELECT id,status,payload FROM jobs WHERE id=?").bind(text(input.job_id, 300)).first();
  if (!row) fail("No job with that job_id.");
  const old = decode(row);
  if (old.official || old.status !== "review" || !linkedInJobUrl(old.discoveryUrl))
    fail("Only a waiting LinkedIn lead (linkedin_job in get_brief) can be published this way.");
  if (leadExclusion(old) || leadTooOld(old, env, now)) fail("This lead is too old or its title rules it out.");
  const track = TRACKS.includes(old.track) ? old.track : roleFor(old.title || "", old.description || "");
  if (!track) fail("The title is outside our IT tracks.");
  if (!fresherTitle.test(old.title || ""))
    fail("The LinkedIn title does not say it is for freshers (fresher, trainee, graduate, entry level, 0-1 years). Find the job on the company's own site instead, or report_lead.");
  // The same company and title already live (often reposted for several cities):
  // this lead is closed as a copy instead of being shown twice.
  const twinLive = (await db.prepare(`SELECT id,status,payload FROM jobs WHERE status='verified' AND id<>?
    AND lower(json_extract(payload,'$.company'))=lower(?)`).bind(old.id, old.company || "").all()).results
    .map(decode).find((other) => leadKey(other) === leadKey(old) && visible(other, now));
  if (twinLive) {
    await replace(db, { ...old, status: "rejected", agentTried: { at: now, outcome: "duplicate", note },
      reason: "Research agent: the same job is already live (" + twinLive.id + ")." }, row.payload);
    return { outcome: "duplicate_of_live_job", job_id: old.id, live_job_id: twinLive.id };
  }
  if (!indiaPlace.test(old.location || "")) fail("The lead's location is not in India.");
  if (!validHTTPS(website) || !companyLink(website)) fail("company_website must be the company's own https website.");
  const ticket = await spendSearch(db, env, "agentPages", website + " " + now, { now });
  if (!ticket.ok) fail("Today's page-reading limit is used up.");
  let page;
  try {
    page = await readPublicPage(website, env);
  } catch (error) {
    fail(error instanceof BlockedError ? "The site refuses automated reading, so 1St-Role cannot check the company." : "Could not open the website: " + error.message);
  }
  // A job site that posts on LinkedIn under its own name is not the employer.
  const siteSigns = jobSiteSigns(page.html, page.url);
  if (siteSigns.length >= 2)
    fail(`That website is a job site, not an employer (${siteSigns.join("; ")}). Close this lead with report_lead (not_a_real_vacancy).`);
  const pageText = plain(page.html);
  const named = isEmployerPage(page.url, old.company) || squash(pageText).includes(squash(old.company || "-"));
  if (!named) fail(`The website does not name ${old.company}. Give the company's own website.`);
  const linkedin = [...String(page.html).matchAll(/href=["'](https:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/(?:company|jobs)\/[^"'#?]+)/gi)]
    .map((match) => match[1])[0];
  if (!linkedin) fail("The website has no link to the company's LinkedIn page, so the LinkedIn job cannot be tied to it. Try the home page or careers page.");
  let job = {
    ...old, track, applyRoute: "linkedin", companyCareersUrl: page.url, companyApplyUrl: undefined,
    reviewTier: "staff-checked", leadChecks: { linkOpen: true, companyReal: true, fresher: true, india: true },
    indiaEligible: true, active: true, staffCheckedAt: now, checkedAt: now, reviewedBy: AGENT,
    linkedinRouteCheck: { by: AGENT, link: linkedin, at: now },
    agentCheck: { website: page.url, linkedin, fresherEvidence: old.title, note },
  };
  job = { ...job, ...assess(job, now) };
  delete job.eligibleForApproval;
  await replace(db, job, row.payload);
  await addCompany(db, { name: old.company, website: page.url, careersUrl: null, source: "agent" });
  // Other waiting copies of this lead (same company and title) are closed.
  if (visible(job, now)) {
    const twins = (await db.prepare(`SELECT id,status,payload FROM jobs WHERE status='review' AND id<>?
      AND lower(json_extract(payload,'$.company'))=lower(?)`).bind(old.id, old.company || "").all()).results
      .filter((other) => { const twin = decode(other); return !twin.official && leadKey(twin) === leadKey(old); });
    for (const other of twins)
      await db.prepare("UPDATE jobs SET status='rejected',payload=? WHERE id=? AND payload=?")
        .bind(JSON.stringify({ ...decode(other), status: "rejected", reason: "Research agent: the same job is already live (" + job.id + ")." }),
          other.id, other.payload).run();
  }
  return { outcome: outcomeOf(job), reason: job.reason, job_id: job.id };
}

export { ToolError };
