// What the agent did, in numbers staff can read. The worker records each step of
// every hourly cycle in agent_log; this report joins that with the jobs, sources,
// decisions and search ledger to answer: is the agent running, how many jobs did
// it find and check, how many reached students, and what is holding it back.
import { visible, leadExclusion, leadTooOld, newJobDays, validHTTPS } from "./policy.mjs";
import { indiaDayStart, searchUsage } from "./search-budget.mjs";
import { researchQueue } from "./lead-research.mjs";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const IST = 330 * 60 * 1000;
const KEEP_DAYS = 30;
const DAILY_OWNER = "__firstrole_daily__";

// Which part of "Leads to check" a lead belongs to; Verification review uses the same rule.
export function leadGroup(lead) {
  const outcome = lead.research?.outcome;
  return outcome === "needs-staff" ? "unsure" : outcome === "not-found" ? "noDescription" : "notChecked";
}

const dayKey = (time) => new Date(time + IST).toISOString().slice(0, 10);
const when = (time) => new Date(time).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });

// The worker wakes at the top of each India hour (half past in UTC).
export function nextCycleAt(after) {
  return Math.floor((after + 30 * 60_000) / HOUR + 1) * HOUR - 30 * 60_000;
}

export async function logAgentStep(db, { cycle, step, result, now = Date.now() }) {
  await db.prepare("INSERT INTO agent_log (created_at,cycle,step,payload) VALUES (?,?,?,?)")
    .bind(now, cycle, step, JSON.stringify(result ?? {})).run();
}

export async function pruneAgentLog(db, now = Date.now()) {
  return (await db.prepare("DELETE FROM agent_log WHERE created_at<?").bind(now - KEEP_DAYS * DAY).run()).meta?.changes ?? 0;
}

function sourceGroup(kind = "") {
  if (kind === "job-alert-email") return "emails";
  if (kind === "indexed-web") return "web";
  if (kind === "official") return "careers";
  if (kind.startsWith("public-feed")) return "feeds";
  return "other";
}

function emptyDay(day) {
  return {
    day,
    found: { total: 0, emails: 0, web: 0, careers: 0, feeds: 0, other: 0 },
    screenedOut: 0,
    checked: { total: 0, official: 0, rejected: 0, needsStaff: 0, notFound: 0, errors: 0 },
    published: { agent: 0, staff: 0 },
  };
}

async function sevenDays(db, now) {
  const since = indiaDayStart(now) - 6 * DAY;
  const days = new Map(Array.from({ length: 7 }, (_, i) => {
    const key = dayKey(since + i * DAY);
    return [key, emptyDay(key)];
  }));
  const bucket = (time) => days.get(dayKey(time));

  // A job counts as found on the day its first source was seen.
  const found = (await db.prepare(`SELECT s.first, s.kind, j.status, json_extract(j.payload,'$.research') IS NOT NULL AS researched
    FROM (SELECT job_id, MIN(first_seen_at) AS first, source_kind AS kind FROM job_sources GROUP BY job_id) s
    LEFT JOIN jobs j ON j.id=s.job_id WHERE s.first>=?`).bind(since).all()).results;
  for (const row of found) {
    const day = bucket(row.first);
    if (!day) continue;
    day.found.total++;
    day.found[sourceGroup(row.kind)]++;
    // Rejected before any research: the title or alert itself asked for experience,
    // a senior role, or a place outside India.
    if (row.status === "rejected" && !row.researched) day.screenedOut++;
  }

  const checked = (await db.prepare(`SELECT json_extract(payload,'$.research.checkedAt') AS at,
      json_extract(payload,'$.research.outcome') AS outcome
    FROM jobs WHERE json_extract(payload,'$.research.checkedAt')>=?`).bind(since).all()).results;
  const outcomeKey = { official: "official", employer: "official", rejected: "rejected", "needs-staff": "needsStaff",
    "not-found": "notFound", error: "errors" };
  for (const row of checked) {
    const day = bucket(row.at);
    if (!day) continue;
    day.checked.total++;
    day.checked[outcomeKey[row.outcome] || "errors"]++;
  }

  // First time each job went live, and who let it through.
  const published = (await db.prepare(`SELECT job_id, MIN(checked_at) AS at, reviewer FROM job_decisions
    WHERE status='verified' GROUP BY job_id HAVING at>=?`).bind(since).all()).results;
  for (const row of published) {
    const day = bucket(row.at);
    if (day) day.published[row.reviewer === "auto-official-policy" || !row.reviewer ? "agent" : "staff"]++;
  }
  return [...days.values()].reverse();
}

