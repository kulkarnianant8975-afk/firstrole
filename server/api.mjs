import {collectLeads, recordSource} from "./collection.mjs";
import { assess, visible, keepFullTime, heldOnlyForFullTime, heldOnlyForEmployerCheck, leadExclusion, leadTooOld, postedTooLongAgo, validHTTPS, companyLink, linkedInJobUrl, TRACKS, MAX_AGE, LEAD_MAX_AGE, carryOver, FULL_TIME_UNSTATED } from "./policy.mjs";
import {
  registry,
  discoverCompany,
  discoverWeb,
  webSearchParams,
  inspectOne,
  inspectATSRequisition,
  read,
} from "./providers.mjs";
import { recheckOfficialPage } from "./lead-research.mjs";
import { inspectKeka } from "./hiring-systems.mjs";
import { searchDown } from "./search-status.mjs";
import { spendSearch, searchUsage } from "./search-budget.mjs";
import { companyStats, linkedinApplyLinks, confirmEmployer } from "./company-finder.mjs";
import { aiConfigured, aiProviders } from "./ai-reader.mjs";
import { browserConfigured, readPublicPage } from "./page-reader.mjs";
import { handleStudent, applicationsFor, resumeInfo, MAX_RESUME_BYTES } from "./student.mjs";
import { alertsConfigured } from "./job-alerts.mjs";
import { recordStudent, listStudents, registrationNoticesConfigured } from "./registrations.mjs";
import { consentFor, handleAccount } from "./account.mjs";
import { handleNotifications, unreadCount, sendNotice, recentNotices, deliverPush, pushConfigured } from "./notifications.mjs";
import { POLICY_VERSION } from "./legal.mjs";
import { agentReport } from "./agent-report.mjs";
// The same discovery query returns mostly the same results within a day.
const REPEAT_SEARCH_MS = 20 * 60 * 60 * 1000;
import { billingConfigured, cancelRenewing, freeAccess, handleBilling, monthlyPrice, subscriptionFor } from "./billing.mjs";
const json = (body, status = 200) =>
  Response.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
const decode = (row) => ({ ...JSON.parse(row.payload), id: row.id });
const err = (message, status = 400) =>
  Object.assign(new Error(message), { status });
async function all(db, sql, ...params) {
  return (
    await db
      .prepare(sql)
      .bind(...params)
      .all()
  ).results;
}
async function insertJob(db, job) {
  await db
    .prepare(
      "INSERT INTO jobs (id,status,checked_at,payload) VALUES (?,?,?,?) ON CONFLICT(id) DO NOTHING",
    )
    .bind(job.id, job.status, job.checkedAt, JSON.stringify(job))
    .run();
}
async function jobRow(db, id) {
  const row = await db
    .prepare("SELECT * FROM jobs WHERE id=?")
    .bind(id)
    .first();
  if (!row) throw err("Job not found.", 404);
  return row;
}
async function jobBy(db, id) {
  return decode(await jobRow(db, id));
}
async function replaceJob(db, job, previous) {
  const result = await db.prepare(
    "UPDATE jobs SET status=?,checked_at=?,payload=? WHERE id=? AND payload=?",
  ).bind(job.status, job.checkedAt, JSON.stringify(job), job.id, previous.payload).run();
  return Boolean(result.meta.changes);
}
async function trackCoverage(db, now) {
  const rows = await all(db, `SELECT json_extract(payload,'$.track') AS track,
    COUNT(*) AS leads,
    SUM(CASE WHEN json_extract(payload,'$.independentCheck')=1 THEN 1 ELSE 0 END) AS matched,
    SUM(CASE WHEN status='review' THEN 1 ELSE 0 END) AS held,
    SUM(CASE WHEN status='rejected' THEN 1 ELSE 0 END) AS rejected,
    SUM(CASE WHEN status='verified' AND checked_at>=? THEN 1 ELSE 0 END) AS verified
    FROM jobs GROUP BY track`, now - MAX_AGE);
  return TRACKS.map(track => rows.find(row => row.track === track) ||
    { track, leads: 0, matched: 0, held: 0, rejected: 0, verified: 0 });
}
function connection(env, usage, companies = {}) {
  const count = registry(env).length;
  const searches = usage
    ? ` Searches today: discovery ${usage.discovery.today}/${usage.discovery.limit}, research ${usage.research.today}/${usage.research.limit}, company finder ${usage.companies.today}/${usage.companies.limit}; ${usage.discovery.last30Days + usage.research.last30Days + usage.companies.last30Days} in the last 30 days.`
    : "";
  const watched = Object.values(companies).reduce((total, n) => total + n, 0);
  return [
    {
      id: "web",
      name: "Web discovery",
      detail: env.BRAVE_SEARCH_API_KEY
        ? "Admin-connected index search across LinkedIn, Naukri and public career pages; search coverage is still partial." + searches
        : "Requires an administrator-configured backend search provider. Students do not enter provider keys.",
      state: env.BRAVE_SEARCH_API_KEY ? "Configured" : "Not connected",
    },
    {
      id: "ats",
      name: "Company careers",
      detail: `${count} approved employer ${count === 1 ? "source" : "sources"} · Greenhouse, Lever, Workable and career pages`,
      state: count ? "Configured" : "Needs company setup",
    },
    {
      id: "companies",
      name: "Company finder",
      detail: `${watched} companies watched; careers pages are read weekly. ` +
        `${companies.ok || 0} with jobs, ${companies["no-jobs"] || 0} without current jobs, ` +
        `${companies["no-careers"] || 0} without a careers page, ${companies.blocked || 0} that refuse automated reading, ` +
        `${companies.new || 0} not read yet.` +
        (browserConfigured(env) ? " JavaScript pages open in a headless browser." : " No headless browser configured."),
      state: watched ? "Configured" : "Needs company setup",
    },
    {
      id: "ai",
      name: "AI reading",
      detail: aiConfigured(env)
        ? `Reads job pages without structured data and copies the exact experience sentence. Order: ${aiProviders(env).map((p) => (p === "gemini" ? "Gemini" : "Claude")).join(", then ")}, then wait for tomorrow. ${usage ? `Pages today: ${usage.ai.today}/${usage.ai.limit}.` : ""}`
        : "Add GEMINI_API_KEY (free tier) and optionally ANTHROPIC_API_KEY as a backup to read job pages that have no structured data.",
      state: aiConfigured(env) ? "Configured" : "Not connected",
    },
    {
      id: "happenstance",
      name: "Happenstance",
      detail: "Company contacts and supported introduction paths",
      state: env.HAPPENSTANCE_API_KEY
        ? Number(env.HAPPENSTANCE_DAILY_LIMIT) > 0
          ? "Configured"
          : "Set request budget"
        : "Not connected",
    },
  ];
}
// What 1St-Role checked this week, shown to every signed-in user. "Blocked" means
// a job that reached us as a fresher lead but asked for experience or was senior.
async function trustStats(db, now = Date.now()) {
  const since = now - 7 * 24 * 60 * 60 * 1000;
  const row = await db.prepare(`SELECT
      SUM(CASE WHEN COALESCE(json_extract(payload,'$.research.checkedAt'),checked_at)>=? THEN 1 ELSE 0 END) AS checked,
      SUM(CASE WHEN status='rejected' AND COALESCE(json_extract(payload,'$.research.checkedAt'),checked_at)>=?
        AND (json_extract(payload,'$.reason') LIKE '%year%' OR json_extract(payload,'$.reason') LIKE '%experienced%'
          OR json_extract(payload,'$.reason') LIKE '%senior%') THEN 1 ELSE 0 END) AS blocked
    FROM jobs`).bind(since, since).first();
  // The same count as the staff list of watched companies: merged duplicates and
  // sites that turned out not to be employers are not watched.
  const companies = await db.prepare("SELECT COUNT(*) AS n FROM companies WHERE status NOT IN ('duplicate','not-employer')").first();
  return { checkedThisWeek: row?.checked || 0, blockedThisWeek: row?.blocked || 0, companiesWatched: companies?.n || 0 };
}

