import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { visible, assess, TRACKS, PRIORITY_TRACKS, WIDER_BANDS } from "../server/policy.mjs";
import { agentLeads } from "../server/agent-tools.mjs";
import { adminEmails } from "../server/registrations.mjs";
import { searchUsage } from "../server/search-budget.mjs";
import { companiesToConfirm, directoryNumbers } from "../server/company-finder.mjs";

// Once a day (after 08:00 India time) the owner gets one email: live jobs, what the
// research agent and the free engine did in the last 24 hours, backups, and a list
// of problems at the top. The day's numbers are kept in reports/ so tomorrow's
// email can compare. Nothing is written until the email is sent, so a failed send
// is retried at the next hourly run.
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const AGENT = "claude-agent";
const escape = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const indiaDay = (time) => new Date(time + 330 * 60_000).toISOString().slice(0, 10);

export async function healthNumbers(db, env, { dbPath, now = Date.now() } = {}) {
  const rows = (await db.prepare("SELECT status, payload FROM jobs WHERE status='verified'").all()).results
    .map((row) => ({ ...JSON.parse(row.payload), status: row.status }));
  const live = rows.filter((job) => visible(job, now));
  // The owner's priority tracks are listed first.
  const byTrack = Object.fromEntries([...PRIORITY_TRACKS, ...TRACKS.filter((track) => !PRIORITY_TRACKS.includes(track))]
    .map((track) => [track, live.filter((job) => job.track === track).length]));
  const wider = live.filter((job) => WIDER_BANDS.includes(assess(job, now).experienceBand)).length;
  // Jobs that went live for the first time in the last 24 hours, and who found them.
  const fresh = (await db.prepare(`SELECT d.job_id, MIN(d.checked_at) AS at FROM job_decisions d WHERE d.status='verified'
    GROUP BY d.job_id HAVING MIN(d.checked_at)>=?`).bind(now - DAY).all()).results;
  const freshLive = live.filter((job) => fresh.some((row) => row.job_id === job.id));
  const agentActivity = (await db.prepare(`SELECT COUNT(*) AS n FROM search_log WHERE kind IN ('agent','agentPages') AND created_at>=?`)
    .bind(now - DAY).first())?.n || 0;
  const students = await db.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN first_seen>=? THEN 1 ELSE 0 END) AS fresh FROM students")
    .bind(now - DAY).first();
  const companies = (await db.prepare("SELECT status, COUNT(*) AS n FROM companies GROUP BY status").all()).results
    .reduce((all, row) => ({ ...all, [row.status]: row.n }), {});
  // What each hourly cycle of the free engine did in the last 24 hours.
  const steps = (await db.prepare("SELECT cycle, step, payload, created_at FROM agent_log WHERE created_at>=? ORDER BY created_at DESC LIMIT 3000")
    .bind(now - DAY).all()).results
    .map((row) => ({ cycle: row.cycle, step: row.step, at: row.created_at, result: JSON.parse(row.payload || "{}") || {} }));
  const errors = steps.map((row) => ({ step: row.step, error: row.result.error })).filter((row) => row.error);
  const engineErrors = [...new Map(errors.map((row) => [row.step + ": " + String(row.error).slice(0, 140), row])).keys()];
  const total = (step, pick) => steps.filter((row) => row.step === step).reduce((sum, row) => sum + (Number(pick(row.result)) || 0), 0);
  const latest = (step) => steps.find((row) => row.step === step)?.result || {};
  const engine = {
    cycles: new Set(steps.map((row) => row.cycle)).size,
    lastCycleHoursAgo: steps.length ? Math.round((now - steps[0].at) / HOUR * 10) / 10 : null,
    companiesChecked: total("companies", (r) => r.checked), onSystems: total("companies", (r) => r.onSystems),
    namesTried: total("companies", (r) => r.fromAlerts?.tried), namesFound: total("companies", (r) => r.fromAlerts?.found),
    namesOnSystems: total("companies", (r) => r.fromAlerts?.onSystems),
    blogPosts: total("leadFeeds", (r) => r.posts), blogPublished: total("leadFeeds", (r) => r.published),
    blogHeld: total("leadFeeds", (r) => r.held), blogCompanies: total("leadFeeds", (r) => r.companies),
    duplicatesHidden: total("quality", (r) => r.hidden),
    // The search service's own words when it refuses us (credit used up, key revoked).
    searchDown: [latest("research").searchDown, latest("companies").found?.searchDown].find(Boolean) || null,
  };
  const directory = await directoryNumbers(db, now);
  // Where the jobs that went live in the last 24 hours came from.
  const originOf = (job) => String(job.origin || "").startsWith("system:") ? "hiring systems"
    : String(job.origin || "").startsWith("feed:") ? "fresher blogs"
    : job.foundBy === AGENT || job.reviewedBy === AGENT || job.origin === "agent" ? "research agent"
    : job.origin === "company-page" || job.foundBy === "company-finder" ? "company pages" : "other";
  const usage = await searchUsage(db, env, now);
  // How the priority tracks stand: jobs read from company pages this week and held,
  // and leads waiting for the research agent (the same list its brief gives it).
  const waiting = (await db.prepare("SELECT id,status,payload FROM jobs WHERE status='review' ORDER BY checked_at DESC LIMIT 4000").all()).results
    .map((row) => ({ ...JSON.parse(row.payload), status: row.status }));
  const inPriority = (job) => PRIORITY_TRACKS.includes(job.track);
  const priority = {
    tracks: PRIORITY_TRACKS, live: live.filter(inPriority).length, newLive: freshLive.filter(inPriority).length,
    held: waiting.filter((job) => job.official && inPriority(job) && (job.checkedAt || 0) >= now - 7 * DAY).length,
    leads: agentLeads(waiting, env, now).filter((lead) => lead.priority).length,
  };
  // Companies a program found whose jobs wait for the one-time employer check.
  const unconfirmed = await companiesToConfirm(db, now);
  let backup = null;
  if (dbPath) {
    const dir = join(dirname(dbPath), "backups");
    const files = (await readdir(dir).catch(() => [])).filter((name) => /^firstrole-\d{4}-\d{2}-\d{2}\.sqlite$/.test(name)).sort();
    if (files.length) {
      const info = await stat(join(dir, files.at(-1)));
      backup = { file: files.at(-1), ageHours: Math.round((now - info.mtimeMs) / HOUR), sizeMb: Math.round(info.size / 1e5) / 10, copies: files.length };
    }
  }
  return {
    day: indiaDay(now), live: live.length, byTrack, wider,
    newLive: freshLive.length, newLiveByAgent: freshLive.filter((job) => job.foundBy === AGENT || job.reviewedBy === AGENT).length,
    newLiveTitles: freshLive.slice(0, 12).map((job) => `${job.title} — ${job.company}`),
    newLiveBy: freshLive.reduce((all, job) => ({ ...all, [originOf(job)]: (all[originOf(job)] || 0) + 1 }), {}),
    agentActivity, students: { total: students?.total || 0, fresh: students?.fresh || 0 },
    companies, engineErrors, usage, backup, engine, priority,
    directory,
    toConfirm: { companies: unconfirmed.length, jobs: unconfirmed.reduce((sum, company) => sum + company.jobs.length, 0),
      overdue: unconfirmed.filter((company) => now - company.waitingSince > 36 * HOUR).length },
  };
}