// When a daily budget ran out today, if it did.
async function budgetsWithTimes(db, env, now) {
  const usage = await searchUsage(db, env, now);
  for (const [kind, use] of Object.entries(usage)) {
    if (!use.limit || use.today < use.limit) continue;
    const row = await db.prepare("SELECT created_at FROM search_log WHERE kind=? AND created_at>=? ORDER BY created_at LIMIT 1 OFFSET ?")
      .bind(kind, indiaDayStart(now), use.limit - 1).first();
    use.reachedAt = row?.created_at ?? null;
  }
  return usage;
}

async function latestScan(db) {
  const row = await db.prepare(`SELECT id, status, step, created_at, updated_at, payload FROM runs
    WHERE owner=? AND id LIKE 'daily:%' ORDER BY created_at DESC LIMIT 1`).bind(DAILY_OWNER).first();
  if (!row) return null;
  const events = JSON.parse(row.payload).events || [];
  const failed = [...new Set(events.filter((e) => e.status === "error").map((e) => e.label.replace(/^Official careers · /, "")))];
  return {
    at: row.updated_at, status: row.status, steps: events.length,
    leads: events.reduce((sum, e) => sum + (Number(e.count) || 0), 0), failed,
  };
}

async function cycles(db, limit = 24) {
  const rows = (await db.prepare(`SELECT cycle, step, created_at, payload FROM agent_log
    WHERE cycle IN (SELECT DISTINCT cycle FROM agent_log ORDER BY cycle DESC LIMIT ?) ORDER BY id`).bind(limit).all()).results;
  const byCycle = new Map();
  for (const row of rows) {
    if (!byCycle.has(row.cycle)) byCycle.set(row.cycle, { startedAt: row.cycle, endedAt: row.created_at, steps: {} });
    const cycle = byCycle.get(row.cycle);
    cycle.endedAt = Math.max(cycle.endedAt, row.created_at);
    cycle.steps[row.step] = JSON.parse(row.payload);
  }
  return [...byCycle.values()].sort((a, b) => b.startedAt - a.startedAt);
}

// Each problem: how serious it is, a short title, what it means, and what to do.
// "review" marks the ones staff fix in Verification review.
function problems({ health, budgets, queue, scan, latest, env }) {
  const list = [];
  const longDate = (t) => new Date(t).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
  if (health.state !== "working")
    list.push({ level: "error", title: "The agent is not reporting",
      text: health.lastAt ? `Its last report was on ${longDate(health.lastAt)}. The background worker may have stopped.`
        : "It has not reported any work yet. Its first hourly run will appear here.",
      fix: "Ask the developer to check the server." });
  if (!env.BRAVE_SEARCH_API_KEY)
    list.push({ level: "error", title: "Web search is not set up",
      text: "Without a web search key the agent cannot check leads from LinkedIn, Naukri or job alert emails.",
      fix: "Add a Brave Search key on the server." });
  for (const [step, label] of [["imap", "Reading job alert emails"], ["sheet", "Reading the Google Sheet"],
    ["research", "Checking leads"], ["companies", "Reading careers pages"]])
    if (latest[step]?.result?.error)
      list.push({ level: "error", title: `${label} failed`, text: `Error: ${latest[step].result.error}`,
        fix: "Ask the developer to look at it." });
  const research = budgets.research;
  if (research?.reachedAt && queue.groups > 0) {
    const days = Math.ceil(queue.groups / Math.max(research.limit, 1));
    list.push({ level: "warn", title: "Daily check limit reached",
      text: `The agent can check ${research.limit} leads a day. Today's ${research.limit} were used up at ${when(research.reachedAt)}. ` +
        `${queue.leads} leads are waiting, which is about ${days} ${days === 1 ? "day" : "days"} of work. Leads older than ${newJobDays(env)} days are dropped.`,
      fix: "Buy a paid Brave Search plan, then raise FIRSTROLE_RESEARCH_SEARCHES_PER_DAY." });
  }
  if (queue.toCheck.total > 0) {
    const { total, unsure, noDescription, notChecked } = queue.toCheck;
    list.push({ level: "warn", review: true, title: `${total} ${total === 1 ? "lead is" : "leads are"} in "Leads to check"`,
      text: `${unsure} the agent checked but was not sure are for freshers. ${noDescription} where the agent found no full job description. ` +
        `${notChecked} the agent has not checked yet.`,
      fix: `Start with the ${unsure} "Agent unsure" leads: the agent already found the description, so each takes a minute. ` +
        "Open Verification review, then Leads to check." });
  }
  if (budgets.ai?.reachedAt)
    list.push({ level: "info", title: "AI page reading limit reached",
      text: `${budgets.ai.limit} AI page reads a day; today's ran out at ${when(budgets.ai.reachedAt)}. The rest wait until tomorrow.` });
  if (scan?.failed.length)
    list.push({ level: "info", title: `${scan.failed.length} ${scan.failed.length === 1 ? "company site" : "company sites"} could not be opened`,
      text: `${scan.failed.join(", ")}. The agent tries again in the next run.` });
  return list;
}