// Students see who works in the field, never contact details or network data.
function studentReferral(data) {
  const people = Array.isArray(data.people) ? data.people : [];
  return {
    id: data.id, company: data.company, jobId: data.jobId, status: data.status, message: data.message,
    createdAt: data.createdAt,
    people: people.map((person) => ({
      person_id: person.person_id, name: person.name, headline: person.headline,
      current_title: person.current_title, current_company: person.current_company, linkedin_url: person.linkedin_url,
    })),
  };
}
const REFERRAL_CACHE_MS = 14 * 24 * 60 * 60 * 1000;

const DAILY_OWNER = "__firstrole_daily__";
const SEARCH_INTERVAL_HOURS = 4;
const MAX_TASKS_PER_RUN = 600;
const defaultPreferences = { track: null, location: "", remote: false };

function configuredValues(value) {
  return typeof value === "string"
    ? value.split(",").map((entry) => entry.trim()).filter(Boolean)
    : [];
}

export function isStaff(request, env) {
  const id = request.headers.get("oai-authenticated-user-id");
  if (!id) return false;
  const email = request.headers.get("oai-authenticated-user-email")?.toLowerCase();
  return configuredValues(env.FIRSTROLE_STAFF_IDS).includes(id) ||
    Boolean(email && configuredValues(env.FIRSTROLE_STAFF_EMAILS)
      .some((allowed) => allowed.toLowerCase() === email));
}

function discoveryTasks(env, scheduledSlot) {
  const tasks = [];
  if (env.BRAVE_SEARCH_API_KEY) {
    for (const track of TRACKS) {
      tasks.push({ type: "web", track, label: `Search · ${track}` });
      if (scheduledSlot !== undefined) {
        const regions = ["Pune", "Bengaluru", "Hyderabad", "Chennai", "Noida", "Mumbai", "Maharashtra", "Delhi NCR"];
        const domains = [
          "linkedin.com",
          "naukri.com",
          "boards.greenhouse.io",
          "jobs.lever.co",
          "apply.workable.com",
          "jobs.ashbyhq.com",
          "jobs.smartrecruiters.com",
        ];
        const slot = Math.floor(scheduledSlot / 4);
        const domain = domains[slot % domains.length];
        // Search results expose multiple pages. Rotate each portal/ATS through pages
        // across scheduled windows so a single high-volume query cannot monopolize
        // the first page of results.
        const offset = Math.floor(slot / domains.length);
        tasks.push({ type: "web", track, domain, offset, label: `${domain} · ${track} · page ${offset + 1}` });
        const region = regions[(slot + Math.floor(Date.now() / 86400000)) % regions.length];
        tasks.push({ type: "web", track, region, label: `${region} · ${track}` });
      }
    }
  }
  for (const company of registry(env).filter(source =>
    source.provider !== "official-html" || /^\/(?:[a-z0-9_.-]+\/)*$/i.test(source.postingPath || "")))
    tasks.push({ type: "company", company, label: `Official careers · ${company.company}` });
  return tasks;
}

async function createRun(db, id, owner, tasks, env = {}) {
  if (!tasks.length)
    throw err("No employer sources are configured. Staff must add approved company sources before discovery can run.", 409);
  const now = Date.now();
  const events = !env.BRAVE_SEARCH_API_KEY ? [{
    label: "Web discovery · backend provider not configured",
    status: "unavailable",
    message: "Broad web discovery was not run: the administrator has not configured a backend search provider. Employer feeds and alerts do not provide complete India-wide coverage.",
    count: 0,
    time: now,
  }] : [];
  await db.prepare(
    "INSERT INTO runs (id,owner,status,created_at,updated_at,lease_until,step,payload) VALUES (?,?,?,?,?,0,0,?) ON CONFLICT DO NOTHING",
  ).bind(id, owner, "running", now, now,
    JSON.stringify({ id, tasks, events, total: tasks.length })).run();
  const row = await db.prepare(
    "SELECT * FROM runs WHERE owner=? AND status='running' ORDER BY created_at ASC LIMIT 1",
  ).bind(owner).first();
  if (row) return row;
  return db.prepare("SELECT * FROM runs WHERE id=? AND owner=?").bind(id, owner).first();
}

// Adds when 1St-Role first found each job, for jobs whose employer gives no posted date.
async function withFoundAt(db, jobs) {
  if (!jobs.length) return jobs;
  const rows = await all(db, `SELECT job_id, MIN(first_seen_at) AS found FROM job_sources WHERE job_id IN (${
    jobs.map(() => "?").join(",")}) GROUP BY job_id`, ...jobs.map((job) => job.id));
  const found = new Map(rows.map((row) => [row.job_id, row.found]));
  return jobs.map((job) => found.has(job.id) ? { ...job, foundAt: found.get(job.id) } : job);
}

