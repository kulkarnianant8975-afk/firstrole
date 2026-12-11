import React, { useEffect, useState } from "react";
import { ArrowRight, ShieldCheck, ShieldX, ScanSearch, Quote } from "lucide-react";

// Illustrations of the check, not real postings.
const EXAMPLES = [
  { title: "Java Developer", where: "Product company · Pune", listed: "Fresher", found: "“Requires 4+ years of hands-on Java experience.”", ok: false },
  { title: "Python Developer Trainee", where: "IT services · Nagpur", listed: "Fresher", found: "“Freshers are welcome to apply. Training is provided.”", ok: true },
  { title: "Data Analyst", where: "Fintech startup · Remote", listed: "Entry level", found: "“Minimum 2 years of SQL reporting experience.”", ok: false },
  { title: "Associate Software Engineer", where: "Software company · Hyderabad", listed: "Fresher", found: "“2026 batch graduates can apply.”", ok: true },
];
const STEP_MS = 1900;

function CheckDemo() {
  const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const [index, setIndex] = useState(0);
  const [step, setStep] = useState(reduced ? 2 : 0);
  useEffect(() => {
    if (reduced) return undefined;
    const timer = setTimeout(() => {
      if (step < 2) setStep(step + 1);
      else {
        setIndex((index + 1) % EXAMPLES.length);
        setStep(0);
      }
    }, step === 2 ? STEP_MS * 1.8 : STEP_MS);
    return () => clearTimeout(timer);
  }, [step, index, reduced]);
  const example = EXAMPLES[index];
  return (
    <div className="lp-demo" aria-live="polite">
      <div className="lp-demo-label">How every job is checked · example</div>
      <article className={`lp-demo-card step-${step} ${example.ok ? "is-ok" : "is-bad"}`} key={index}>
        <div className="lp-demo-head">
          <span className="lp-demo-logo">{example.title[0]}</span>
          <div>
            <b>{example.title}</b>
            <span>{example.where}</span>
          </div>
        </div>
        <div className="lp-demo-row">
          <span>Advertised as</span>
          <b>{example.listed}</b>
        </div>
        <div className="lp-demo-scan">
          <ScanSearch size={16} strokeWidth={1.75} />
          <span>{step === 0 ? "Waiting to open the real description" : "Reading the company's own job page"}</span>
          <i />
        </div>
        <div className="lp-demo-found">
          <Quote size={15} strokeWidth={1.75} />
          <span>{example.found}</span>
        </div>
        <div className="lp-demo-verdict">
          {example.ok ? <ShieldCheck size={18} strokeWidth={1.75} /> : <ShieldX size={18} strokeWidth={1.75} />}
          {example.ok ? "Verified · shown to students" : "Blocked · never shown"}
        </div>
      </article>
      <div className="lp-demo-dots" role="tablist" aria-label="Examples">
        {EXAMPLES.map((item, i) => (
          <button
            key={item.title}
            role="tab"
            aria-selected={i === index}
            aria-label={`Example ${i + 1}: ${item.title}`}
            className={i === index ? "active" : ""}
            onClick={() => {
              setIndex(i);
              setStep(reduced ? 2 : 0);
            }}
          />
        ))}
      </div>
    </div>
  );
}

export default function LoginPage({ signInUrl }) {
  const [stats, setStats] = useState(null);
  useEffect(() => {
    fetch("/api/public-stats")
      .then((response) => (response.ok ? response.json() : null))
      .then(setStats, () => setStats(null));
  }, []);
  return (
    <div className="lp">
      <main className="lp-main">
        <section className="lp-intro">
          <div className="lp-brand">
            <span className="lp-mark">1</span>
            1st-role
          </div>
          <h1>Fresher jobs that are really for freshers.</h1>
          <p className="lp-lead">
            Job sites call a role “fresher” and then ask for four years of experience. 1St-Role reads
            each job on the company’s own page first, and shows you only the ones you can actually apply to.
          </p>
          <a className="lp-google" href={signInUrl}>
            <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
              <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.6 13.2l7.9 6.1C12.4 13.7 17.7 9.5 24 9.5z" />
              <path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.8c4.3-4 6.9-9.9 6.9-17.2z" />
              <path fill="#FBBC05" d="M10.5 28.7c-.5-1.4-.8-2.9-.8-4.7s.3-3.3.8-4.7l-7.9-6.1C.9 16.6 0 20.2 0 24s.9 7.4 2.6 10.8l7.9-6.1z" />
              <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.8c-2.1 1.4-4.8 2.3-8.5 2.3-6.3 0-11.6-4.2-13.5-9.9l-7.9 6.1C6.6 42.6 14.6 48 24 48z" />
            </svg>
            Continue with Google
            <ArrowRight size={16} strokeWidth={1.75} />
          </a>
          <dl className="lp-stats">
            <div>
              <dt>Live fresher jobs</dt>
              <dd>{stats ? stats.liveJobs : "—"}</dd>
            </div>
            <div>
              <dt>Checked this week</dt>
              <dd>{stats ? stats.checkedThisWeek : "—"}</dd>
            </div>
            <div>
              <dt>Experienced jobs filtered out</dt>
              <dd>{stats ? stats.blockedThisWeek : "—"}</dd>
            </div>
          </dl>
          <p className="lp-small">
            Java, Python, .NET, web development, software testing and data roles in India. We never post or apply on your behalf.
            You will be asked to accept our <a href="/terms">Terms</a> and <a href="/privacy">Privacy Policy</a> after
            signing in. <a href="/refunds">Refunds</a> · <a href="/contact">Contact</a>
          </p>
        </section>
        <aside className="lp-side">
          <CheckDemo />
        </aside>
      </main>
    </div>
  );
}