export function healthProblems(today, yesterday) {
  const problems = [];
  if (!today.agentActivity)
    problems.push("The research agent made no searches or page reads in the last 24 hours. Its Claude login may have expired or the plan's limit may be used up. Check /home/jobagent/runs on the server.");
  if (today.live < 10) problems.push(`Only ${today.live} jobs are live.`);
  if (yesterday && yesterday.live >= 10 && today.live < yesterday.live * 0.7)
    problems.push(`Live jobs fell from ${yesterday.live} to ${today.live} since yesterday.`);
  if (!today.newLive) problems.push("No new job went live in the last 24 hours.");
  if (today.priority && !today.priority.live)
    problems.push(`No ${today.priority.tracks.join(" or ")} job is live. These are the priority tracks: ${today.priority.leads} of their leads are waiting for the research agent and ${today.priority.held} of their jobs were read this week and held.`);
  if (!today.backup) problems.push("No daily backup of the database was found.");
  else if (today.backup.ageHours > 36) problems.push(`The newest database backup is ${today.backup.ageHours} hours old.`);
  if (today.engine?.searchDown) problems.push(today.engine.searchDown +
    " Until then 1St-Role keeps working from the companies it watches, the job alerts and the research agent.");
  if (today.engine && today.engine.cycles < 18)
    problems.push(`The free engine ran only ${today.engine.cycles} of its 24 hourly cycles in the last 24 hours.`);
  if (today.directory && today.directory.total >= 50 && today.directory.due > today.directory.total * 0.4)
    problems.push(`${today.directory.due} of ${today.directory.total} watched companies are waiting for their check: the engine is behind.`);
  if (today.toConfirm?.overdue)
    problems.push(`${today.toConfirm.overdue} newly found ${today.toConfirm.overdue === 1 ? "company has" : "companies have"} waited more than 36 hours for the employer check, so their jobs are still hidden. The research agent does this check at each run; a member of staff can also approve one of their jobs in the admin.`);
  for (const error of today.engineErrors.slice(0, 5)) problems.push("Engine error — " + error);
  return problems;
}