async function executeTask(db, env, task) {
  if (task.type === "coverage") {
    return {
      jobs: [],
      partial: true,
      failures: [{ source: "public-web-search", retryable: false }],
      coverage: "Broad web discovery was not run: the administrator has not configured a backend search provider. Employer feeds and alerts do not provide complete India-wide coverage.",
    };
  }
  if (task.type === "recheck") {
    const previous = await jobRow(db, task.jobId);
    const old = decode(previous);
    const company = registry(env).find((source) =>
      source.provider === old.provider && (source.board === old.board || (source.provider === "official-html" && source.careerUrl === old.careerUrl)));
    try {
      let fresh = old.provider === "official-page"
        ? await recheckOfficialPage(old, env)
        : old.provider === "keka"
        ? await inspectKeka(old.board, old.requisitionId, old.company, old.careerUrl, env, old.hash)
        : company
        ? await inspectOne(company, old.requisitionId)
        : old.provider && old.board && old.requisitionId && old.provider !== "official-html"
          ? await inspectATSRequisition(old.provider, old.board, old.requisitionId, old.company, old.careerUrl)
          : (() => { throw new Error("The approved employer source is no longer configured."); })();
      // Who found the job and when it was first found stay with it through every re-read.
      fresh = carryOver(old, keepFullTime(old, fresh));
      const autoApprove = env.FIRSTROLE_AUTO_APPROVE_OFFICIAL === "1" &&
        assess(fresh).eligibleForApproval === true;
      fresh.staffReviewed = autoApprove || Boolean(old.staffReviewed && old.hash && old.hash === fresh.hash);
      if (fresh.staffReviewed) fresh.reviewedBy = autoApprove && !old.reviewedBy ? "auto-official-policy" : old.reviewedBy;
      fresh = { ...fresh, ...assess(fresh) };
      await replaceJob(db, fresh, previous);
      return { jobs: [], coverage: fresh.reason };
    } catch (error) {
      if (error.retryable) throw error;
      await replaceJob(db, { ...old, status: "review", active: false,
        reason: "Daily recheck failed. " + error.message }, previous);
      throw error;
    }
  }
  if (task.type === "web") {
    // No search is spent while the search service refuses us (credit used up, key revoked).
    if (searchDown())
      return { jobs: [], coverage: "Skipped: " + searchDown().reason };
    const ticket = await spendSearch(db, env, "discovery", webSearchParams(task.track, task).toString(),
      { repeatWithinMs: REPEAT_SEARCH_MS });
    if (!ticket.ok)
      return { jobs: [], coverage: ticket.reason === "repeat"
        ? "Skipped: this exact search already ran in the last 20 hours."
        : "Skipped: today's discovery search budget is used up." };
  }
  const result = task.type === "web"
    ? await discoverWeb(task.track, env.BRAVE_SEARCH_API_KEY, registry(env), task)
    : await discoverCompany(task.company, task.retryUrls);
  for (const job of result.jobs) {
    await recordSource(db, job.id, job.officialUrl, "official");
    await recordSource(db, job.id, job.discoveryUrl, "indexed-web");
    const existing = await db.prepare("SELECT * FROM jobs WHERE id=?").bind(job.id).first();
    // A catalog scan must not replace evidence already established by a detail recheck.
    // New jobs are taken only when recently posted.
    if (!existing) {
      if (!postedTooLongAgo(job, env)) await insertJob(db, job);
    }
    else if (existing.status !== "verified" && !decode(existing).research &&
        (!decode(existing).independentCheck || job.independentCheck))
      await replaceJob(db, job, existing);
  }
  if (result.contact)
    await db.prepare(
      "INSERT INTO contacts (id,payload) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
    ).bind(result.contact.id, JSON.stringify(result.contact)).run();
  return result;
}

async function advanceRun(db, env, row) {
  if (row.status !== "running") return { id: row.id, status: row.status };
  const now = Date.now();
  const lease = await db.prepare(
    "UPDATE runs SET lease_until=?,updated_at=? WHERE id=? AND owner=? AND status='running' AND lease_until<?",
  ).bind(now + 90000, now, row.id, row.owner, now).run();
  if (!lease.meta.changes) return { id: row.id, status: "running", busy: true };
  // Read the checkpoint after acquiring the lease. A competing caller may have advanced it.
  row = await db.prepare("SELECT * FROM runs WHERE id=?").bind(row.id).first();
  const run = decode(row);
  const readyIndex = run.tasks.findIndex((item, index) =>
    index >= row.step && (!item.notBefore || item.notBefore <= now));
  if (readyIndex < 0 && row.step < run.tasks.length) {
    const nextAttemptAt = Math.min(...run.tasks.slice(row.step).map((item) => item.notBefore));
    await db.prepare("UPDATE runs SET lease_until=0 WHERE id=? AND lease_until=?")
      .bind(row.id, row.lease_until).run();
    return { id: row.id, status: "running", nextAttemptAt, step: row.step, total: run.tasks.length };
  }
  const task = run.tasks[readyIndex];
  if (readyIndex > row.step)
    [run.tasks[row.step], run.tasks[readyIndex]] = [task, run.tasks[row.step]];
  let event;
  try {
    if (!task) throw new Error("No pending source task.");
    const result = await executeTask(db, env, task);
    // Only auto-recheck leads that pass fresher/location/track policy and can qualify for approval.
    for (const job of result.jobs) {
      const alreadyQueued = run.tasks.some((candidate) => candidate.jobId === job.id);
      const qualifiable = job.eligibleForApproval ||
        assess({ ...job, independentCheck: true }).eligibleForApproval;
      if (qualifiable && job.status !== "rejected" && job.official && job.provider && job.requisitionId &&
          !alreadyQueued && run.tasks.length < MAX_TASKS_PER_RUN)
        run.tasks.push({ type: "recheck", jobId: job.id,
          label: `Recheck · ${job.company} · ${job.title}` });
    }
    const failedPages = result.failures || [];
    const retryPages = failedPages.filter(failure => failure.retryable);
    const retryDelay = Math.max(10_000 * (2 ** (task.attempt || 0)), ...retryPages.map(page => page.retryAfter));
    const retryDetails = row.owner === DAILY_OWNER && retryPages.length > 0 &&
      (task.attempt || 0) < 2 && retryDelay <= 3600000 && run.tasks.length < MAX_TASKS_PER_RUN;
    if (retryDetails)
      run.tasks.push({ ...task, retryUrls: retryPages.map(page => page.url),
        attempt: (task.attempt || 0) + 1, notBefore: Date.now() + retryDelay });
    run.total = run.tasks.length;
    const retryCoversFailures = retryDetails && retryPages.length === failedPages.length &&
      failedPages.length > 0;
    event = { label: task.label, status: result.partial ? (retryCoversFailures ? "retrying" : "error") : "complete",
      failures: failedPages,
      message: result.coverage + (retryDetails ? " Failed pages have been queued for retry." : ""),
      count: result.jobs.length, time: Date.now() };
  } catch (error) {
    const attempt = task?.attempt || 0;
    const delay = Math.max(10_000 * (2 ** attempt), error.retryAfter || 0);
    const retry = row.owner === DAILY_OWNER && task && error.retryable && attempt < 2 &&
      delay <= 60 * 60_000 && run.tasks.length < MAX_TASKS_PER_RUN;
    if (retry) run.tasks.push({ ...task, attempt: attempt + 1, notBefore: Date.now() + delay });
    run.total = run.tasks.length;
    event = { label: task?.label || "Source task", status: retry ? "retrying" : "error",
      message: (error.message || "Source unavailable.") + (retry ? " A retry is queued." : ""),
      count: 0, time: Date.now() };
  }
  run.events.push(event);
  const step = row.step + 1;
  const status = step >= run.tasks.length
    ? (run.events.some((entry) => entry.status === "error") ? "partial" : "completed")
    : "running";
  const checkpoint = await db.prepare(
    "UPDATE runs SET status=?,step=?,lease_until=0,updated_at=?,payload=? WHERE id=? AND owner=? AND lease_until=? AND step=?",
  ).bind(status, step, Date.now(), JSON.stringify(run), row.id, row.owner, row.lease_until, row.step).run();
  if (!checkpoint.meta.changes) return { id: row.id, status: "running", busy: true };
  return { id: row.id, status, event, step, total: run.tasks.length };
}

