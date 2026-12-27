import { setTimeout as delay } from "node:timers/promises";
import { env } from "./runtime-env.mjs";
import { advanceDaily } from "../server/api.mjs";
import { pollImapAlerts } from "../server/imap-intake.mjs";
import { syncSheetSources } from "../server/sheet-intake.mjs";
import { fetchPublicFeedLeads, registry } from "../server/providers.mjs";
import { collectLeads } from "../server/collection.mjs";
import { validHTTPS } from "../server/policy.mjs";
import { researchLeads } from "../server/lead-research.mjs";
import { backupDaily } from "./backup.mjs";
import { sendHealthReport } from "./health-report.mjs";
import { findCompanies, findAlertCompanies, rememberCompanies, checkCompanies, addCompany, withEmployerCheck } from "../server/company-finder.mjs";
import { closeBrowser } from "../server/page-reader.mjs";
import { sendDailyAlerts } from "../server/job-alerts.mjs";
import { sendRegistrationNotices } from "../server/registrations.mjs";
import { notifyNewJobs, notifyClosedSaved, deliverPush, pruneNotifications } from "../server/notifications.mjs";
import { POLICY_VERSION } from "../server/legal.mjs";
import { logAgentStep, pruneAgentLog } from "../server/agent-report.mjs";
import { readLeadFeeds } from "../server/lead-feeds.mjs";
import { hideDuplicateJobs, dropBoardJobs } from "../server/job-quality.mjs";

const continuous = process.argv.includes("--worker");
const stop = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => stop.abort());

async function wait(ms) {
  await delay(ms, undefined, { signal: stop.signal }).catch(error => {
    if (error.name !== "AbortError") throw error;
  });
}

async function notifyStaffIfEligible(runResult) {
  if (!validHTTPS(env.FIRSTROLE_ALERT_WEBHOOK_URL)) return;
  try {
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM jobs WHERE status='review' AND json_extract(payload,'$.eligibleForApproval')=1",
    ).first();
    const eligibleCount = row?.n || 0;
    if (!eligibleCount) return;
    await fetch(env.FIRSTROLE_ALERT_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: `1St-Role: ${eligibleCount} verified fresher ${eligibleCount === 1 ? "role is" : "roles are"} ready for staff approval (run ${runResult.id}: ${runResult.status}).`,
        eligibleCount,
        runId: runResult.id,
        status: runResult.status,
      }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (error) {
    console.error("Staff webhook error:", error.message);
  }
}

