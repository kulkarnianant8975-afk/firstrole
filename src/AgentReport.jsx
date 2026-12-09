import React, { useEffect, useState } from "react";
import { AlertCircle, ArrowRight, ArrowUpRight, CheckCircle2, Clock, Inbox, Loader2, RotateCw, Search, ShieldCheck, X } from "lucide-react";

// Staff view of what the background agent did: whether it is running, how many
// jobs it found and checked, how many reached students, and what holds it back.
// It loads once when opened; Refresh fetches again (no timed polling).

const time = (t) => new Date(t).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
const dayName = (key, today) => {
  if (key === today) return "Today";
  const d = new Date(key + "T00:00:00Z");
  return d.toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
};
function ago(t, now) {
  const minutes = Math.round((now - t) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

const STATE = {
  working: { label: "The agent is working", tone: "green" },
  late: { label: "The agent is running late", tone: "amber" },
  stopped: { label: "The agent has stopped", tone: "red" },
};

const BUDGETS = [
  ["research", "Lead checks", "Web searches to check a lead from LinkedIn, Naukri or an alert"],
  ["discovery", "Job searches", "Searches that look for new fresher jobs"],
  ["companies", "Company finder", "Searches that find new employers to watch"],
  ["ai", "AI page reads", "Pages read by AI when they carry no job data"],
];

// One line per step of an hourly cycle, in plain words.
function cycleLines(steps) {
  const lines = [];
  const imap = steps.imap;
  if (imap?.error) lines.push(["error", `Job alert emails: failed (${imap.error})`]);
  else if (imap && !imap.skipped)
    lines.push(["ok", `Job alert emails: ${plural(imap.messages, "email")} read, ${plural(imap.leads, "lead")}` +
      (imap.excluded != null ? ` (${imap.excluded} screened out, ${imap.held} kept)` : "")]);
  const feeds = steps.feeds;
  if (feeds?.error) lines.push(["error", `Public job feeds: failed (${feeds.error})`]);
  else if (feeds?.leads) lines.push(["ok", `Public job feeds: ${plural(feeds.leads, "lead")}`]);
  const sheet = steps.sheet;
  if (sheet?.error) lines.push(["error", `Google Sheet: failed (${sheet.error})`]);
  else if (sheet && !sheet.skipped)
    lines.push(["ok", `Google Sheet: ${plural(sheet.totalRows, "row")}, ${sheet.jobsFound} new ${sheet.jobsFound === 1 ? "job" : "jobs"}`]);
  const r = steps.research;
  if (r?.error) lines.push(["error", `Lead checking: failed (${r.error})`]);
  else if (r?.skipped) lines.push(["warn", "Lead checking: off (no web search key)"]);
  else if (r) {
    const done = r.researched
      ? `checked ${plural(r.researched, "lead")}: ${r.official} official, ${r.rejected} rejected, ${r.needsStaff} for staff, ${r.notFound} not found`
      : "checked 0 leads";
    const limit = r.deferred ? " · daily limit reached" : "";
    lines.push([r.researched ? "ok" : limit ? "warn" : "ok", `Lead checking: ${done}${r.published ? ` · ${r.published} published` : ""}${limit}` +
      (r.waiting ? ` · ${r.waiting} waiting` : "")]);
  }
  const c = steps.companies;
  if (c?.error) lines.push(["error", `Careers pages: failed (${c.error})`]);
  else if (c)
    lines.push(["ok", c.checked
      ? `Careers pages: ${plural(c.checked, "company", "companies")} read` +
        (c.pagesRead ? ` (${plural(c.pagesRead, "job page")})` : "") +
        `, ${plural(c.jobs, "job")} found, ${c.published} published` + (c.blocked ? `, ${c.blocked} rejected` : "") +
        (c.old ? `, ${c.old} skipped as posted too long ago` : "")
      : `Careers pages: none due this hour${c.found?.added ? ` · ${c.found.added} new companies added` : ""}`]);
  const scan = steps.scan;
  if (scan && scan.status !== "waiting")
    lines.push([scan.status === "partial" ? "warn" : "ok", `Hourly job scan: ${scan.status === "partial" ? "finished with some sources unreachable" : scan.status}` +
      (scan.total ? ` (${scan.step} of ${scan.total} steps)` : "")]);
  if (steps.cycle?.error) lines.push(["error", `Cycle failed: ${steps.cycle.error}`]);
  return lines;
}

const TABS = [
  ["overview", "Overview"],
  ["companies", "Company websites"],
  ["week", "Last 7 days"],
  ["log", "Hourly log"],
  ["details", "Technical details"],
];

export default function AgentReport({ api, onReview, details }) {
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [tab, setTab] = useState("overview");
  const [period, setPeriod] = useState("today");

  async function load() {
    setLoading(true);
    setError("");
    try {
      setReport(await api("/agent"));
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { load(); }, []);

  if (!report)
    return (
      <section className="ar-panel ar-loading" aria-busy={loading}>
        {error ? <p className="ar-error"><AlertCircle size={16} /> {error} <button onClick={load}>Try again</button></p>
          : <p><Loader2 size={16} className="spin" /> Loading agent report…</p>}
      </section>
    );

  const { health, now, days, queue, budgets, live, problems, cycles, autoPublish } = report;
  const today = days[0];
  const state = STATE[health.state];
  const shownCycles = showAll ? cycles : cycles.slice(0, 6);
  const span = period === "today" ? [today] : days;
  const sum = (pick) => span.reduce((total, day) => total + pick(day), 0);
  const found = {
    total: sum((d) => d.found.total), emails: sum((d) => d.found.emails), web: sum((d) => d.found.web),
    careers: sum((d) => d.found.careers), other: sum((d) => d.found.feeds + d.found.other),
  };

  return (
    <div className="ar">
      <section className={`ar-status ${state.tone}`}>
        <span className="ar-dot" aria-hidden="true" />
        <div>
          <h2>{state.label}</h2>
          <p>
            {health.lastAt ? <>Last run {ago(health.lastAt, now)}</> : "No run yet"}
            {" · "}Next run at {time(health.nextAt)}
          </p>
        </div>
        <div className="ar-live">
          <b>{live}</b>
          <span>{live === 1 ? "job is" : "jobs are"} live for students now</span>
        </div>
        <button className="button" onClick={load} disabled={loading}>
          {loading ? <Loader2 size={15} className="spin" /> : <RotateCw size={15} />} Refresh
        </button>
      </section>

      <div className="ar-tabs" role="tablist" aria-label="Agent report">
        {TABS.map(([id, label]) => (
          <button key={id} role="tab" id={`ar-tab-${id}`} aria-selected={tab === id} aria-controls="ar-tabpanel"
            className={tab === id ? "active" : ""} onClick={() => setTab(id)}>
            {label}
            {id === "overview" && problems.length > 0 && <span className="ar-count">{problems.length}</span>}
          </button>
        ))}
      </div>

      <div id="ar-tabpanel" role="tabpanel" aria-labelledby={`ar-tab-${tab}`}>
        {tab === "overview" && (
          <>
            <section className="ar-panel">
              <h3><span className="ar-num">1</span> Needs your attention</h3>
              {problems.length ? (
                <ul className="ar-problems">
                  {problems.map((p, i) => (
                    <li key={i} className={p.level}>
                      <AlertCircle size={18} aria-hidden="true" />
                      <div>
                        <b>{p.title}</b>
                        <p>{p.text}</p>
                        {p.fix && <p className="ar-fix"><span>What to do:</span> {p.fix}</p>}
                        {p.review && onReview && (
                          <button className="button" onClick={onReview}>Open Verification review <ArrowRight size={14} /></button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="ar-ok"><CheckCircle2 size={16} /> Nothing needs your attention.</p>
              )}
            </section>

            <section className="ar-panel">
              <div className="ar-head">
                <h3><span className="ar-num">2</span> How jobs moved</h3>
                <div className="ar-switch" role="group" aria-label="Period">
                  <button aria-pressed={period === "today"} onClick={() => setPeriod("today")}>Today</button>
                  <button aria-pressed={period === "week"} onClick={() => setPeriod("week")}>Last 7 days</button>
                </div>
              </div>
              <ol className="ar-steps">
                <Step icon={Inbox} value={found.total} label="Found"
                  text="New jobs from alert emails, web search and company careers pages." />
                <Step icon={X} value={sum((d) => d.screenedOut)} label="Removed at once" tone="muted"
                  text="Asked for experience, were senior roles or were outside India." />
                <Step icon={Search} value={sum((d) => d.checked.total)} label="Checked by the agent"
                  text="The agent looked for the full job description to confirm it is for freshers." />
                <Step icon={ShieldCheck} value={sum((d) => d.published.agent + d.published.staff)} label="Published" tone="good"
                  text={`Shown to students. ${sum((d) => d.published.agent)} by the agent, ${sum((d) => d.published.staff)} by staff.`} />
              </ol>
              <p className="ar-sub ar-sources">
                Where the jobs came from: {found.emails} alert emails · {found.web} web search · {found.careers} careers pages
                {found.other ? ` · ${found.other} other` : ""}
              </p>
            </section>

            <section className="ar-panel">
              <h3><span className="ar-num">3</span> Waiting right now</h3>
              <p className="ar-sub">Only openings from the last {report.newJobDays} days are collected and checked. Older ones are left out.</p>
              <div className="ar-tocheck">
                <div>
                  <b>{queue.toCheck.total}</b>
                  <span>leads in Verification review, under "Leads to check"</span>
                </div>
                {onReview && queue.toCheck.total > 0 && (
                  <button className="button" onClick={() => onReview("unsure")}>Review them <ArrowRight size={14} /></button>
                )}
              </div>
              <ul className="ar-waiting">
                <li>
                  <b>{queue.toCheck.unsure}</b>
                  <span><strong>Agent unsure.</strong> The agent found the job description but was not sure it is for freshers. Quickest to check.</span>
                  {queue.toCheck.unsure > 0 && onReview && <button className="ar-link" onClick={() => onReview("unsure")}>Open</button>}
                </li>
                <li>
                  <b>{queue.toCheck.noDescription}</b>
                  <span><strong>No description found.</strong> The agent searched but found no full job description.</span>
                  {queue.toCheck.noDescription > 0 && onReview && <button className="ar-link" onClick={() => onReview("noDescription")}>Open</button>}
                </li>
                <li>
                  <b>{queue.toCheck.notChecked}</b>
                  <span>
                    <strong>Not checked yet.</strong> The agent checks these as its daily limit allows.
                  </span>
                  {queue.toCheck.notChecked > 0 && onReview && <button className="ar-link" onClick={() => onReview("notChecked")}>Open</button>}
                </li>
              </ul>
              {autoPublish && (
                <p className="ar-note">
                  <CheckCircle2 size={14} /> Auto-publish is on: when the agent confirms a fresher job on the company's own website,
                  it goes live at once. That is why "Ready to Publish" in Verification review is usually empty.
                </p>
              )}
            </section>

            <section className="ar-panel">
              <h3><span className="ar-num">4</span> Daily limits</h3>
              <p className="ar-sub">Paid searches the agent may use each day. They reset at midnight India time.</p>
              <div className="ar-budgets">
                {BUDGETS.filter(([kind]) => budgets[kind]).map(([kind, label, what]) => {
                  const b = budgets[kind];
                  const full = b.limit > 0 && b.today >= b.limit;
                  return (
                    <div key={kind} className="ar-budget">
                      <div><b>{label}</b><span>{b.today} of {b.limit} used</span></div>
                      <div className="ar-meter" role="meter" aria-valuemin={0} aria-valuemax={b.limit} aria-valuenow={b.today} aria-label={label}>
                        <span className={full ? "full" : ""} style={{ width: `${b.limit ? Math.min(100, (b.today / b.limit) * 100) : 0}%` }} />
                      </div>
                      <small>{full && b.reachedAt ? `Used up at ${time(b.reachedAt)}. ${what}.` : `${what}.`}</small>
                    </div>
                  );
                })}
              </div>
            </section>
          </>
        )}

        {tab === "companies" && <CompanyWebsites companies={report.companies} now={now} />}

        {tab === "week" && (
          <section className="ar-panel">
            <h3>Last 7 days, day by day</h3>
            <dl className="ar-legend">
              <div><dt>Found</dt><dd>new jobs that came in</dd></div>
              <div><dt>Removed</dt><dd>dropped at once (experience, senior, outside India)</dd></div>
              <div><dt>Checked</dt><dd>looked up by the agent</dd></div>
              <div><dt>Rejected</dt><dd>checked and not for freshers</dd></div>
              <div><dt>For staff</dt><dd>the agent was unsure or found no description</dd></div>
              <div><dt>Published</dt><dd>shown to students</dd></div>
            </dl>
            <div className="ar-table-wrap">
              <table className="ar-table">
                <thead>
                  <tr>
                    <th scope="col">Day</th>
                    <th scope="col">Found</th>
                    <th scope="col">Removed</th>
                    <th scope="col">Checked</th>
                    <th scope="col">Rejected</th>
                    <th scope="col">For staff</th>
                    <th scope="col">Published</th>
                  </tr>
                </thead>
                <tbody>
                  {days.map((d) => (
                    <tr key={d.day}>
                      <th scope="row">{dayName(d.day, today.day)}</th>
                      <td title={`${d.found.emails} alert emails · ${d.found.web} web · ${d.found.careers} careers pages`}>{d.found.total}</td>
                      <td>{d.screenedOut}</td>
                      <td>{d.checked.total}</td>
                      <td>{d.checked.rejected}</td>
                      <td>{d.checked.needsStaff + d.checked.notFound}</td>
                      <td className={d.published.agent + d.published.staff ? "good" : ""}>{d.published.agent + d.published.staff}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row">Total</th>
                    <td>{days.reduce((t, d) => t + d.found.total, 0)}</td>
                    <td>{days.reduce((t, d) => t + d.screenedOut, 0)}</td>
                    <td>{days.reduce((t, d) => t + d.checked.total, 0)}</td>
                    <td>{days.reduce((t, d) => t + d.checked.rejected, 0)}</td>
                    <td>{days.reduce((t, d) => t + d.checked.needsStaff + d.checked.notFound, 0)}</td>
                    <td className="good">{days.reduce((t, d) => t + d.published.agent + d.published.staff, 0)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>
        )}

        {tab === "log" && (
          <section className="ar-panel">
            <h3>Hourly log</h3>
            <p className="ar-sub">The agent runs once an hour. Each run reads emails, checks leads and reads careers pages.
              Green is fine, orange needs a look, red failed.</p>
            {cycles.length ? (
              <>
                <ul className="ar-cycles">
                  {shownCycles.map((c) => (
                    <li key={c.startedAt}>
                      <div className="ar-cycle-time">
                        <Clock size={14} /> {time(c.startedAt)}
                        <small>took {Math.max(1, Math.round((c.endedAt - c.startedAt) / 60000))} min</small>
                      </div>
                      <ul>
                        {cycleLines(c.steps).map(([tone, text], i) => <li key={i} className={tone}>{text}</li>)}
                      </ul>
                    </li>
                  ))}
                </ul>
                {cycles.length > 6 && (
                  <button className="ar-more" onClick={() => setShowAll(!showAll)}>
                    {showAll ? "Show fewer" : `Show all ${cycles.length} runs`}
                  </button>
                )}
              </>
            ) : (
              <p className="ar-sub">The next hourly run will appear here.</p>
            )}
          </section>
        )}

        {tab === "details" && (
          <>
            <p className="ar-sub">For the developer: every source the hourly job scan opened, and its result.</p>
            {details}
          </>
        )}
      </div>
    </div>
  );
}

const when = (t) => new Date(t).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short",
  hour: "numeric", minute: "2-digit" });
const SITE_STATUS = {
  ok: ["Jobs found", "good"],
  "no-jobs": ["Read: no fresher jobs for our tracks", "muted"],
  waiting: ["Waiting for AI reading (today's limit reached)", "warn"],
  "no-careers": ["No careers page found", "muted"],
  blocked: ["The site does not allow automated reading", "bad"],
  error: ["Could not open the site", "bad"],
  new: ["Not read yet", "muted"],
};

// Every company website the agent reads for free, and what it found on each.
function CompanyWebsites({ companies, now }) {
  const big = companies.list.filter((c) => c.sitemap);
  const others = companies.list.filter((c) => !c.sitemap);
  return (
    <>
      <p className="ar-sub">
        The agent reads these companies' own careers websites. This is free: no paid search is used.
        Big employers are read every hour until all their India IT jobs are read. Other companies are read every day;
        a page that has not changed since the last full read is not read again in full.
      </p>
      {big.map((c) => (
        <section className="ar-panel" key={c.website}>
          <div className="ar-head">
            <h3>{c.name}</h3>
            <a className="ar-link" href={c.careersUrl || c.website} target="_blank" rel="noreferrer">
              Open their careers site <ArrowUpRight size={13} />
            </a>
          </div>
          <ul className="ar-facts">
            <li><span>Last read</span><b>{c.checkedAt ? `${ago(c.checkedAt, now)} (${when(c.checkedAt)})` : "Not yet"}</b></li>
            <li><span>Next read</span><b>{c.nextCheckAt && c.nextCheckAt > now ? when(c.nextCheckAt) : "In the next hourly run"}</b></li>
            <li>
              <span>Job pages read</span>
              <b>{c.progress ? `${c.pagesRead} of ${c.progress.jobs}` : c.pagesRead}</b>
            </li>
            <li><span>Jobs found for students</span><b>{c.jobs}</b></li>
          </ul>
          {c.progress && (
            <p className="ar-sub">
              {c.progress.jobs} India IT jobs on their list. {c.progress.unread
                ? `${c.progress.unread} still to read; the agent reads up to 30 an hour, newest first.`
                : "All of them have been read; new ones are read as they appear."}
            </p>
          )}
          {c.log.length ? (
            <div className="ar-table-wrap">
              <table className="ar-table ar-jobs">
                <thead>
                  <tr><th scope="col">Job the agent read</th><th scope="col">Posted</th><th scope="col">What happened</th><th scope="col" className="ar-readat">Read at</th></tr>
                </thead>
                <tbody>
                  {c.log.map((entry, i) => (
                    <tr key={entry.url + i}>
                      <th scope="row"><a href={entry.url} target="_blank" rel="noreferrer">{entry.title || "Job page"}</a></th>
                      <td>{entry.posted || "—"}</td>
                      <td className={`ar-result tone-${entry.tone || "plain"}`}>{entry.result}</td>
                      <td className="ar-readat">{when(entry.at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {c.pagesRead > c.log.length && (
            <p className="ar-sub ar-after">
              {c.pagesRead - c.log.length} job {c.pagesRead - c.log.length === 1 ? "page was" : "pages were"} read before
              this list was added, so {c.pagesRead - c.log.length === 1 ? "it is" : "they are"} not shown. Every new read appears here.
            </p>
          )}
        </section>
      ))}
      <section className="ar-panel">
        <h3>Other company careers pages</h3>
        <p className="ar-sub">
          {companies.total} companies on the list. {others.length < companies.total - big.length
            ? `The ${others.length} read most recently are shown.` : ""}
        </p>
        {others.length ? (
          <div className="ar-table-wrap">
            <table className="ar-table ar-jobs">
              <thead>
                <tr><th scope="col">Company</th><th scope="col">Last read</th><th scope="col">What happened</th><th scope="col">Jobs found</th></tr>
              </thead>
              <tbody>
                {others.map((c) => {
                  const [text, tone] = SITE_STATUS[c.status] || [c.status, "muted"];
                  return (
                    <tr key={c.website}>
                      <th scope="row"><a href={c.careersUrl || c.website} target="_blank" rel="noreferrer">{c.name}</a></th>
                      <td>{c.checkedAt ? when(c.checkedAt) : "Not yet"}</td>
                      <td className={`ar-result tone-${tone}`}>
                        {text}
                        {c.note && <small className="ar-site-note">{c.note}</small>}
                        {c.unchangedSince && <small className="ar-site-note">No change since {when(c.unchangedSince)}.</small>}
                      </td>
                      <td>{c.jobs}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="ar-sub">No other companies yet.</p>
        )}
      </section>
    </>
  );
}

function Step({ icon: Icon, value, label, text, tone = "" }) {
  return (
    <li className={tone}>
      <Icon size={17} aria-hidden="true" />
      <b>{value}</b>
      <strong>{label}</strong>
      <span>{text}</span>
    </li>
  );
}