// Callable only from the authenticated staff MCP adapter. There is no public HTTP bypass.
export async function advanceDaily(env) {
  try {
    if (!env.DB) throw err("Storage is unavailable.", 503);
    const db = env.DB;
    const indiaTime = new Date(Date.now() + 330 * 60_000);
    indiaTime.setUTCHours(
      Math.floor(indiaTime.getUTCHours() / SEARCH_INTERVAL_HOURS) * SEARCH_INTERVAL_HOURS,
      0, 0, 0,
    );
    const id = "daily:" + indiaTime.toISOString().slice(0, 13);
    let row = await db.prepare(
      "SELECT * FROM runs WHERE owner=? AND status='running' ORDER BY created_at ASC LIMIT 1",
    ).bind(DAILY_OWNER).first();
    if (!row) row = await db.prepare("SELECT * FROM runs WHERE id=? AND owner=?").bind(id, DAILY_OWNER).first();
    if (!row) {
      // Only jobs read from an employer's own page can be rechecked; alert leads
      // (thousands of them) must not crowd those out of the list.
      const approved = await all(db, `SELECT * FROM jobs WHERE status IN ('verified','review')
        AND json_extract(payload,'$.official')=1 ORDER BY status DESC, checked_at ASC LIMIT 3000`);
      // A held job is read again when fresh evidence would let it through: its page
      // was read days ago, or a rule has changed since it was judged. Without this
      // such a job waited for ever, because old evidence alone kept it off this list.
      const withFreshEvidence = (job) => assess({ ...job, checkedAt: Date.now(), independentCheck: true });
      const rechecks = approved.map(decode)
        // Also a job that would be held only because its page never says full-time:
        // once it has its second check, the research agent can confirm it.
        .filter((job) => job.official && job.provider && job.requisitionId &&
          (job.status === "verified" || job.eligibleForApproval ||
            withFreshEvidence(job).eligibleForApproval ||
            (!job.independentCheck && withFreshEvidence(job).reason === FULL_TIME_UNSTATED)))
        .slice(0, 400).map((job) => ({ type: "recheck", jobId: job.id,
          label: `Recheck · ${job.company} · ${job.title}` }));
      row = await createRun(db, id, DAILY_OWNER, [...rechecks, ...discoveryTasks(env, indiaTime.getUTCHours())], env);
    }
    const outcome = await advanceRun(db, env, row);
    const resumedOlderRun = row.id !== id && ["completed", "partial"].includes(outcome.status);
    return json({ ...outcome, day: row.id.slice("daily:".length, "daily:".length + 10),
      ...(resumedOlderRun ? { status: "running", completedPreviousRun: row.id, resumeToday: true } : {}) });
  } catch (error) {
    return json({ error: error.message || "Daily search could not finish." }, error.status || 500);
  }
}