// Company websites the agent reads for free: employers with a job sitemap first,
// then the most recently read careers pages.
async function companyWebsites(db) {
  // Rows merged into another row of the same company, and sites that turned out not
  // to be employers, are not part of the watched list.
  const rows = (await db.prepare(`SELECT name, website, careers_url, status, checked_at, next_check_at, payload FROM companies
    WHERE status NOT IN ('duplicate','not-employer')
    ORDER BY json_extract(payload,'$.sitemap') IS NULL, checked_at DESC LIMIT 150`).bind().all()).results;
  const total = await db.prepare("SELECT COUNT(*) AS n FROM companies WHERE status NOT IN ('duplicate','not-employer')").first();
  return {
    total: total?.n || 0,
    list: rows.map((row) => {
      const saved = JSON.parse(row.payload || "{}");
      return {
        name: row.name, website: row.website, careersUrl: row.careers_url, status: row.status,
        checkedAt: row.checked_at || null, nextCheckAt: row.next_check_at || null, jobs: saved.jobs || 0,
        sitemap: Boolean(saved.sitemap), pagesRead: Object.keys(saved.seen || {}).length, progress: saved.progress || null,
        note: saved.sitemap ? null : saved.note || null,
        unchangedSince: saved.unchangedSince || null,
        log: (saved.log || []).slice(0, saved.sitemap ? 100 : 10),
      };
    }),
  };
}

export async function agentReport(db, env, now = Date.now()) {
  const lastRow = await db.prepare("SELECT MAX(created_at) AS at FROM agent_log").first();
  const lastRun = await db.prepare("SELECT MAX(updated_at) AS at FROM runs WHERE owner=?").bind(DAILY_OWNER).first();
  const lastAt = lastRow?.at || lastRun?.at || null;
  const age = lastAt ? now - lastAt : Infinity;
  const health = {
    lastAt,
    nextAt: nextCycleAt(now),
    state: age <= 75 * 60_000 ? "working" : age <= 3 * HOUR ? "late" : "stopped",
  };

  // SQLite returns the other columns from the row holding MAX(created_at).
  const latestRows = (await db.prepare("SELECT step, MAX(created_at) AS created_at, payload FROM agent_log GROUP BY step")
    .bind().all()).results;
  const latest = Object.fromEntries(latestRows.map((row) => [row.step, { at: row.created_at, result: JSON.parse(row.payload) }]));

  const waiting = await researchQueue(db, now, env);
  const queue = {
    groups: waiting.length,
    leads: waiting.reduce((sum, group) => sum + group.length, 0),
  };
  // The same leads Verification review lists under "Leads to check", split the
  // same way: the agent was unsure, it found no description, or not checked yet.
  const leadRows = (await db.prepare(`SELECT payload FROM jobs WHERE status='review' AND json_extract(payload,'$.official')=0
    AND json_extract(payload,'$.discoveryUrl') LIKE 'https://%' ORDER BY checked_at DESC LIMIT 1500`).bind().all()).results;
  const toCheck = { total: 0, unsure: 0, noDescription: 0, notChecked: 0 };
  for (const row of leadRows) {
    const lead = JSON.parse(row.payload);
    if (!validHTTPS(lead.discoveryUrl) || leadExclusion(lead) || leadTooOld(lead, env, now)) continue;
    toCheck.total++;
    toCheck[leadGroup(lead)]++;
  }
  queue.toCheck = toCheck;
  queue.needsStaff = toCheck.unsure;
  queue.notFound = toCheck.noDescription;

  const verified = (await db.prepare("SELECT payload FROM jobs WHERE status='verified'").bind().all()).results;
  const live = verified.filter((row) => visible(JSON.parse(row.payload), now)).length;

  const budgets = await budgetsWithTimes(db, env, now);
  const scan = await latestScan(db);
  const days = await sevenDays(db, now);
  const totals = days.reduce((sum, day) => ({
    found: sum.found + day.found.total,
    checked: sum.checked + day.checked.total,
    published: sum.published + day.published.agent + day.published.staff,
  }), { found: 0, checked: 0, published: 0 });

  return {
    now, health, live, queue, budgets, scan, days, totals, latest,
    autoPublish: env.FIRSTROLE_AUTO_APPROVE_OFFICIAL === "1",
    newJobDays: newJobDays(env),
    cycles: await cycles(db),
    companies: await companyWebsites(db),
    problems: problems({ health, budgets, queue, scan, latest, env }),
  };
}
