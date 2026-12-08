import React, { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Clock, Inbox, Loader2, RotateCw, Search, ShieldCheck, Users } from "lucide-react";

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
  ["research", "Lead checks", "web searches to check a lead from LinkedIn, Naukri or an alert"],
  ["discovery", "Job searches", "searches that look for new fresher jobs"],
  ["companies", "Company finder", "searches that find new employers to watch"],
  ["ai", "AI page reads", "pages read by AI when they carry no job data"],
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
      ? `Careers pages: ${plural(c.checked, "company", "companies")} read, ${plural(c.jobs, "job")} found, ${c.published} published` +
        (c.blocked ? `, ${c.blocked} blocked` : "")
      : `Careers pages: none due this hour${c.found?.added ? ` · ${c.found.added} new companies added` : ""}`]);
  const scan = steps.scan;
  if (scan && scan.status !== "waiting")
    lines.push([scan.status === "partial" ? "warn" : "ok", `Hourly job scan: ${scan.status === "partial" ? "finished with some sources unreachable" : scan.status}` +
      (scan.total ? ` (${scan.step} of ${scan.total} steps)` : "")]);
  if (steps.cycle?.error) lines.push(["error", `Cycle failed: ${steps.cycle.error}`]);
  return lines;
}

export default function AgentReport({ api }) {
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [showAll, setShowAll] = useState(false);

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

  const { health, now, days, queue, budgets, live, problems, cycles, autoPublish, scan, totals } = report;
  const today = days[0];
  const state = STATE[health.state];
  const max = Math.max(1, ...days.map((d) => d.found.total));
  const shownCycles = showAll ? cycles : cycles.slice(0, 6);

  return (
    <div className="ar">
      <section className={`ar-status ${state.tone}`}>
        <span className="ar-dot" aria-hidden="true" />
        <div>
          <h2>{state.label}</h2>
          <p>
            {health.lastAt ? <>Last report {ago(health.lastAt, now)} ({time(health.lastAt)})</> : "No report yet"}
            {" · "}next hourly cycle at {time(health.nextAt)}
            {scan ? <> · last job scan found {plural(scan.leads, "lead")}</> : null}
          </p>
        </div>
        <button className="button" onClick={load} disabled={loading}>
          {loading ? <Loader2 size={15} className="spin" /> : <RotateCw size={15} />} Refresh
        </button>
      </section>

      {problems.length > 0 && (
        <section className="ar-panel">
          <h3>What is holding the agent back</h3>
          <ul className="ar-problems">
            {problems.map((p, i) => (
              <li key={i} className={p.level}>
                <AlertCircle size={16} aria-hidden="true" />
                <span>{p.text}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="stats-grid ar-stats">
        <Tile icon={Inbox} label="New jobs found today" value={today.found.total}
          note={`${today.found.emails} from alert emails · ${today.found.web} web · ${today.found.careers} careers pages`} />
        <Tile icon={Search} label="Checked by the agent today" value={today.checked.total}
          note={`${today.screenedOut} more screened out on arrival`} />
        <Tile icon={ShieldCheck} label="Published today" value={today.published.agent + today.published.staff}
          note={`${today.published.agent} by the agent · ${today.published.staff} by staff`} />
        <Tile icon={Users} label="Live for students now" value={live}
          note={autoPublish ? "Official fresher jobs go live automatically" : "Each job waits for staff approval"} />
      </div>

      <section className="ar-panel">
        <h3>Where the jobs go</h3>
        <p className="ar-sub">Last 7 days. Every new job is screened on arrival; the rest wait for the agent to check them against a full job description.</p>
        <ol className="ar-flow">
          <li><b>{totals.found}</b><span>new jobs found</span></li>
          <li><b>{days.reduce((s, d) => s + d.screenedOut, 0)}</b><span>screened out on arrival (experience, senior or outside India)</span></li>
          <li><b>{totals.checked}</b><span>checked by the agent</span></li>
          <li className="good"><b>{totals.published}</b><span>published to students</span></li>
        </ol>
        <div className="ar-queue">
          <div><b>{queue.leads}</b> leads waiting for the agent{queue.groups !== queue.leads ? ` (${queue.groups} distinct jobs)` : ""}</div>
          <div><b>{queue.needsStaff}</b> need a person: in Verification review under "Leads to check"</div>
          <div><b>{queue.notFound}</b> where the agent found no full description</div>
        </div>
        {autoPublish && (
          <p className="ar-note">
            <CheckCircle2 size={14} /> Auto-publish is on. When the agent confirms a fresher job on the employer's own site it goes
            live straight away, so "Ready to Publish" in Verification review is usually empty.
          </p>
        )}
      </section>

      <section className="ar-panel">
        <h3>Day by day</h3>
        <div className="ar-table-wrap">
          <table className="ar-table">
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col">Found</th>
                <th scope="col" className="ar-bar-col"><span className="sr-only">Found, as a bar</span></th>
                <th scope="col">Screened out</th>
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
                  <td title={`${d.found.emails} alert emails · ${d.found.web} web · ${d.found.careers} careers pages · ${d.found.feeds + d.found.other} other`}>
                    {d.found.total}
                  </td>
                  <td className="ar-bar-col"><span className="ar-bar" style={{ width: `${(d.found.total / max) * 100}%` }} /></td>
                  <td>{d.screenedOut}</td>
                  <td>{d.checked.total}</td>
                  <td>{d.checked.rejected}</td>
                  <td>{d.checked.needsStaff + d.checked.notFound}</td>
                  <td className={d.published.agent + d.published.staff ? "good" : ""}>{d.published.agent + d.published.staff}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="ar-panel">
        <h3>Daily limits</h3>
        <p className="ar-sub">Paid searches and AI reads reset at midnight India time.</p>
        <div className="ar-budgets">
          {BUDGETS.filter(([kind]) => budgets[kind]).map(([kind, label, what]) => {
            const b = budgets[kind];
            const full = b.limit > 0 && b.today >= b.limit;
            return (
              <div key={kind} className="ar-budget">
                <div><b>{label}</b><span>{b.today} of {b.limit}</span></div>
                <div className="ar-meter" role="meter" aria-valuemin={0} aria-valuemax={b.limit} aria-valuenow={b.today} aria-label={label}>
                  <span className={full ? "full" : ""} style={{ width: `${b.limit ? Math.min(100, (b.today / b.limit) * 100) : 0}%` }} />
                </div>
                <small>{full && b.reachedAt ? `Used up at ${time(b.reachedAt)}` : what}</small>
              </div>
            );
          })}
        </div>
      </section>

      <section className="ar-panel">
        <h3>Recent hourly cycles</h3>
        {cycles.length ? (
          <>
            <ul className="ar-cycles">
              {shownCycles.map((c) => (
                <li key={c.startedAt}>
                  <div className="ar-cycle-time">
                    <Clock size={14} /> {time(c.startedAt)}
                    <small>{Math.max(1, Math.round((c.endedAt - c.startedAt) / 60000))} min</small>
                  </div>
                  <ul>
                    {cycleLines(c.steps).map(([tone, text], i) => <li key={i} className={tone}>{text}</li>)}
                  </ul>
                </li>
              ))}
            </ul>
            {cycles.length > 6 && (
              <button className="ar-more" onClick={() => setShowAll(!showAll)}>
                {showAll ? "Show fewer" : `Show all ${cycles.length} cycles`}
              </button>
            )}
          </>
        ) : (
          <p className="ar-sub">The first hourly cycle after this update will appear here.</p>
        )}
      </section>
    </div>
  );
}

function Tile({ icon: Icon, label, value, note }) {
  return (
    <div className="stat-card">
      <div><span>{label}</span><Icon size={18} /></div>
      <strong>{value}</strong>
      <small>{note}</small>
    </div>
  );
}