export async function handleAPI(request, env) {
  try {
    if (!env.DB)
      throw err(
        "Storage is not available. Contact the workspace administrator.",
        503,
      );
    // Counts only, for the sign-in page; no job or person details.
    if (new URL(request.url).pathname === "/api/public-stats" && request.method === "GET") {
      const live = (await all(env.DB, "SELECT payload, status FROM jobs WHERE status='verified' AND checked_at>=?",
        Date.now() - LEAD_MAX_AGE)).map((row) => ({ ...decode(row), status: row.status })).filter((job) => visible(job));
      return json({ ...(await trustStats(env.DB)), liveJobs: live.length });
    }
    const owner = request.headers.get("oai-authenticated-user-id");
    if (!owner) throw err("Sign in to view verified jobs and save your preferences.", 401);
    const staff = isStaff(request, env);
    const url = new URL(request.url),
      path = url.pathname;
    if (request.method !== "GET") {
      if (request.headers.get("origin") !== url.origin)
        throw err("This action must be made from this workspace.", 403);
      // A resume upload is the one request that carries a file instead of JSON.
      const upload = path === "/api/resume" && request.headers.get("content-type") === "application/pdf";
      if (!upload && !request.headers.get("content-type")?.startsWith("application/json"))
        throw err("JSON content is required.", 415);
      if (Number(request.headers.get("content-length")) > (upload ? MAX_RESUME_BYTES + 1024 : 16000))
        throw err("Request is too large.", 413);
    }
    const db = env.DB;
    // Students accept the current Terms and Privacy Policy before anything else.
    // Until they do, only consent, data download and account deletion work.
    let consent = null;
    if (!staff) {
      if (path === "/api/state" && request.method === "GET")
        await recordStudent(db, {
          owner,
          email: request.headers.get("oai-authenticated-user-email"),
          name: request.headers.get("oai-authenticated-user-name"),
        });
      if (path === "/api/consent" || path.startsWith("/api/account/"))
        return await handleAccount(request, env, { db, owner, path, cancelBilling: () => cancelRenewing(db, env, owner) });
      consent = await consentFor(db, owner);
      if (!consent.accepted) {
        if (path !== "/api/state" || request.method !== "GET")
          throw err("Please accept the Terms of Use and Privacy Policy first.", 428);
        return json({
          consentRequired: true,
          consent,
          trust: await trustStats(db),
          jobs: [], review: [], runs: [], saved: [], contacts: [], referrals: [], connections: [],
          preferences: defaultPreferences,
          pipeline: { lastCheckedAt: null, status: "not-started" },
          user: {
            name: request.headers.get("oai-authenticated-user-name") || "Student",
            ...(request.headers.get("oai-authenticated-user-email")
              ? { email: request.headers.get("oai-authenticated-user-email") }
              : {}),
            role: "student",
          },
        });
      }
    }
    if (!staff && (path.startsWith("/api/notifications") || path.startsWith("/api/push/")))
      return await handleNotifications(request, env, { db, owner, path });
    if (path === "/api/billing" || path.startsWith("/api/billing/"))
      return await handleBilling(request, env, { owner, path });
    // Students see jobs, saved jobs and contacts only with a paid subscription.
    const subscription = staff ? null : {
      ...(await subscriptionFor(db, owner)),
      configured: billingConfigured(env),
      priceInr: monthlyPrice(env),
    };
    // Founding members never pay; the open trial lasts until payments are configured.
    const free = staff ? null : await freeAccess(db, env, owner);
    if (subscription) Object.assign(subscription, free);
    const paid = staff || subscription.active || free.founding || free.trial;
    if (path === "/api/students" && request.method === "GET") {
      if (!staff) throw err("Staff access is required for this action.", 403);
      return json({ students: await listStudents(db), notices: registrationNoticesConfigured(env),
        sentNotices: await recentNotices(db), push: pushConfigured(env) });
    }
    if (path === "/api/agent" && request.method === "GET") {
      if (!staff) throw err("Staff access is required for this action.", 403);
      return json(await agentReport(db, env));
    }
    if (path === "/api/notices" && request.method === "POST") {
      if (!staff) throw err("Staff access is required for this action.", 403);
      const result = await sendNotice(db, env, { author: request.headers.get("oai-authenticated-user-email") || owner,
        body: await request.json(), policyVersion: POLICY_VERSION });
      await deliverPush(db, env).catch(() => null);
      return json(result);
    }
    if (path === "/api/applications" || path === "/api/resume" || path.startsWith("/api/resume/")) {
      if (!paid) throw err("An active 1St-Role subscription is required.", 402);
      return await handleStudent(request, env, { db, owner, path });
    }
    if (path === "/api/jobs" && request.method === "GET") {
      if (!paid) throw err("An active 1St-Role subscription is required.", 402);
      const track = url.searchParams.get("track");
      if (track && !TRACKS.includes(track)) throw err("Choose a supported role.");
      const rawLimit = Number(url.searchParams.get("limit") || 25);
      if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100)
        throw err("Page size must be between 1 and 100.");
      const cursor = url.searchParams.get("cursor");
      const separator = cursor?.indexOf(":") ?? -1;
      const checkedAt = separator > 0 ? Number(cursor.slice(0, separator)) : Number.MAX_SAFE_INTEGER;
      const jobId = separator > 0 ? cursor.slice(separator + 1) : "";
      if (cursor && (separator < 1 || !Number.isSafeInteger(checkedAt) || !jobId || jobId.length > 250))
        throw err("Invalid jobs cursor.");
      const now = Date.now();
      // Staff-checked jobs last 7 days; visible() applies each tier's own limit.
      const rows = await all(db, `SELECT * FROM jobs WHERE status='verified' AND checked_at>=?
        AND (checked_at<? OR (checked_at=? AND id>?))
        AND (? IS NULL OR json_extract(payload,'$.track')=?)
        ORDER BY checked_at DESC, id ASC LIMIT ?`, now - LEAD_MAX_AGE, checkedAt, checkedAt, jobId,
        track, track, rawLimit + 1);
      const page = rows.slice(0, rawLimit);
      const last = page.at(-1);
      return json({
        jobs: await withFoundAt(db, page.map(decode).filter(job => visible(job, now))),
        nextCursor: rows.length > rawLimit ? last.checked_at + ":" + last.id : null,
      });
    }
    const staffOnly = path === "/api/leads/import" || path === "/api/runs" || path.startsWith("/api/runs/") ||
      path.startsWith("/api/jobs/");
    if ((path === "/api/referrals" || path.startsWith("/api/referrals/")) && !paid)
      throw err("Staff access or an active subscription is required for this action.", 403);
    if (staffOnly && !staff) throw err("Staff access is required for this action.", 403);
    if (path === "/api/leads/import" && request.method === "POST") {
      const body=await request.json();
      return json(await collectLeads(db,registry(env),body.leads));
    }
    if (path === "/api/state" && request.method === "GET" && !paid) {
      const preferenceRow = await db.prepare("SELECT payload FROM preferences WHERE owner=?").bind(owner).first();
      return json({
        paywall: true,
        subscription,
        consent,
        notificationsUnread: await unreadCount(db, owner),
        trust: await trustStats(db),
        jobs: [], review: [], runs: [], saved: [], contacts: [], referrals: [], connections: [],
        user: {
          name: request.headers.get("oai-authenticated-user-name") || "Student workspace",
          ...(request.headers.get("oai-authenticated-user-email")
            ? { email: request.headers.get("oai-authenticated-user-email") }
            : {}),
          role: "student",
        },
        preferences: preferenceRow ? JSON.parse(preferenceRow.payload) : defaultPreferences,
        pipeline: { lastCheckedAt: null, status: "not-started" },
        canSearch: false,
      });
    }
    if (path === "/api/state" && request.method === "GET") {
      const [rows, reviewRows, leadRows, runs, saved, contacts, refs, coverage] = await Promise.all([
        all(db, "SELECT * FROM jobs WHERE status='verified' AND checked_at>=? ORDER BY checked_at DESC LIMIT 500",
          Date.now() - LEAD_MAX_AGE),
        staff ? all(db, "SELECT * FROM jobs WHERE status<>'verified' OR checked_at<? ORDER BY checked_at DESC LIMIT 500",
          Date.now() - LEAD_MAX_AGE) : [],
        // Leads are loaded separately so rejected rows cannot crowd them out of the 500 above.
        staff ? all(db, `SELECT * FROM jobs WHERE status='review' AND json_extract(payload,'$.official')=0
          AND json_extract(payload,'$.discoveryUrl') LIKE 'https://%' ORDER BY checked_at DESC LIMIT 1500`) : [],
        all(
          db,
          "SELECT * FROM runs WHERE owner=? OR owner=? ORDER BY created_at DESC LIMIT 20",
          owner, DAILY_OWNER,
        ),
        all(db, "SELECT job_id FROM saved WHERE owner=?", owner),
        all(db, "SELECT * FROM contacts LIMIT 100"),
        all(
          db,
          "SELECT * FROM referrals WHERE owner=? ORDER BY created_at DESC LIMIT 30",
          owner,
        ),
        staff ? trackCoverage(db, Date.now()) : [],
      ]);
      const usage = staff ? await searchUsage(db, env) : null;
      const companies = staff ? await companyStats(db) : {};
      const jobs = rows.map(decode);
      const preferenceRow = await db.prepare("SELECT payload FROM preferences WHERE owner=?").bind(owner).first();
      const preferences = preferenceRow ? JSON.parse(preferenceRow.payload) : defaultPreferences;
      return json({
        // The label students see ("0–2 yrs") follows today's rules, not what was stored.
        jobs: await withFoundAt(db, jobs.filter((j) => visible(j)).map((j) => ({ ...j, experienceBand: assess(j).experienceBand || null }))),
        review: (staff ? [...new Map([...jobs, ...reviewRows.map(decode), ...leadRows.map(decode)]
          .map((j) => [j.id, j])).values()] : [])
          .filter((j) => !visible(j))
          .map((j) =>
            j.status === "verified"
              ? {
                  ...j,
                  status: "review",
                  reason: j.reviewTier === "staff-checked"
                    ? assess(j).reason
                    : "Evidence is older than 24 hours. Recheck before showing to students.",
                }
              : j,
          )
          .map((j) => ({
            ...j,
            // A job from LinkedIn, Naukri or the web that staff can check by hand.
            leadReady: !j.official && j.status !== "rejected" &&
              validHTTPS(j.discoveryUrl) && !leadExclusion(j) && !leadTooOld(j, env),
            // An official fresher job whose page never says full-time: staff confirm it.
            fullTimeOnly: heldOnlyForFullTime(j),
            // Every check passed, but 1St-Role found the company by itself: staff confirm
            // it is a real employer by publishing the job.
            newCompany: heldOnlyForEmployerCheck(j),
          })),
        runs: (staff ? runs : []).map((r) => ({
          ...decode(r),
          status: r.status,
          step: r.step,
          createdAt: r.created_at,
        })),
        saved: saved.map((r) => r.job_id).filter((jobId) =>
          staff || jobs.some((job) => job.id === jobId && visible(job))),
        contacts: contacts
          .map(decode)
          .filter((contact) => staff || contact.verified !== false)
          .map((contact) => {
            if (staff) return contact;
            const { hrPhone, reason, ...studentContact } = contact;
            return studentContact;
          }),
        referrals: refs.map(decode).map((data) => (staff ? data : studentReferral(data))),
        ...(staff ? {} : {
          applications: await applicationsFor(db, owner),
          resume: await resumeInfo(db, owner),
          alertsAvailable: alertsConfigured(env),
        }),
        trust: await trustStats(db),
        connections: staff ? connection(env, usage, companies) : [],
        ...(staff ? { searchUsage: usage } : {}),
        ...(staff ? { coverage } : {}),
        user: {
          name: request.headers.get("oai-authenticated-user-name") ||
            (staff ? "Admin workspace" : "Student workspace"),
          ...(request.headers.get("oai-authenticated-user-email")
            ? { email: request.headers.get("oai-authenticated-user-email") }
            : {}),
          role: staff ? "staff" : "student",
        },
        preferences,
        pipeline: { lastCheckedAt: runs.length ? Math.max(...runs.map(r=>r.updated_at)) : null,
          status: runs.reduce((latest, run) => !latest || run.updated_at > latest.updated_at ? run : latest, null)?.status || "not-started" },
        canSearch: staff && (!!env.BRAVE_SEARCH_API_KEY || registry(env).length > 0),
        ...(subscription ? { subscription } : {}),
        ...(consent ? { consent, notificationsUnread: await unreadCount(db, owner) } : {}),
      });
    }
    if ((path === "/api/preferences" || path === "/api/profile") && request.method === "GET") {
      const row = await db.prepare("SELECT payload FROM preferences WHERE owner=?").bind(owner).first();
      return json(row ? JSON.parse(row.payload) : defaultPreferences);
    }
    if ((path === "/api/preferences" || path === "/api/profile") && request.method === "POST") {
      const body = await request.json();
      if ((body.track !== null && !TRACKS.includes(body.track)) ||
          typeof body.location !== "string" || body.location.length > 80 ||
          typeof body.remote !== "boolean")
        throw err("Choose one of the supported roles, a location, and a remote-work preference.");
      const skills = Array.isArray(body.skills)
        ? body.skills.filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim().slice(0, 40)).slice(0, 15)
        : [];
      const appliedIds = Array.isArray(body.appliedIds)
        ? body.appliedIds.filter((id) => typeof id === "string" && id.length <= 250).slice(0, 200)
        : [];
      const degree = typeof body.degree === "string" ? body.degree.trim().slice(0, 60) : "";
      const graduationYear = typeof body.graduationYear === "string" ? body.graduationYear.trim().slice(0, 10) : "";
      const college = typeof body.college === "string" ? body.college.trim().slice(0, 80) : "";
      const projects = Array.isArray(body.projects)
        ? body.projects.filter((p) => p && typeof p.name === "string" && p.name.trim()).slice(0, 6).map((p) => ({
          name: p.name.trim().slice(0, 80),
          ...(typeof p.link === "string" && /^https:\/\//.test(p.link.trim()) ? { link: p.link.trim().slice(0, 300) } : {}),
        }))
        : [];
      const previous = await db.prepare("SELECT payload FROM preferences WHERE owner=?").bind(owner).first();
      const kept = previous ? JSON.parse(previous.payload) : {};
      // Alerts go to the signed-in Google address only, never to a typed-in one.
      const alertEmail = request.headers.get("oai-authenticated-user-email") || kept.alertEmail || "";
      const wantsAlerts = body.alerts?.daily === true && Boolean(alertEmail);
      const preferences = {
        track: body.track,
        location: body.location.trim(),
        remote: body.remote,
        ...(degree ? { degree } : {}),
        ...(graduationYear ? { graduationYear } : {}),
        ...(college ? { college } : {}),
        ...(projects.length ? { projects } : {}),
        alerts: { daily: wantsAlerts },
        ...(wantsAlerts ? { alertEmail } : {}),
        ...(kept.alertsLastSentDay ? { alertsLastSentDay: kept.alertsLastSentDay, alertsLastSentAt: kept.alertsLastSentAt } : {}),
        // Jobs already emailed are not emailed again.
        ...(Array.isArray(kept.alertsTold) ? { alertsTold: kept.alertsTold.filter((id) => typeof id === "string").slice(-300) } : {}),
        ...(skills.length ? { skills } : {}),
        ...(appliedIds.length ? { appliedIds } : {}),
      };
      await db.prepare(
        "INSERT INTO preferences (owner,payload,updated_at) VALUES (?,?,?) ON CONFLICT(owner) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at",
      ).bind(owner, JSON.stringify(preferences), Date.now()).run();
      return json(preferences);
    }
    if (path === "/api/runs" && request.method === "POST") {
      const row = await createRun(db, crypto.randomUUID(), owner, discoveryTasks(env), env);
      return json({ id: row.id }, 202);
    }
    const advance = path.match(/^\/api\/runs\/([^/]+)\/advance$/);
    if (advance && request.method === "POST") {
      const row = await db.prepare("SELECT * FROM runs WHERE id=? AND owner=?")
        .bind(advance[1], owner).first();
      if (!row) throw err("Search not found.", 404);
      return json(await advanceRun(db, env, row));
    }
    const leadAction = path.match(/^\/api\/jobs\/(.+)\/(approve-lead|withdraw)$/);
    if (leadAction && request.method === "POST") {
      const id = decodeURIComponent(leadAction[1]),
        previous = await jobRow(db, id),
        old = decode(previous);
      if (old.official)
        throw err("Official vacancies are published with Review & publish, not as checked leads.", 409);
      const body = await request.json();
      let fresh;
      if (leadAction[2] === "approve-lead") {
        const checks = body.checks || {};
        if (!TRACKS.includes(body.track))
          throw err("Choose the track this job belongs to.");
        if (!validHTTPS(old.discoveryUrl))
          throw err("This lead has no working job link to check.", 409);
        // Students apply on the company's own page; on LinkedIn only when the
        // company's own careers page sends applicants there.
        let route;
        if (body.route === "linkedin") {
          if (!linkedInJobUrl(old.discoveryUrl))
            throw err("Only a LinkedIn job can be published with the LinkedIn route.", 409);
          if (!companyLink(body.companyCareersUrl))
            throw err("Paste the company's own careers page (not LinkedIn or another job site).");
          let page = null;
          try {
            page = await readPublicPage(body.companyCareersUrl, env, { render: "never" });
          } catch {
            /* The site refuses automated reading: the staff member's word is recorded instead. */
          }
          const links = page ? linkedinApplyLinks(page.html, page.url) : [];
          if (page && !links.length)
            throw err("That page does not send applicants to LinkedIn. Paste the company page with the LinkedIn jobs or apply link.", 409);
          if (!page && body.linkedinConfirmed !== true)
            throw err("We could not open that page. Tick the box if you saw it send applicants to LinkedIn.", 409);
          route = { applyRoute: "linkedin", companyCareersUrl: new URL(body.companyCareersUrl).href, companyApplyUrl: undefined,
            linkedinRouteCheck: page ? { by: "agent", link: links[0], at: Date.now() } : { by: owner, at: Date.now() } };
        } else {
          if (!companyLink(body.companyApplyUrl))
            throw err("Paste the job's link on the company's own website (not LinkedIn, Naukri or another job site).");
          route = { applyRoute: "company", companyApplyUrl: new URL(body.companyApplyUrl).href,
            companyCareersUrl: undefined, linkedinRouteCheck: undefined };
        }
        const now = Date.now();
        fresh = {
          ...old,
          ...route,
          track: body.track,
          reviewTier: "staff-checked",
          leadChecks: {
            linkOpen: checks.linkOpen === true,
            companyReal: checks.companyReal === true,
            fresher: checks.fresher === true,
            india: checks.india === true,
          },
          indiaEligible: checks.india === true,
          active: checks.linkOpen === true,
          staffCheckedAt: now,
          checkedAt: now,
          reviewedBy: owner,
        };
      } else {
        if (old.reviewTier !== "staff-checked")
          throw err("Only jobs checked by the 1St-Role team can be withdrawn here.", 409);
        const { reviewTier, leadChecks, staffCheckedAt, ...rest } = old;
        fresh = { ...rest, active: false, checkedAt: Date.now() };
      }
      const decision = assess(fresh);
      fresh = { ...fresh, ...decision, eligibleForApproval: undefined };
      if (leadAction[2] === "withdraw")
        fresh.reason = "Withdrawn by staff. " + (typeof body.note === "string" ? body.note.slice(0, 200) : "");
      if (!(await replaceJob(db, fresh, previous)))
        throw err("Another review updated this job. Refresh and try again.", 409);
      return json(fresh);
    }
    const check = path.match(/^\/api\/jobs\/(.+)\/(recheck|approve)$/);
    if (check && request.method === "POST") {
      const id = decodeURIComponent(check[1]),
        previous = await jobRow(db, id),
        old = decode(previous),
        c = registry(env).find(
          (c) => c.provider === old.provider && (c.board === old.board || (c.provider === "official-html" && c.careerUrl === old.careerUrl)),
        );
      // A job read from an employer's Oracle careers site is re-read there.
      const viaSystem = !c && old.provider === "oracle" && old.board && old.requisitionId;
      if (!c && old.provider !== "official-page" && !viaSystem)
        throw err(
          "This search lead needs an approved employer-to-ATS mapping. Add the employer in Connections, then run the search again.",
          409,
        );
      const body = await request.json();
      if (check[2] === "approve" && body.reviewed !== true)
        throw err("Confirm that you reviewed the complete requirements.");
      let fresh;
      try {
        fresh = old.provider === "official-page"
          ? await recheckOfficialPage(old, env)
          : viaSystem ? await inspectATSRequisition(old.provider, old.board, old.requisitionId, old.company, old.careerUrl)
          : await inspectOne(c, old.requisitionId);
      } catch (e) {
        await replaceJob(db, {
          ...old,
          status: "review",
          staffReviewed: false,
          active: false,
          reason: e.message,
        }, previous);
        throw err(e.message, 409);
      }
      const unchanged = Boolean(old.hash && old.hash === fresh.hash);
      // Who found the job, and when, stays with it. A member of staff approving a
      // new company's job vouches for the company, so that hold is lifted here.
      const approving = check[2] === "approve";
      const { employerUnconfirmed: heldForCompany, ...known } = old;
      fresh = carryOver(approving ? known : old, keepFullTime(old, fresh));
      // Staff may confirm full-time only for a job held for that reason alone.
      if (check[2] === "approve" && body.fullTimeConfirmed === true && unchanged) {
        if (!heldOnlyForFullTime({ ...fresh, status: old.status }))
          throw err("Only a job held just because its page does not say full-time can be confirmed this way.", 409);
        fresh.fullTimeConfirmed = { by: owner, at: Date.now(), hash: fresh.hash };
      }
      fresh.staffReviewed = unchanged &&
        (old.staffReviewed || (check[2] === "approve" && assess(fresh).eligibleForApproval === true));
      if (fresh.staffReviewed) fresh.reviewedBy = check[2] === "approve" ? owner : old.reviewedBy;
      fresh = { ...fresh, ...assess(fresh) };
      if (check[2] === "approve" && !unchanged)
        fresh.reason =
          "The evidence changed or has not been reviewed yet. Read the updated full description, then approve again.";
      // The approval did not go through: the company stays unconfirmed.
      if (heldForCompany && approving && fresh.status !== "verified") fresh.employerUnconfirmed = true;
      if (!(await replaceJob(db, fresh, previous)))
        throw err("Another review updated this vacancy. Refresh the evidence before trying again.", 409);
      if (heldForCompany && approving && fresh.status === "verified" && fresh.companyId)
        await confirmEmployer(db, fresh.companyId, owner);
      return json(fresh);
    }
    if (path === "/api/saved" && request.method === "POST") {
      const { jobId, saved } = await request.json();
      if (typeof jobId !== "string" || typeof saved !== "boolean")
        throw err("A job and saved state are required.");
      if (!paid) throw err("An active 1St-Role subscription is required.", 402);
      const job = await jobBy(db, jobId);
      if (saved && !staff && !visible(job)) throw err("Only currently verified jobs can be saved.", 409);
      const id = owner + ":" + jobId;
      if (saved)
        await db
          .prepare(
            "INSERT INTO saved (id,owner,job_id,created_at) VALUES (?,?,?,?) ON CONFLICT(id) DO NOTHING",
          )
          .bind(id, owner, jobId, Date.now())
          .run();
      else
        await db
          .prepare("DELETE FROM saved WHERE id=? AND owner=?")
          .bind(id, owner)
          .run();
      return json({ ok: true });
    }
    if (path === "/api/referrals" && request.method === "POST") {
      if (!env.HAPPENSTANCE_API_KEY)
        throw err(
          "Happenstance is not connected. Add its API key in the server settings.",
          409,
        );
      const limit = Math.min(
        20,
        Math.max(0, Number(env.HAPPENSTANCE_DAILY_LIMIT) || 0),
      );
      if (!limit)
        throw err(
          "Set an explicit Happenstance daily request budget in the server settings first.",
          409,
        );
      const { jobId, contactId } = await request.json();
      if (!staff && (typeof jobId !== "string" || contactId))
        throw err("Choose a verified job to see people in its field.");
      if (!staff) {
        const perStudent = Math.max(0, Number(env.FIRSTROLE_STUDENT_REFERRALS_PER_DAY ?? 1) || 0);
        const mine = await db.prepare("SELECT COUNT(*) AS n FROM referrals WHERE owner=? AND created_at>?")
          .bind(owner, Date.now() - 86400000).first();
        if (mine.n >= perStudent)
          throw err("You can look up one company a day. Try again tomorrow.", 429);
      }
      let company, role;
      if (typeof jobId === "string" && !contactId) {
        const job = await jobBy(db, jobId);
        if (!visible(job)) throw err("Choose a currently verified job for referral research.", 409);
        company = job.company;
        role = job.track;
      } else if (typeof contactId === "string" && !jobId) {
        const contact = await db.prepare("SELECT * FROM contacts WHERE id=?").bind(contactId).first();
        const details = contact && decode(contact);
        if (!details || !registry(env).some(source => source.careerUrl === details.careerUrl))
          throw err("Choose a currently approved employer for referral research.", 409);
        company = details.company;
        role = "technology";
      } else {
        throw err("Choose one verified job or approved employer for referral research.");
      }
      // A company looked up in the last two weeks is answered from that result, free.
      const cached = (await all(db, `SELECT payload FROM referrals WHERE created_at>?
        AND json_extract(payload,'$.status')='completed' AND json_extract(payload,'$.company')=?
        ORDER BY created_at DESC LIMIT 1`, Date.now() - REFERRAL_CACHE_MS, company))[0];
      if (cached) {
        const copy = { ...JSON.parse(cached.payload), id: crypto.randomUUID(), jobId: jobId || null,
          createdAt: Date.now(), cached: true };
        await db.prepare("INSERT INTO referrals (id,owner,created_at,payload) VALUES (?,?,?,?)")
          .bind(copy.id, owner, copy.createdAt, JSON.stringify(copy)).run();
        return json(staff ? copy : studentReferral(copy));
      }
      const recent = await db
        .prepare("SELECT COUNT(*) AS n FROM referrals WHERE created_at>? AND json_extract(payload,'$.cached') IS NOT 1")
        .bind(Date.now() - 86400000)
        .first();
      if (recent.n >= limit)
        throw err(
          "The daily Happenstance request budget has been reached.",
          429,
        );
      // Reserve budget durably before the paid call. Failed or uncertain calls are not retried automatically.
      const id = crypto.randomUUID(),
        data = {
          id,
        company,
          jobId: jobId || null,
          status: "starting",
          createdAt: Date.now(),
        };
      const reservation = await db
        .prepare(
          "INSERT INTO referrals (id,owner,created_at,payload) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM referrals WHERE created_at>? AND json_extract(payload,'$.cached') IS NOT 1)<?",
        )
        .bind(
          id,
          owner,
          data.createdAt,
          JSON.stringify(data),
          Date.now() - 86400000,
          limit,
        )
        .run();
      if (!reservation.meta.changes)
        throw err(
          "The daily Happenstance request budget has been reached.",
          429,
        );
      try {
        const result = JSON.parse(
          await read("https://api.happenstance.ai/v1/chat", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${env.HAPPENSTANCE_API_KEY}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              message: `Find current employees, early-career recruiters and relevant team members at ${company} for a fresher ${role} applicant in India. Return supported LinkedIn profile URLs and sources for current affiliation. Only state an introduction path if the connected account supports it. Do not send messages or invent contact details.`,
            }),
          }),
        );
        Object.assign(data, {
          status: "running",
          chatId: result.id,
          turnId: result.turn_id,
        });
        if (!data.chatId || !data.turnId)
          throw new Error(
            "Provider did not return the expected chat and turn IDs.",
          );
      } catch (e) {
        data.status = "error";
        data.message =
          "Happenstance request could not be confirmed. Check provider history before starting another request.";
      }
      await db
        .prepare("UPDATE referrals SET payload=? WHERE id=? AND owner=?")
        .bind(JSON.stringify(data), id, owner)
        .run();
      return json(staff ? data : studentReferral(data));
    }
    const referral = path.match(/^\/api\/referrals\/([^/]+)$/);
    if (referral && request.method === "GET") {
      const row = await db
        .prepare("SELECT * FROM referrals WHERE id=? AND owner=?")
        .bind(referral[1], owner)
        .first();
      if (!row) throw err("Referral search not found.", 404);
      const data = decode(row);
      if (
        data.status === "running" &&
        data.chatId &&
        data.turnId &&
        env.HAPPENSTANCE_API_KEY
      ) {
        const result = JSON.parse(
          await read(
            `https://api.happenstance.ai/v1/chat/${encodeURIComponent(data.chatId)}/turns/${encodeURIComponent(data.turnId)}`,
            {
              headers: { Authorization: `Bearer ${env.HAPPENSTANCE_API_KEY}` },
            },
          ),
        );
        if (result.status === "completed") {
          data.status = "completed";
          // The provider wraps the list as { people, has_more }.
          const found = JSON.parse(
            await read(
              `https://api.happenstance.ai/v1/chat/${encodeURIComponent(data.chatId)}/people`,
              {
                headers: {
                  Authorization: `Bearer ${env.HAPPENSTANCE_API_KEY}`,
                },
              },
            ),
          );
          data.people = Array.isArray(found) ? found : Array.isArray(found?.people) ? found.people : [];
          data.hasMore = Boolean(found?.has_more);
        } else if (["failed", "cancelled"].includes(result.status)) {
          data.status = "error";
          data.message = "The provider did not complete this search.";
        }
        await db
          .prepare("UPDATE referrals SET payload=? WHERE id=? AND owner=?")
          .bind(JSON.stringify(data), data.id, owner)
          .run();
      }
      return json(staff ? data : studentReferral(data));
    }
    return json({ error: "Endpoint not found." }, 404);
  } catch (e) {
    return json(
      {
        error: e.status
          ? e.message
          : "This request could not finish. Please try again; no result has been assumed.",
      },
      e.status || 500,
    );
  }
}
