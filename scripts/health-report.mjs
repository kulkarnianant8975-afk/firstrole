import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { visible, assess, TRACKS } from "../server/policy.mjs";
import { adminEmails } from "../server/registrations.mjs";
import { searchUsage } from "../server/search-budget.mjs";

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
  const byTrack = Object.fromEntries(TRACKS.map((track) => [track, live.filter((job) => job.track === track).length]));
  const wider = live.filter((job) => assess(job, now).experienceBand === "0-2").length;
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
  // Steps of the free engine that ended in an error in the last 24 hours.
  const errors = (await db.prepare("SELECT step, payload FROM agent_log WHERE created_at>=? ORDER BY created_at DESC LIMIT 500")
    .bind(now - DAY).all()).results
    .map((row) => ({ step: row.step, error: JSON.parse(row.payload || "{}").error }))
    .filter((row) => row.error);
  const engineErrors = [...new Map(errors.map((row) => [row.step + ": " + String(row.error).slice(0, 140), row])).keys()];
  const usage = await searchUsage(db, env, now);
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
    agentActivity, students: { total: students?.total || 0, fresh: students?.fresh || 0 },
    companies, engineErrors, usage, backup,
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
  if (!today.backup) problems.push("No daily backup of the database was found.");
  else if (today.backup.ageHours > 36) problems.push(`The newest database backup is ${today.backup.ageHours} hours old.`);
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
    `Live jobs: ${today.live}${change}, of which ${today.wider} are marked 0–2 years.`,
    tracks.join(" · "),
    "",
    `New jobs live in the last 24 hours: ${today.newLive} (${today.newLiveByAgent} found by the research agent).`,
    ...today.newLiveTitles.map((title) => "  – " + title),
    "",
    `Research agent: ${today.agentActivity} searches and page reads in the last 24 hours.`,
    `Searches used today: lead research ${used("research")}, company finder ${used("companies")}, agent ${used("agent")}, agent pages ${used("agentPages")}.`,
    `Students: ${today.students.total} in all, ${today.students.fresh} new in the last 24 hours.`,
    `Watched companies: ${Object.entries(today.companies).map(([status, n]) => `${status} ${n}`).join(", ")}.`,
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