function render(today, yesterday, problems, site) {
  const change = yesterday ? ` (${today.live - yesterday.live >= 0 ? "+" : ""}${today.live - yesterday.live} since yesterday)` : "";
  const tracks = Object.entries(today.byTrack).map(([track, n]) => `${track}: ${n}`);
  const used = (kind) => `${today.usage[kind]?.today ?? 0}/${today.usage[kind]?.limit ?? 0}`;
  const lines = [
    problems.length ? `Needs attention:\n${problems.map((p) => "• " + p).join("\n")}` : "Everything looks fine.",
    "",
    `Live jobs: ${today.live}${change}, of which ${today.wider} are marked 0–2 or 0–3 years.`,
    tracks.join(" · "),
    ...(today.priority ? [`Priority tracks (${today.priority.tracks.join(", ")}): ${today.priority.live} live, ${today.priority.newLive} new in the last 24 hours. ` +
      `${today.priority.held} more were read from company pages this week and held; ${today.priority.leads} leads are waiting for the research agent.`] : []),
    "",
    `New jobs live in the last 24 hours: ${today.newLive}` + (Object.keys(today.newLiveBy || {}).length
      ? ` (${Object.entries(today.newLiveBy).map(([origin, n]) => `${n} from ${origin}`).join(", ")}).` : "."),
    ...today.newLiveTitles.map((title) => "  – " + title),
    "",
    ...(today.engine ? [
      `Free engine, last 24 hours: ${today.engine.cycles} of 24 hourly cycles ran. It checked ${today.engine.companiesChecked} companies ` +
        `(${today.engine.onSystems} read straight from their hiring system), looked up ${today.engine.namesTried} company names from job alerts ` +
        `(${today.engine.namesFound} found, ${today.engine.namesOnSystems} of them on a hiring system) and followed ${today.engine.blogPosts} blog posts ` +
        `to employers' own pages (${today.engine.blogPublished} jobs published, ${today.engine.blogHeld} held, ${today.engine.blogCompanies} companies added).`,
      `Watched companies: ${today.directory.total} (${today.directory.keka} on Keka, ${today.directory.zoho} on Zoho Recruit); ${today.directory.due} waiting for their next check.` +
        (today.directory.queued ? ` ${today.directory.queued} newly found companies are in line for their first read: AI page reads (${used("ai")} used today) set that pace, and known employers are read first.` : ""),
      `Web search service: ${today.engine.searchDown ? "NOT working. " + today.engine.searchDown : "working, or not needed in the last cycle."}`,
    ] : []),
    ...(today.toConfirm ? [`Newly found companies waiting for the one-time employer check: ${today.toConfirm.companies}` +
      (today.toConfirm.companies ? ` (${today.toConfirm.jobs} of their jobs pass every rule and are hidden until the check).` : ".")] : []),
    `Research agent: ${today.agentActivity} searches and page reads in the last 24 hours.`,
    `Searches used today: lead research ${used("research")}, company finder ${used("companies")}, agent ${used("agent")}, agent pages ${used("agentPages")}.`,
    `Students: ${today.students.total} in all, ${today.students.fresh} new in the last 24 hours.`,
    `Companies by state: ${Object.entries(today.companies).map(([status, n]) => `${status} ${n}`).join(", ")}.`,
    today.backup ? `Backup: ${today.backup.file}, ${today.backup.sizeMb} MB, ${today.backup.ageHours} h old (${today.backup.copies} daily copies on the server; Hostinger also backs up the whole server weekly).` : "Backup: none found.",
    "",
    site,
  ];
  const text = lines.join("\n") + "\n";
  const html = `<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;color:#1f2a24;font-size:14px;line-height:1.55">` +
    lines.map((line) => line ? `<div>${escape(line).replace(/\n/g, "<br>")}</div>` : "<br>").join("") + "</div>";
  return { text, html };
}

export async function sendHealthReport(db, env, { dbPath, now = Date.now(), send = fetch } = {}) {
  const to = adminEmails(env);
  if (!env.RESEND_API_KEY || !env.FIRSTROLE_ALERT_FROM || !to.length) return { skipped: "email not set up" };
  if (new Date(now + 330 * 60_000).getUTCHours() < 8) return { skipped: "before 08:00 IST" };
  const dir = join(dirname(dbPath), "reports");
  const file = join(dir, `health-${indiaDay(now)}.json`);
  if (await stat(file).then(() => true, () => false)) return { skipped: "sent today" };
  const today = await healthNumbers(db, env, { dbPath, now });
  const yesterday = await readFile(join(dir, `health-${indiaDay(now - DAY)}.json`), "utf8").then(JSON.parse, () => null);
  const problems = healthProblems(today, yesterday);
  const site = (env.FIRSTROLE_PUBLIC_ORIGIN || "https://1st-role.pioneersdma.in").replace(/\/$/, "");
  const { text, html } = render(today, yesterday, problems, site);
  const subject = `1St-Role daily: ${today.live} live jobs · ${problems.length ? `${problems.length} to check` : "all fine"}`;
  const response = await send("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.FIRSTROLE_ALERT_FROM, to, subject, html, text }),
    signal: AbortSignal.timeout(15000),
  }).catch(() => null);
  if (!response?.ok) return { sent: false, problems: problems.length };
  await mkdir(dir, { recursive: true });
  await writeFile(file, JSON.stringify({ ...today, problems }));
  return { sent: true, live: today.live, problems: problems.length };
}
