import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Search, MapPin, Bookmark, BookmarkCheck, ArrowUpRight, X, ShieldCheck, Quote, Briefcase,
  KanbanSquare, UserRound, Sparkles, SlidersHorizontal, Users, FileText, Upload, Trash2,
  Download, Plus, LogOut, ChevronDown, Clock, Check, Loader2, LockKeyhole, Bell, BellRing, Megaphone, CreditCard,
} from "lucide-react";
import { matchesJobSearch } from "../data";
import {
  STAGES, stageLabel, TRACKS, ago, hostOf, safeLink, staffChecked, applyLink, applySiteName, viaLinkedIn, experienceLabel, wider,
  isRemote, matchesProfile, skillMatch, fitScore, profileCompleteness, postedAt, postedLabel,
} from "./shared";
import { pushSupport, deviceSubscription, enablePush, disablePush } from "./push";
import "./student.css";

const PAGES = [
  ["jobs", "Jobs", Briefcase],
  ["tracker", "Tracker", KanbanSquare],
  ["profile", "Profile", UserRound],
];
const ICON = { size: 17, strokeWidth: 1.75 };

function useHashPage() {
  const read = () => {
    const hash = window.location.hash.slice(1);
    return PAGES.some(([id]) => id === hash) ? hash : "jobs";
  };
  const [page, setPage] = useState(read);
  useEffect(() => {
    const onHash = () => setPage(read());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  return [page, (next) => {
    window.location.hash = next;
    setPage(next);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }];
}

const siteName = (source) => String(source || "a job site").replace(/^www\./, "");

function Initial({ name }) {
  return <span className="sa-initial" aria-hidden="true">{String(name || "?").trim()[0]?.toUpperCase()}</span>;
}

function Evidence({ job }) {
  if (staffChecked(job))
    return (
      <p className="sa-evidence">
        <ShieldCheck size={14} strokeWidth={1.75} /> {job.reviewedBy === "claude-agent" ? "Company checked by 1St-Role" : "Checked by the 1St-Role team"} · posted on {siteName(job.source)}
      </p>
    );
  return (
    <p className="sa-evidence">
      <Quote size={14} strokeWidth={1.75} />
      <span>
        {job.quote ? <q>{job.quote}</q> : "Fresher eligibility confirmed"}
        {hostOf(job.officialUrl) ? <> · on {hostOf(job.officialUrl)}</> : null}
      </span>
    </p>
  );
}

function JobCard({ job, stage, match, onOpen, onSave }) {
  return (
    <article className="sa-job" onClick={onOpen}>
      <div className="sa-job-head">
        <Initial name={job.company} />
        <div className="sa-job-title">
          <h3>
            <button onClick={(e) => { e.stopPropagation(); onOpen(); }}>{job.title}</button>
          </h3>
          <span>{job.company}</span>
        </div>
        <button
          className={`sa-icon-btn ${stage ? "is-on" : ""}`}
          aria-label={stage ? `In your tracker: ${stageLabel[stage]}` : `Save ${job.title}`}
          title={stage ? `In tracker · ${stageLabel[stage]}` : "Save to tracker"}
          onClick={(e) => { e.stopPropagation(); if (!stage) onSave(); }}
        >
          {stage ? <BookmarkCheck {...ICON} /> : <Bookmark {...ICON} />}
        </button>
      </div>
      <div className="sa-job-meta">
        <span><MapPin size={14} strokeWidth={1.75} />{job.location || "India"}</span>
        <span>{experienceLabel(job)}</span>
        {match !== null && <span className="sa-match">{match}% skill match</span>}
      </div>
      <Evidence job={job} />
      <div className="sa-job-foot">
        <span><Clock size={13} strokeWidth={1.75} /> {postedLabel(job)}</span>
        {stage && <span className={`sa-stage sa-stage-${stage}`}>{stageLabel[stage]}</span>}
      </div>
    </article>
  );
}

function JobsPage({ live, prefs, stageOf, open, save, goProfile }) {
  const [query, setQuery] = useState("");
  const [track, setTrack] = useState("all");
  const [city, setCity] = useState("");
  const [remoteOnly, setRemoteOnly] = useState(false);
  const [posted, setPosted] = useState("any");
  const [forMe, setForMe] = useState(false);
  const [sort, setSort] = useState("best");
  const [showFilters, setShowFilters] = useState(false);
  const jobs = live.jobs;
  const cities = useMemo(() => [...new Set(jobs.filter((j) => !isRemote(j))
    .map((j) => String(j.location || "").split(/[,/]/)[0].trim()).filter(Boolean))].sort(), [jobs]);
  const shown = useMemo(() => {
    const maxAge = posted === "any" ? Infinity : Number(posted) * 86400000;
    return jobs
      .filter((job) => track === "all" || job.track === track)
      .filter((job) => !city || String(job.location || "").toLowerCase().includes(city.toLowerCase()))
      .filter((job) => !remoteOnly || isRemote(job))
      .filter((job) => Date.now() - postedAt(job) <= maxAge)
      .filter((job) => !forMe || matchesProfile(job, prefs))
      .filter((job) => matchesJobSearch(job, query))
      .sort((a, b) => sort === "new"
        ? postedAt(b) - postedAt(a)
        : fitScore(b, prefs) - fitScore(a, prefs));
  }, [jobs, track, city, remoteOnly, posted, forMe, query, sort, prefs]);
  const picks = useMemo(() => (prefs.track
    ? [...jobs].filter((job) => matchesProfile(job, prefs)).sort((a, b) => fitScore(b, prefs) - fitScore(a, prefs)).slice(0, 3)
    : []), [jobs, prefs]);
  const activeFilters = [city, remoteOnly, posted !== "any", forMe].filter(Boolean).length;
  const reset = () => { setQuery(""); setTrack("all"); setCity(""); setRemoteOnly(false); setPosted("any"); setForMe(false); };

  return (
    <>
      {picks.length > 0 && (
        <section className="sa-picks" aria-labelledby="picks-title">
          <h2 id="picks-title"><Sparkles {...ICON} /> Best for you today</h2>
          <div className="sa-picks-row">
            {picks.map((job) => (
              <button key={job.id} className="sa-pick" onClick={() => open(job)}>
                <b>{job.title}</b>
                <span>{job.company} · {job.location}</span>
                <small>{skillMatch(job, prefs) !== null ? `${skillMatch(job, prefs)}% skill match` : experienceLabel(job)}</small>
              </button>
            ))}
          </div>
        </section>
      )}
      {!prefs.track && (
        <button className="sa-nudge" onClick={goProfile}>
          <Sparkles {...ICON} />
          <span><b>Tell us your role and city.</b> We will put the best matches first and can email you new ones.</span>
          <ArrowUpRight {...ICON} />
        </button>
      )}

      <section className="sa-search" aria-label="Search jobs">
        <label className="sa-search-box">
          <Search {...ICON} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search role, skill or company"
            aria-label="Search role, skill or company"
          />
          {query && <button className="sa-clear" aria-label="Clear search" onClick={() => setQuery("")}><X size={15} /></button>}
        </label>
        <button className={`sa-filter-btn ${showFilters ? "is-on" : ""}`} onClick={() => setShowFilters(!showFilters)} aria-expanded={showFilters}>
          <SlidersHorizontal {...ICON} /> Filters{activeFilters ? ` · ${activeFilters}` : ""}
        </button>
      </section>
      <div className="sa-chips" role="group" aria-label="Role">
        {[["all", "All roles"], ...TRACKS.map((t) => [t, t])].map(([id, label]) => (
          <button key={id} className={`sa-chip ${track === id ? "is-on" : ""}`} aria-pressed={track === id} onClick={() => setTrack(id)}>
            {label}
          </button>
        ))}
      </div>
      {showFilters && (
        <div className="sa-filters">
          <label>
            City
            <select value={city} onChange={(e) => setCity(e.target.value)}>
              <option value="">Any city</option>
              {cities.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label>
            Posted within
            <select value={posted} onChange={(e) => setPosted(e.target.value)}>
              <option value="any">Any time</option>
              <option value="3">3 days</option>
              <option value="7">7 days</option>
              <option value="14">14 days</option>
            </select>
          </label>
          <label className="sa-switch">
            <input type="checkbox" checked={remoteOnly} onChange={(e) => setRemoteOnly(e.target.checked)} />
            <span /> Remote only
          </label>
          <label className="sa-switch">
            <input type="checkbox" checked={forMe} disabled={!prefs.track} onChange={(e) => setForMe(e.target.checked)} />
            <span /> Only my role and city
          </label>
        </div>
      )}
      <div className="sa-results-bar">
        <span>{shown.length} {shown.length === 1 ? "job" : "jobs"}</span>
        <label>
          Sort
          <select value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="best">Best match</option>
            <option value="new">Newest</option>
          </select>
        </label>
      </div>

      {shown.length ? (
        <>
          {shown.some((job) => !wider(job)) && (
            <div className="sa-grid">
              {shown.filter((job) => !wider(job)).map((job, i) => (
                <div key={job.id} className="sa-rise" style={{ "--i": Math.min(i, 8) }}>
                  <JobCard job={job} stage={stageOf[job.id]} match={skillMatch(job, prefs)} onOpen={() => open(job)} onSave={() => save(job)} />
                </div>
              ))}
            </div>
          )}
          {shown.some(wider) && (
            <section className="sa-wider" aria-labelledby="wider-title">
              <h2 id="wider-title">Also open to freshers · 0–2 and 0–3 years</h2>
              <p>These employers ask for 0–2 or 0–3 years of experience, so freshers can apply. Each job shows its range. Read the requirements before applying.</p>
              <div className="sa-grid">
                {[...shown.filter((job) => job.experienceBand === "0-2"), ...shown.filter((job) => job.experienceBand === "0-3")].map((job, i) => (
                  <div key={job.id} className="sa-rise" style={{ "--i": Math.min(i, 8) }}>
                    <JobCard job={job} stage={stageOf[job.id]} match={skillMatch(job, prefs)} onOpen={() => open(job)} onSave={() => save(job)} />
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      ) : (
        <div className="sa-empty">
          <Search size={26} strokeWidth={1.5} />
          <h3>{jobs.length ? "No jobs match these filters" : "No verified jobs right now"}</h3>
          <p>
            {jobs.length
              ? "Try another role or city, or clear the filters."
              : "New jobs are checked every few hours. Turn on daily alerts in your profile and we will email you."}
          </p>
          {jobs.length ? <button className="sa-btn" onClick={reset}>Clear filters</button>
            : <button className="sa-btn" onClick={goProfile}>Set up alerts</button>}
        </div>
      )}
    </>
  );
}

function PeoplePanel({ job, live, api, refresh, tell, People }) {
  const [busy, setBusy] = useState(false);
  const referral = live.referrals.find((r) => r.jobId === job.id) || live.referrals.find((r) => r.company === job.company);
  const run = async (action) => {
    setBusy(true);
    try {
      await action();
      await refresh();
    } catch (e) {
      tell(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="sa-panel-section">
      <h3><Users {...ICON} /> People in this field at {job.company}</h3>
      {!referral ? (
        <button className="sa-btn sa-btn-quiet" disabled={busy} onClick={() => run(() => api("/referrals", { jobId: job.id }))}>
          {busy ? <Loader2 size={15} className="sa-spin" /> : <Users size={15} strokeWidth={1.75} />} Look up people (1 company a day)
        </button>
      ) : referral.status === "completed" ? (
        <People data={referral} />
      ) : referral.status === "error" ? (
        <p className="sa-muted">{referral.message || "The lookup could not finish."}</p>
      ) : (
        <p className="sa-muted">
          Still looking.{" "}
          <button className="sa-link" disabled={busy} onClick={() => run(() => api(`/referrals/${referral.id}`))}>Refresh</button>
        </p>
      )}
      <p className="sa-note">
        Read a person’s profile before writing. Send one short, polite message that mentions this job, and do not ask
        for a referral in the first message. 1St-Role never shares email addresses or phone numbers.
      </p>
    </section>
  );
}

function JobPanel({ job, application, prefs, onClose, setStage, live, api, refresh, tell, People }) {
  const closeRef = useRef(null);
  const [notes, setNotes] = useState(application?.notes || "");
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const apply = applyLink(job);
  const match = skillMatch(job, prefs);
  const mine = new Set((prefs.skills || []).map((s) => s.toLowerCase()));
  return (
    <div className="sa-overlay" onClick={onClose}>
      <aside className="sa-panel" role="dialog" aria-modal="true" aria-labelledby="panel-title" onClick={(e) => e.stopPropagation()}>
        <button ref={closeRef} className="sa-icon-btn sa-panel-close" aria-label="Close" onClick={onClose}><X {...ICON} /></button>
        <div className="sa-panel-head">
          <Initial name={job.company} />
          <div>
            <h2 id="panel-title">{job.title}</h2>
            <p>{job.company} · {job.location || "India"} · {job.track}</p>
          </div>
        </div>

        <section className="sa-check">
          <div className="sa-check-title"><ShieldCheck {...ICON} /> What we checked</div>
          {staffChecked(job) ? (
            <>
              {job.reviewedBy === "claude-agent" ? (
                <p>
                  This job is posted on LinkedIn. 1St-Role checked that {job.company} is a real company with its own website
                  {hostOf(job.companyCareersUrl) ? <> ({hostOf(job.companyCareersUrl)})</> : null} that links to its LinkedIn, that the job title says it
                  is for freshers, and that it is in India. Checked {ago(job.staffCheckedAt)}. Read the full job on LinkedIn before you apply.
                </p>
              ) : (
                <p>A 1St-Role team member opened this job, confirmed the company is real, that freshers or 0–1 years can apply, and that it is in India. Checked {ago(job.staffCheckedAt)}.</p>
              )}
              {viaLinkedIn(job) && job.reviewedBy !== "claude-agent" && (
                <p>
                  {job.company} takes applications through LinkedIn: its own careers page
                  {hostOf(job.companyCareersUrl) ? <> ({hostOf(job.companyCareersUrl)})</> : null} sends applicants there.
                </p>
              )}
            </>
          ) : (
            <>
              {job.quote && <blockquote>“{job.quote}”</blockquote>}
              <p>
                {postedLabel(job)}. Read on {hostOf(job.officialUrl) || "the employer’s own page"} {ago(job.checkedAt)}: still open,
                full-time, India, and no experience requirement in the description.
              </p>
            </>
          )}
        </section>

        <div className="sa-panel-actions">
          {apply && (
            <a className="sa-btn sa-btn-primary" href={apply} target="_blank" rel="noopener noreferrer"
              onClick={() => { if (!application || application.stage === "saved") setStage(job, "applied"); }}>
              Apply on {applySiteName(job)} <ArrowUpRight size={15} />
            </a>
          )}
          <label className="sa-stage-select">
            <span>Tracker</span>
            <select value={application?.stage || ""} onChange={(e) => setStage(job, e.target.value || null)}>
              <option value="">Not tracked</option>
              {STAGES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <ChevronDown size={15} />
          </label>
        </div>
        {application && (
          <label className="sa-notes">
            Your notes
            <textarea
              value={notes}
              rows={3}
              maxLength={1000}
              placeholder="Who you spoke to, test dates, what to prepare"
              onChange={(e) => setNotes(e.target.value)}
              onBlur={() => notes !== (application.notes || "") && setStage(job, application.stage, notes)}
            />
          </label>
        )}

        {(job.skills || []).length > 0 && (
          <section className="sa-panel-section">
            <h3>Skills{match !== null ? ` · you have ${match}%` : ""}</h3>
            <div className="sa-skill-list">
              {job.skills.map((skill) => (
                <span key={skill} className={mine.has(skill.toLowerCase()) ? "is-mine" : ""}>
                  {mine.has(skill.toLowerCase()) && <Check size={13} />} {skill}
                </span>
              ))}
            </div>
          </section>
        )}
        {job.description && !staffChecked(job) && (
          <section className="sa-panel-section">
            <h3>About the role</h3>
            <p className="sa-description">{job.description.slice(0, 1800)}{job.description.length > 1800 ? "…" : ""}</p>
          </section>
        )}
        <PeoplePanel job={job} live={live} api={api} refresh={refresh} tell={tell} People={People} />
      </aside>
    </div>
  );
}

function TrackerPage({ live, setStage, open, goJobs }) {
  const applications = live.applications || [];
  const byId = Object.fromEntries(live.jobs.map((job) => [job.id, job]));
  if (!applications.length)
    return (
      <div className="sa-empty">
        <KanbanSquare size={26} strokeWidth={1.5} />
        <h3>Your tracker is empty</h3>
        <p>Save a job or apply to one and it appears here. Move it along as you hear back, and keep notes for each company.</p>
        <button className="sa-btn" onClick={goJobs}>Browse jobs</button>
      </div>
    );
  return (
    <div className="sa-board">
      {STAGES.map(([stage, label], column) => {
        const items = applications.filter((a) => a.stage === stage);
        return (
          <section key={stage} className={`sa-column sa-column-${stage}`} aria-label={label}>
            <h2>{label} <span>{items.length}</span></h2>
            {items.map((item) => {
              const live = byId[item.jobId];
              const link = safeLink(item.job?.applyUrl);
              return (
                <article key={item.jobId} className="sa-track-card">
                  <b>{item.job?.title}</b>
                  <span>{item.job?.company} · {item.job?.location}</span>
                  {item.notes && <p>{item.notes}</p>}
                  <small>Updated {ago(item.updatedAt)}{!live ? " · no longer listed" : ""}</small>
                  <div className="sa-track-actions">
                    {column > 0 && (
                      <button className="sa-link" onClick={() => setStage({ id: item.jobId }, STAGES[column - 1][0])}>
                        ← {STAGES[column - 1][1]}
                      </button>
                    )}
                    {column < STAGES.length - 1 && (
                      <button className="sa-link" onClick={() => setStage({ id: item.jobId }, STAGES[column + 1][0])}>
                        {STAGES[column + 1][1]} →
                      </button>
                    )}
                    {live ? <button className="sa-link" onClick={() => open(live)}>Details</button>
                      : link && <a className="sa-link" href={link} target="_blank" rel="noopener noreferrer">Job page</a>}
                  </div>
                </article>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}

function SkillInput({ skills, onChange }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const value = draft.trim().replace(/,$/, "");
    if (value && !skills.some((s) => s.toLowerCase() === value.toLowerCase()) && skills.length < 15) onChange([...skills, value]);
    setDraft("");
  };
  return (
    <div className="sa-skill-input">
      {skills.map((skill) => (
        <span key={skill}>
          {skill}
          <button type="button" aria-label={`Remove ${skill}`} onClick={() => onChange(skills.filter((s) => s !== skill))}><X size={12} /></button>
        </span>
      ))}
      <input
        value={draft}
        placeholder={skills.length ? "Add another" : "Java, SQL, Excel…"}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(); }
          if (e.key === "Backspace" && !draft && skills.length) onChange(skills.slice(0, -1));
        }}
        onBlur={add}
        aria-label="Add a skill"
      />
    </div>
  );
}

function ProfilePage({ live, api, refresh, tell }) {
  const saved = live.preferences || {};
  const [form, setForm] = useState(() => ({
    track: saved.track || "", location: saved.location || "", remote: Boolean(saved.remote),
    degree: saved.degree || "", college: saved.college || "", graduationYear: saved.graduationYear || "",
    skills: saved.skills || [], projects: saved.projects?.length ? saved.projects : [], alerts: Boolean(saved.alerts?.daily),
  }));
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [drag, setDrag] = useState(false);
  const fileRef = useRef(null);
  const set = (key) => (e) => setForm({ ...form, [key]: e?.target ? (e.target.type === "checkbox" ? e.target.checked : e.target.value) : e });
  const percent = profileCompleteness({ ...form, track: form.track || null }, live.resume);

  async function save(e) {
    e.preventDefault();
    setSaving(true);
    try {
      await api("/profile", {
        track: form.track || null, location: form.location, remote: form.remote, degree: form.degree,
        college: form.college, graduationYear: form.graduationYear, skills: form.skills,
        projects: form.projects.filter((p) => p.name.trim()), alerts: { daily: form.alerts },
        appliedIds: saved.appliedIds || [],
      });
      await refresh();
      tell("Profile saved.");
    } catch (error) {
      tell(error.message);
    } finally {
      setSaving(false);
    }
  }
  async function upload(file) {
    if (!file) return;
    if (file.type !== "application/pdf") return tell("Choose a PDF file.");
    if (file.size > 2 * 1024 * 1024) return tell("The resume must be 2 MB or smaller.");
    setUploading(true);
    try {
      const response = await fetch(`/api/resume?name=${encodeURIComponent(file.name)}`, {
        method: "POST", headers: { "Content-Type": "application/pdf" }, body: file,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Upload failed.");
      await refresh();
      tell("Resume uploaded.");
    } catch (error) {
      tell(error.message);
    } finally {
      setUploading(false);
    }
  }
  async function removeResume() {
    try {
      await api("/resume/delete", {});
      await refresh();
      tell("Resume removed.");
    } catch (error) {
      tell(error.message);
    }
  }

  return (
    <form className="sa-profile" onSubmit={save}>
      <aside className="sa-progress" aria-label={`Profile ${percent}% complete`}>
        <svg viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="15.5" className="track" />
          <circle cx="18" cy="18" r="15.5" className="fill" style={{ strokeDasharray: `${percent * 0.974} 100` }} />
        </svg>
        <div>
          <b>{percent}% complete</b>
          <span>{percent < 100 ? "A complete profile gives better matches." : "Your profile is ready."}</span>
        </div>
      </aside>

      <fieldset className="sa-card">
        <legend>What you are looking for</legend>
        <div className="sa-fields">
          <label>Role
            <select value={form.track} onChange={set("track")}>
              <option value="">Choose a role</option>
              {TRACKS.map((t) => <option key={t}>{t}</option>)}
            </select>
          </label>
          <label>City
            <input value={form.location} onChange={set("location")} maxLength={80} placeholder="Pune" />
          </label>
        </div>
        <label className="sa-switch"><input type="checkbox" checked={form.remote} onChange={set("remote")} /><span /> Open to remote jobs</label>
      </fieldset>

      <fieldset className="sa-card">
        <legend>Education</legend>
        <div className="sa-fields">
          <label>Degree<input value={form.degree} onChange={set("degree")} maxLength={60} placeholder="B.E. Computer Engineering" /></label>
          <label>College<input value={form.college} onChange={set("college")} maxLength={80} placeholder="College name" /></label>
          <label>Graduation year<input value={form.graduationYear} onChange={set("graduationYear")} maxLength={10} inputMode="numeric" placeholder="2026" /></label>
        </div>
      </fieldset>

      <fieldset className="sa-card">
        <legend>Skills</legend>
        <SkillInput skills={form.skills} onChange={set("skills")} />
        <p className="sa-note">Jobs show how many of their skills you have. Press Enter after each skill.</p>
      </fieldset>

      <fieldset className="sa-card">
        <legend>Projects</legend>
        {form.projects.map((project, i) => (
          <div className="sa-project" key={i}>
            <input value={project.name} maxLength={80} placeholder="Project name" aria-label={`Project ${i + 1} name`}
              onChange={(e) => setForm({ ...form, projects: form.projects.map((p, j) => (j === i ? { ...p, name: e.target.value } : p)) })} />
            <input value={project.link || ""} maxLength={300} placeholder="https://github.com/…" aria-label={`Project ${i + 1} link`}
              onChange={(e) => setForm({ ...form, projects: form.projects.map((p, j) => (j === i ? { ...p, link: e.target.value } : p)) })} />
            <button type="button" className="sa-icon-btn" aria-label={`Remove project ${i + 1}`}
              onClick={() => setForm({ ...form, projects: form.projects.filter((_, j) => j !== i) })}><Trash2 size={15} strokeWidth={1.75} /></button>
          </div>
        ))}
        {form.projects.length < 6 && (
          <button type="button" className="sa-link" onClick={() => setForm({ ...form, projects: [...form.projects, { name: "", link: "" }] })}>
            <Plus size={14} /> Add a project
          </button>
        )}
      </fieldset>

      <fieldset className="sa-card">
        <legend>Resume</legend>
        {live.resume ? (
          <div className="sa-resume">
            <FileText size={22} strokeWidth={1.5} />
            <div>
              <b>{live.resume.fileName}</b>
              <span>{Math.max(1, Math.round(live.resume.size / 1024))} KB · uploaded {ago(live.resume.uploadedAt)}</span>
            </div>
            <a className="sa-icon-btn" href="/api/resume" aria-label="Download resume"><Download size={16} strokeWidth={1.75} /></a>
            <button type="button" className="sa-icon-btn" aria-label="Remove resume" onClick={removeResume}><Trash2 size={16} strokeWidth={1.75} /></button>
          </div>
        ) : null}
        <button
          type="button"
          className={`sa-drop ${drag ? "is-drag" : ""}`}
          onClick={() => fileRef.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); upload(e.dataTransfer.files[0]); }}
          disabled={uploading}
        >
          {uploading ? <Loader2 size={20} className="sa-spin" /> : <Upload size={20} strokeWidth={1.5} />}
          <span>{live.resume ? "Replace your resume" : "Upload your resume"}</span>
          <small>PDF, up to 2 MB. Only you can download it.</small>
        </button>
        <input ref={fileRef} type="file" accept="application/pdf" hidden onChange={(e) => upload(e.target.files[0])} />
      </fieldset>

      <fieldset className="sa-card">
        <legend>Daily job alerts</legend>
        <label className="sa-switch">
          <input type="checkbox" checked={form.alerts} onChange={set("alerts")} disabled={!live.alertsAvailable} />
          <span /> Email me new matching jobs each morning
        </label>
        <p className="sa-note">
          {live.alertsAvailable
            ? `Sent to ${live.user?.email || "your Google address"}, only on days with new jobs for your role and city.`
            : "Email alerts are being set up and will be available soon."}
        </p>
      </fieldset>

      <div className="sa-save-bar">
        <button className="sa-btn sa-btn-primary" disabled={saving}>{saving && <Loader2 size={15} className="sa-spin" />} Save profile</button>
      </div>
    </form>
  );
}

const KIND_ICON = { jobs: Briefcase, tracked: Bookmark, notices: Megaphone, account: CreditCard };

function NotificationBell({ live, api, refresh, go }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState(null);
  const box = useRef(null);
  const unread = data ? data.unread : live.notificationsUnread || 0;

  async function load() {
    try {
      setData(await api("/notifications"));
    } catch {
      setData({ items: [], unread: 0 });
    }
  }
  useEffect(() => {
    if (!open) return undefined;
    load();
    const close = (e) => {
      if (e.key === "Escape" || (e.type === "mousedown" && !box.current?.contains(e.target))) setOpen(false);
    };
    document.addEventListener("keydown", close);
    document.addEventListener("mousedown", close);
    return () => {
      document.removeEventListener("keydown", close);
      document.removeEventListener("mousedown", close);
    };
  }, [open]);
  useEffect(() => {
    if (!open) setData(null);
  }, [live.notificationsUnread]);

  async function openItem(item) {
    if (!item.read) await api("/notifications/read", { id: item.id }).catch(() => null);
    setOpen(false);
    refresh();
    if (item.link?.startsWith("#")) go(item.link.slice(1));
    else if (item.link) window.open(item.link, "_blank", "noopener,noreferrer");
  }
  async function readAll() {
    await api("/notifications/read", { all: true }).catch(() => null);
    await load();
    refresh();
  }
  return (
    <div className="sa-bell" ref={box}>
      <button className="sa-bell-btn" aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Bell {...ICON} />
        {unread > 0 && <span className="sa-bell-dot">{unread > 9 ? "9+" : unread}</span>}
      </button>
      {open && (
        <div className="sa-notes-panel" role="dialog" aria-label="Notifications">
          <div className="sa-notes-head">
            <b>Notifications</b>
            {data?.unread > 0 && <button className="sa-link" onClick={readAll}><Check size={14} /> Mark all read</button>}
          </div>
          {!data ? (
            <p className="sa-notes-empty"><Loader2 size={16} className="sa-spin" /> Loading…</p>
          ) : !data.items.length ? (
            <p className="sa-notes-empty">
              Nothing yet. You will hear from us only about new matching jobs, saved jobs that close, placement notices and payment problems.
            </p>
          ) : (
            <ul>
              {data.items.map((item) => {
                const Icon = KIND_ICON[item.kind] || Bell;
                return (
                  <li key={item.id}>
                    <button className={item.read ? "" : "is-unread"} onClick={() => openItem(item)}>
                      <span className={`sa-note-icon k-${item.kind}`}><Icon size={16} strokeWidth={1.75} /></span>
                      <span className="sa-note-text">
                        <b>{item.title}</b>
                        {item.body && <span>{item.body}</span>}
                        <small>{ago(item.createdAt)}{item.link && !item.link.startsWith("#") ? ` · opens ${hostOf(item.link)}` : ""}</small>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <button className="sa-notes-foot" onClick={() => { setOpen(false); go("profile"); setTimeout(() =>
            document.getElementById("notify-title")?.scrollIntoView({ behavior: "smooth", block: "start" }), 600); }}>
            Notification settings
          </button>
        </div>
      )}
    </div>
  );
}

function NotificationSettings({ api, tell }) {
  const [data, setData] = useState(null);
  const [device, setDevice] = useState(null);
  const [busy, setBusy] = useState(false);
  const support = pushSupport();
  useEffect(() => {
    api("/notifications").then(setData, () => setData(null));
    deviceSubscription().then((sub) => setDevice(Boolean(sub)), () => setDevice(false));
  }, []);

  async function toggle(kind, value) {
    try {
      const result = await api("/notifications/settings", { [kind]: value });
      setData({ ...data, settings: result.settings });
    } catch (error) {
      tell(error.message);
    }
  }
  async function togglePush() {
    setBusy(true);
    try {
      if (device) {
        await disablePush(api);
        setDevice(false);
        tell("Browser notifications are off on this device.");
      } else {
        await enablePush(data.push.publicKey, api);
        setDevice(true);
        tell("Browser notifications are on for this device.");
      }
    } catch (error) {
      tell(error.message);
    } finally {
      setBusy(false);
    }
  }
  if (!data) return null;
  const rows = [
    ["jobs", "New jobs that match my profile", "One note a day at most, after 8 am."],
    ["tracked", "A job I saved is no longer listed", "So you don't spend time on a job that has closed."],
    ["notices", "Notices from the 1St-Role team", "Drives, sessions and deadlines. At most three a day."],
  ];
  return (
    <section className="sa-card sa-privacy" aria-labelledby="notify-title">
      <h2 id="notify-title"><BellRing {...ICON} /> Notifications</h2>
      <p className="sa-note">We only tell you about things you need to act on.</p>
      <div className="sa-notify-list">
        {rows.map(([kind, label, hint]) => (
          <label className="sa-switch sa-notify-row" key={kind}>
            <input type="checkbox" checked={data.settings[kind]} onChange={(e) => toggle(kind, e.target.checked)} />
            <span />
            <div><b>{label}</b><small>{hint}</small></div>
          </label>
        ))}
        <label className="sa-switch sa-notify-row">
          <input type="checkbox" checked disabled />
          <span />
          <div><b>Payment problems</b><small>Always on, so you don't lose access by surprise.</small></div>
        </label>
      </div>
      <div className="sa-device">
        <div>
          <b>Browser notifications on this device</b>
          <small>
            {!data.push.available
              ? "Coming soon. Until then, notes appear under the bell at the top."
              : support === "ios-install"
                ? "On iPhone, first add 1St-Role to your Home Screen (Share → Add to Home Screen), open it from there, then turn this on."
                : support === "unsupported"
                  ? "This browser cannot show notifications. Notes still appear under the bell."
                  : device
                    ? "On. Never between 9 pm and 8 am, at most three a day."
                    : "Off. Turn on to get notes even when 1St-Role is closed."}
          </small>
        </div>
        {data.push.available && support === "supported" && device !== null && (
          <button type="button" className={`sa-btn ${device ? "" : "sa-btn-primary"}`} disabled={busy} onClick={togglePush}>
            {busy && <Loader2 size={15} className="sa-spin" />} {device ? "Turn off" : "Turn on"}
          </button>
        )}
      </div>
      <p className="sa-note">
        Notifications carry only a title and one line, never your name or email, and are deleted after 30 days.
        1St-Role will never ask for a password, OTP or payment details in a notification.
      </p>
    </section>
  );
}

function PrivacyCard({ live, api, tell, signOut }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const accepted = live.consent?.acceptedAt;

  async function remove() {
    setBusy(true);
    try {
      await api("/account/delete", { confirm: typed.trim() });
      await deviceSubscription().then((sub) => sub?.unsubscribe()).catch(() => null);
      await signOut();
    } catch (error) {
      tell(error.message);
      setBusy(false);
    }
  }
  return (
    <section className="sa-card sa-privacy" aria-labelledby="privacy-title">
      <h2 id="privacy-title"><LockKeyhole {...ICON} /> Your data and privacy</h2>
      <p className="sa-note">
        {accepted ? `You accepted the Terms and Privacy Policy on ${new Date(accepted).toLocaleDateString("en-IN", { dateStyle: "medium" })}. ` : ""}
        The 1St-Role team sees your name, email and profile so they can help you. Nothing is sold or used for ads.{" "}
        <a className="sa-link" href="/privacy" target="_blank" rel="noreferrer">Privacy Policy</a> ·{" "}
        <a className="sa-link" href="/terms" target="_blank" rel="noreferrer">Terms</a>
      </p>
      <div className="sa-privacy-actions">
        <a className="sa-btn" href="/api/account/export" download="1st-role-my-data.json">
          <Download size={15} strokeWidth={1.75} /> Download my data
        </a>
        {!open && (
          <button type="button" className="sa-btn sa-btn-danger-quiet" onClick={() => setOpen(true)}>
            <Trash2 size={15} strokeWidth={1.75} /> Delete my account
          </button>
        )}
      </div>
      {open && (
        <div className="sa-danger" role="group" aria-labelledby="delete-title">
          <b id="delete-title">Delete your account permanently?</b>
          <p>
            This removes your profile, resume, tracker, notes, saved jobs and sign-in record right away, and stops any subscription.
            Backups are cleared within 30 days. This cannot be undone. You can sign in again later as a new student.
          </p>
          <label>
            <span>Type <b>DELETE</b> to confirm</span>
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="characters" />
          </label>
          <div className="sa-privacy-actions">
            <button type="button" className="sa-btn sa-btn-danger" disabled={typed.trim() !== "DELETE" || busy} onClick={remove}>
              {busy && <Loader2 size={15} className="sa-spin" />} Delete everything
            </button>
            <button type="button" className="sa-btn sa-btn-quiet" disabled={busy} onClick={() => { setOpen(false); setTyped(""); }}>
              Keep my account
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

export default function StudentApp({ live, api, refresh, signOut, People }) {
  const [page, go] = useHashPage();
  const [selectedId, setSelectedId] = useState(null);
  const [toast, setToast] = useState("");
  const [menu, setMenu] = useState(false);
  const toastTimer = useRef();
  const tell = (message) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 4500);
  };
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  // A shared computer should stop getting this student's notifications once they sign out.
  async function leave() {
    await disablePush(api).catch(() => null);
    await signOut();
  }
  const prefs = live.preferences || {};
  const applications = live.applications || [];
  const stageOf = Object.fromEntries(applications.map((a) => [a.jobId, a.stage]));
  const selected = live.jobs.find((job) => job.id === selectedId);

  async function setStage(job, stage, notes) {
    try {
      await api("/applications", { jobId: job.id, stage, ...(notes !== undefined ? { notes } : {}) });
      await refresh();
      if (notes === undefined) tell(stage ? `Moved to ${stageLabel[stage]}.` : "Removed from your tracker.");
    } catch (error) {
      tell(error.message);
    }
  }
  const first = (live.user?.name || "").split(/\s+/)[0];
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const counts = Object.fromEntries(STAGES.map(([id]) => [id, applications.filter((a) => a.stage === id).length]));

  return (
    <div className="sa">
      <a className="sa-skip" href="#sa-main">Skip to content</a>
      <header className="sa-top">
        <div className="sa-top-inner">
          <button className="sa-brand" onClick={() => go("jobs")}><span>1</span>1st-role</button>
          <nav className="sa-tabs" aria-label="Main">
            {PAGES.map(([id, label, Icon]) => (
              <button key={id} className={page === id ? "is-on" : ""} aria-current={page === id ? "page" : undefined} onClick={() => go(id)}>
                <Icon {...ICON} /> {label}
                {id === "tracker" && applications.length > 0 && <small>{applications.length}</small>}
              </button>
            ))}
          </nav>
          <div className="sa-account">
            {live.subscription?.founding ? <span className="sa-flag">Founding member</span>
              : live.subscription?.trial && <span className="sa-flag">Free trial</span>}
            <NotificationBell live={live} api={api} refresh={refresh} go={go} />
            <button className="sa-avatar" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
              {(live.user?.name || "S").slice(0, 1).toUpperCase()}
            </button>
            {menu && (
              <div className="sa-menu" role="menu" onMouseLeave={() => setMenu(false)}>
                <span>{live.user?.email}</span>
                <button role="menuitem" onClick={leave}><LogOut size={15} strokeWidth={1.75} /> Sign out</button>
              </div>
            )}
          </div>
        </div>
      </header>

      <main id="sa-main" className="sa-main">
        <div className="sa-hello">
          <div>
            <h1>
              {page === "jobs" ? `${greeting}${first ? `, ${first}` : ""}.` : page === "tracker" ? "Your applications" : "Your profile"}
            </h1>
            <p>
              {page === "jobs"
                ? `${live.jobs.length} fresher ${live.jobs.length === 1 ? "job is" : "jobs are"} open, each checked on the company’s own page or by the 1St-Role team.`
                : page === "tracker"
                  ? `${counts.applied + counts.interview} in progress · ${counts.interview} interviews · ${counts.offer} offers`
                  : "Used to rank jobs for you and to send your daily alerts."}
            </p>
          </div>
          {page === "jobs" && live.trust?.checkedThisWeek > 0 && (
            <div className="sa-trust" role="note">
              <ShieldCheck size={18} strokeWidth={1.75} />
              <span><b>{live.trust.blockedThisWeek}</b> of {live.trust.checkedThisWeek} jobs checked this week were filtered out for asking for experience.</span>
            </div>
          )}
        </div>

        {page === "jobs" && (
          <JobsPage live={live} prefs={prefs} stageOf={stageOf} open={(job) => setSelectedId(job.id)}
            save={(job) => setStage(job, "saved")} goProfile={() => go("profile")} />
        )}
        {page === "tracker" && <TrackerPage live={live} setStage={setStage} open={(job) => setSelectedId(job.id)} goJobs={() => go("jobs")} />}
        {page === "profile" && (
          <>
            <ProfilePage live={live} api={api} refresh={refresh} tell={tell} />
            <NotificationSettings api={api} tell={tell} />
            <PrivacyCard live={live} api={api} tell={tell} signOut={signOut} />
          </>
        )}
      </main>
      <footer className="sa-footer">
        <span>1St-Role · Verified fresher jobs</span>
        <nav aria-label="Policies">
          <a href="/terms">Terms</a>
          <a href="/privacy">Privacy</a>
          <a href="/refunds">Refunds</a>
          <a href="/contact">Contact</a>
        </nav>
      </footer>

      {selected && (
        <JobPanel key={selected.id} job={selected} application={applications.find((a) => a.jobId === selected.id)}
          prefs={prefs} onClose={() => setSelectedId(null)} setStage={setStage}
          live={live} api={api} refresh={refresh} tell={tell} People={People} />
      )}
      {toast && <div className="sa-toast" role="status">{toast}</div>}
    </div>
  );
}