// Each advance commits one durable step. The worker wakes on the next hour or sooner
// when a source retry becomes due. Employer discovery windows remain four hours.
do {
  // Each step's result is also stored so staff see it under Agent activity.
  const cycle = Date.now();
  const record = (step, result) =>
    logAgentStep(env.DB, { cycle, step, result }).catch((error) => console.error("Agent log error:", error.message));
  // A step that never returns (a connection that hangs) must not stop the engine
  // for good: after 100 minutes the worker ends, and the engine starts it again.
  const watchdog = continuous ? setTimeout(async () => {
    console.error("An engine cycle hung for over 100 minutes; restarting the worker.");
    await record("cycle", { error: "A step hung for over 100 minutes, so the worker was restarted." });
    process.exit(1);
  }, 100 * 60_000) : null;
  watchdog?.unref();
  try {
    const imapResult = await pollImapAlerts(env.DB, registry(env), env).catch((error) => ({
      error: error.message,
    }));
    if (!imapResult.skipped) console.log(JSON.stringify({ imap: imapResult }));
    await record("imap", imapResult);

    const sheetResult = await syncSheetSources(env.DB, env).catch((error) => ({
      error: error.message,
    }));
    if (!sheetResult.skipped) console.log(JSON.stringify({ sheet: sheetResult }));
    await record("sheet", sheetResult);

    if (env.FIRSTROLE_PUBLIC_FEEDS !== "0") {
      try {
        const feedLeads = await fetchPublicFeedLeads();
        const feedCounts = feedLeads.length ? (await collectLeads(env.DB, registry(env), feedLeads)).counts : {};
        if (feedLeads.length) console.log(JSON.stringify({ publicFeeds: feedCounts }));
        await record("feeds", { leads: feedLeads.length, ...feedCounts });
      } catch (error) {
        console.error("Public feeds error:", error.message);
        await record("feeds", { error: error.message });
      }
    }

    const backup = await backupDaily({ keep: Number(env.FIRSTROLE_BACKUP_DAYS) || 14 })
      .catch((error) => ({ error: error.message }));
    if (!backup.skipped) console.log(JSON.stringify({ backup }));

    // Look up leads that carry only a title and company; the daily search budget limits it.
    // Company websites the searches show are kept for the company finder.
    const sites = [];
    const research = await researchLeads(env.DB, env, {
      onEmployerSite: (company, url) => sites.push({ company, url }),
      // The company behind a page a search found joins the watched list, and its
      // job is shown only once that company is a confirmed employer.
      employerCheck: async (job) => {
        await addCompany(env.DB, { name: job.company, website: job.officialUrl, source: "research" });
        return withEmployerCheck(env.DB, job, job.officialUrl);
      },
    }).catch((error) => ({ error: error.message }));
    if (!research.skipped && !research.error) research.companiesAdded = await rememberCompanies(env.DB, sites).catch(() => 0);
    if (!research.skipped) console.log(JSON.stringify({ research }));
    await record("research", research);

    // Fresher-job blogs: each new post gives an employer's own apply page, which is
    // read and judged like any other job. Employers found join the watched companies.
    if (env.FIRSTROLE_LEAD_FEEDS !== "0") {
      const leadFeeds = await readLeadFeeds(env.DB, env).catch((error) => ({ error: error.message }));
      console.log(JSON.stringify({ leadFeeds }));
      await record("leadFeeds", leadFeeds);
    }

    // Read the careers pages of companies that are due. Companies on a hiring
    // system cost one plain request each, so hundreds are read in a run.
    const companies = await findCompanies(env.DB, env)
      .then(async (found) => ({ found, fromAlerts: await findAlertCompanies(env.DB, env, {
        limit: Number(env.FIRSTROLE_COMPANY_NAMES_PER_RUN) || 30,
      }).catch((error) => ({ error: error.message })), ...(await checkCompanies(env.DB, env, {
        limit: Number(env.FIRSTROLE_COMPANIES_PER_RUN) || 60,
        systemLimit: Number(env.FIRSTROLE_SYSTEM_COMPANIES_PER_RUN) || 400,
      })) }))
      .catch((error) => ({ error: error.message }))
      .finally(closeBrowser);
    console.log(JSON.stringify({ companies }));
    await record("companies", companies);

    // One entry per job on the students' list.
    const quality = await dropBoardJobs(env.DB)
      .then(async (offBoards) => ({ offBoards, ...(await hideDuplicateJobs(env.DB)) }))
      .catch((error) => ({ error: error.message }));
    if (quality.hidden || quality.restored || quality.offBoards || quality.error) console.log(JSON.stringify({ quality }));
    await record("quality", quality);

    const alerts = await sendDailyAlerts(env.DB, env).catch((error) => ({ error: error.message }));
    if (!alerts.skipped) console.log(JSON.stringify({ alerts }));
    const signups = await sendRegistrationNotices(env.DB, env).catch((error) => ({ error: error.message }));
    if (!signups.skipped && signups.sent !== 0) console.log(JSON.stringify({ signups }));
    const health = await sendHealthReport(env.DB, env, { dbPath: process.env.FIRSTROLE_DB_PATH || ".local/preview.sqlite" })
      .catch((error) => ({ error: error.message }));
    if (!health.skipped) console.log(JSON.stringify({ health }));
    const notes = await (async () => ({
      jobs: await notifyNewJobs(env.DB, env, { policyVersion: POLICY_VERSION }),
      saved: await notifyClosedSaved(env.DB),
      push: await deliverPush(env.DB, env),
      pruned: await pruneNotifications(env.DB),
      agentLog: await pruneAgentLog(env.DB),
    }))().catch((error) => ({ error: error.message }));
    console.log(JSON.stringify({ notifications: notes }));

    let finalResult = null;
    while (!stop.signal.aborted) {
      const response = await advanceDaily(env);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Background job search failed.");
      console.log(JSON.stringify(result));
      if (result.status !== "running") {
        finalResult = result;
        if (!continuous && result.status === "partial") process.exitCode = 1;
        break;
      }
      if (result.busy && !continuous) break;
      if (result.busy) await wait(5000);
      if (result.nextAttemptAt) {
        const waitTime = Math.max(0, result.nextAttemptAt - Date.now());
        if (!continuous && waitTime > 30_000) break;
        await wait(waitTime);
      }
    }
    if (finalResult && finalResult.step > 0) {
      await notifyStaffIfEligible(finalResult);
    }
    await record("scan", finalResult ? { status: finalResult.status, step: finalResult.step, total: finalResult.total }
      : { status: "waiting" });
  } catch (error) {
    console.error(error.message);
    await record("cycle", { error: error.message });
    if (!continuous) process.exitCode = 1;
  }
  clearTimeout(watchdog);
  if (continuous && !stop.signal.aborted) {
    const hour = 60 * 60 * 1000;
    const nextHour = Math.floor((Date.now() + 30 * 60_000) / hour + 1) * hour - 30 * 60_000;
    await wait(nextHour - Date.now());
  }
} while (continuous && !stop.signal.aborted);
