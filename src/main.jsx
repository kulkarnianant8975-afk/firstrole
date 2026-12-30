import React, { useState, useEffect, useRef, useMemo } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowUpRight,
  ArrowRight,
  Search,
  Plus,
  LayoutGrid,
  Bookmark,
  Users,
  Building2,
  Radio,
  Plug,
  ShieldCheck,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  MapPin,
  Briefcase,
  Clock,
  SlidersHorizontal,
  Play,
  Sparkles,
  ExternalLink,
  X,
  Menu,
  HelpCircle,
  Download,
  Loader2,
  Code2,
  Braces,
  ChartNoAxesCombined,
  FlaskConical,
  Link2,
  Mail,
  Copy,
  CheckCircle2,
  AlertCircle,
  FileSearch,
  RotateCw,
  Lock,
  Inbox,
  ChevronLeft,
  GraduationCap,
  Megaphone,
  Laptop,
} from "lucide-react";
import { tracks, blank, matchesJobSearch } from "./data";
import { trackFits, applyLink, viaLinkedIn, applySiteName } from "./student/shared";
import StudentApp from "./student/StudentApp";
import LoginPage from "./student/LoginPage";
import ConsentPage from "./student/ConsentPage";
import AgentReport from "./AgentReport";
import "@fontsource-variable/dm-sans";
import "@fontsource-variable/manrope";
import "./styles.css";
// Official jobs staff can publish now: fully checked, held only because the page
// never says full-time (staff confirm that), or held only because the company is
// new to 1St-Role (staff confirm it is a real employer).
const readyToPublish = (j) => Boolean(j.eligibleForApproval || j.fullTimeOnly || j.newCompany);
const icons = {
  "Java Developer": Code2,
  "Python Developer": Braces,
  "Data Science": FlaskConical,
  "Data Analyst": ChartNoAxesCombined,
  "Software Engineer": Laptop,
};
const nav = [
  ["discover", "Discover jobs", LayoutGrid],
  ["saved", "Saved jobs", Bookmark],
  ["referrals", "Referral network", Users],
  ["companies", "Company contacts", Building2],
  ["runs", "Agent activity", Radio],
];
const defaultPreferences = {
  track: null,
  location: "",
  remote: false,
  degree: "",
  graduationYear: "",
  skills: [],
  appliedIds: [],
};
const signInUrl = "/auth/google";
const date = (t) =>
  new Date(t).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
const ago = (t) => {
  const m = Math.floor((Date.now() - t) / 60000);
  return m < 1
    ? "Just checked"
    : m < 60
      ? `${m}m ago`
      : `${Math.floor(m / 60)}h ago`;
};
function safeLink(value) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}
async function api(path, body) {
  const r = await fetch(`/api${path}`, {
    ...(body !== undefined
      ? {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        }
      : {}),
  });
  const data = await r.json();
  if (!r.ok) {
    const error = new Error(data.error || "The request could not finish.");
    error.status = r.status;
    throw error;
  }
  return data;
}
function matchesPreferences(job, preferences) {
  if (!trackFits(job.track, preferences.track)) return false;
  const location = job.location?.toLowerCase() ?? "";
  if (/\bremote\b/i.test(location + " " + (job.mode ?? ""))) {
    return preferences.remote && job.indiaEligible === true;
  }
  return (
    !preferences.location ||
    location.includes(preferences.location.toLowerCase())
  );
}
const staffChecked = (job) => job.reviewTier === "staff-checked";
const experienceLabel = (job) =>
  job.experienceBand === "0-3" ? "Fresher / 0–3 Yrs"
    : job.experienceBand === "0-2" ? "Fresher / 0–2 Yrs"
    : staffChecked(job) || /\b0\s*(?:[-–—]|to)\s*1\b/.test(job.quote || "") ? "Fresher / 0–1 Yrs" : "0 Yrs";
// A lead found on LinkedIn: only these can use the LinkedIn route.
const linkedInLead = (job) => {
  const link = safeLink(job?.discoveryUrl);
  return Boolean(link) && /^(?:www\.)?linkedin\.com$/i.test(new URL(link).hostname) && /^\/jobs\/view\/\d+\/?$/.test(new URL(link).pathname);
};
// A quick check before sending; the server applies the full rule (companyLink).
const companyPageLink = (value) => {
  const link = safeLink(String(value || "").trim());
  return Boolean(link) && !/(?:^|\.)(?:linkedin\.com|lnkd\.in|naukri\.com|indeed\.[a-z.]+|internshala\.com|foundit\.in|glassdoor\.[a-z.]+|shine\.com|monster\.[a-z.]+|apna\.co|wellfound\.com|instahyre\.com|cutshort\.io)$/i
    .test(new URL(link).hostname);
};
const leadCheckItems = [
  ["linkOpen", "I opened the job link and it is still accepting applications."],
  ["companyReal", "The company is real (website or company page checked)."],
  ["fresher", "It is full-time and freshers or 0–1 years can apply."],
  ["india", "The job location is in India (or remote from India)."],
];
const shortDate = (t) =>
  new Date(t).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
let checkoutScript;
function loadCheckout() {
  checkoutScript ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.onload = () => resolve(window.Razorpay);
    script.onerror = () => {
      checkoutScript = null;
      script.remove();
      reject(new Error("The payment window could not load. Check your connection and try again."));
    };
    document.head.appendChild(script);
  });
  return checkoutScript;
}
function TrustStrip({ trust }) {
  if (!trust?.checkedThisWeek) return null;
  return (
    <div className="trust-strip" role="note">
      <ShieldCheck size={17} />
      <span>
        This week 1St-Role checked <b>{trust.checkedThisWeek}</b> jobs and filtered out{" "}
        <b>{trust.blockedThisWeek}</b> that asked for experience
        {trust.companiesWatched ? (
          <>
            {" "}· watching <b>{trust.companiesWatched}</b> company careers pages
          </>
        ) : null}
        .
      </span>
    </div>
  );
}
const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};
function Paywall({ user, subscription, trust, onPaid, onSignOut }) {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const lapsed = Boolean(subscription?.paidUntil) && !subscription.active;
  async function subscribe() {
    setBusy(true);
    setMessage("");
    try {
      const [Razorpay, started] = await Promise.all([
        loadCheckout(),
        api("/billing/subscribe", {}),
      ]);
      await new Promise((resolve, reject) => {
        const checkout = new Razorpay({
          key: started.keyId,
          subscription_id: started.subscriptionId,
          name: "1St-Role",
          description: `Verified fresher jobs · ₹${started.priceInr}/month`,
          prefill: { name: user?.name || "", email: user?.email || "" },
          theme: { color: "#155e4d" },
          handler: (response) => api("/billing/verify", response).then(resolve, reject),
          modal: { ondismiss: () => reject(new Error("Payment was cancelled.")) },
        });
        // Razorpay keeps its window open so the student can retry another method.
        checkout.on("payment.failed", (response) =>
          setMessage(response.error?.description || "The payment failed. Try another method."));
        checkout.open();
      });
      await onPaid();
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="access-screen">
      <section className="access-card">
        <span className="brand-mark">
          <ArrowUpRight size={23} />
        </span>
        <h1>1St-Role</h1>
        <p>
          {lapsed
            ? `Your subscription ended on ${shortDate(subscription.paidUntil)}. Subscribe again to see verified jobs.`
            : "Full-time fresher IT jobs in Java, Python, .NET, web development, testing and data, checked on the employer's own website or by the 1St-Role team."}
        </p>
        <ul className="paywall-points">
          <li><Check size={15} /> Only roles that explicitly accept freshers or 0–1 years</li>
          <li><Check size={15} /> "Fresher" jobs that really ask for years of experience are blocked</li>
          <li><Check size={15} /> Each job shows the exact sentence we checked</li>
          <li><Check size={15} /> Save jobs and match them to your skills</li>
        </ul>
        <TrustStrip trust={trust} />
        {subscription?.configured ? (
          <>
            <button className="button primary" disabled={busy} onClick={subscribe}>
              {busy && <Loader2 size={15} className="spin" />}
              Subscribe · ₹{subscription.priceInr}/month
            </button>
            <small className="paywall-note">
              Renews monthly by UPI Autopay or card. Cancel any time; you keep
              access until the end of the month you paid for.
            </small>
          </>
        ) : (
          <p role="status">Subscriptions open soon. Please check back shortly.</p>
        )}
        {message && <p role="alert" className="paywall-error">{message}</p>}
        <button type="button" className="text-button paywall-signout" onClick={onSignOut}>
          Sign out{user?.email ? ` (${user.email})` : ""}
        </button>
      </section>
    </main>
  );
}
function App() {
  const [page, setPage] = useState("discover"),
    [live, setLive] = useState(blank),
    [loadError, setLoadError] = useState(""),
    [stateStatus, setStateStatus] = useState("loading"),
    [matchPreferences, setMatchPreferences] = useState(true),
    [preferenceDraft, setPreferenceDraft] = useState(defaultPreferences),
    [savingPreferences, setSavingPreferences] = useState(false),
    [search, setSearch] = useState(""),
    [track, setTrack] = useState("All roles"),
    [location, setLocation] = useState("All locations"),
    [sort, setSort] = useState("Newest checks"),
    [selected, setSelected] = useState(null),
    [modal, setModal] = useState(null),
    [toast, setToast] = useState(""),
    [busy, setBusy] = useState(false),
    [mobile, setMobile] = useState(false),
    [reviewed, setReviewed] = useState(false),
    [fullTimeOk, setFullTimeOk] = useState(false),
    [filterOpen, setFilterOpen] = useState(false),
    [reviewFilter, setReviewFilter] = useState("eligible"),
    [leadGroup, setLeadGroup] = useState("all"),
    [reviewQuery, setReviewQuery] = useState(""),
    [contactFilter, setContactFilter] = useState("all"),
    [contactQuery, setContactQuery] = useState(""),
    [leadTrack, setLeadTrack] = useState(""),
    [leadChecks, setLeadChecks] = useState({}),
    [leadLink, setLeadLink] = useState(""),
    [leadRoute, setLeadRoute] = useState("company"),
    [leadCareers, setLeadCareers] = useState(""),
    [leadLinkedinSeen, setLeadLinkedinSeen] = useState(false),
    [students, setStudents] = useState(null),
    [studentQuery, setStudentQuery] = useState(""),
    [notice, setNotice] = useState({ title: "", body: "", link: "", track: "" }),
    [sendingNotice, setSendingNotice] = useState(false);
  const runLock = useRef(false),
    mounted = useRef(true),
    toastTimer = useRef();
  const tell = (message) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 6500);
  };
  useEffect(() => {
    if (page !== "students" || live.user?.role !== "staff") return;
    api("/students").then(setStudents, (e) => tell(e.message));
  }, [page, live.user?.role]);
  useEffect(() => {
    setLeadTrack(selected?.track || "");
    setLeadChecks({});
    setLeadLink(selected?.companyApplyUrl || "");
    // The agent may already know the company's careers page sends applicants to LinkedIn.
    const careers = selected?.companyCareersUrl || selected?.research?.companyCareersUrl || "";
    setLeadRoute(selected?.applyRoute === "linkedin" || (careers && !selected?.companyApplyUrl) ? "linkedin" : "company");
    setLeadCareers(careers);
    setLeadLinkedinSeen(false);
  }, [selected?.id]);
  async function refresh() {
    try {
      const state = await api("/state");
      if (mounted.current) {
        setLive(state);
        setLoadError("");
        setStateStatus("ready");
      }
      return state;
    } catch (e) {
      if (mounted.current) {
        setLoadError(e.message);
        if (e.status === 401) {
          setLive(blank);
          setSelected(null);
          setModal(null);
          setStateStatus("signed-out");
        } else {
          setStateStatus((current) =>
            current === "ready" ? current : "error",
          );
        }
      }
    }
  }
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 60000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    return () => {
      mounted.current = false;
      clearTimeout(toastTimer.current);
    };
  }, []);
  const isStaff = live.user?.role === "staff";
  const isStudent = live.user?.role === "student";
  const preferences = live.profile ?? live.preferences ?? defaultPreferences;
  const navItems = isStaff
    ? nav
    : [
        ...nav
          .filter(([id]) => ["discover", "saved", "companies"].includes(id))
          .map(([id, label, Icon]) => [
            id,
            id === "companies" ? "Companies to follow" : label,
            Icon,
          ]),
        ["profile", "My profile", Users],
      ];
  useEffect(() => {
    if (isStaff) return;
    if (!["discover", "saved", "companies", "profile"].includes(page)) setPage("discover");
    if (["setup", "happenstance"].includes(modal)) setModal(null);
    if (selected && !live.jobs.some((job) => job.id === selected.id))
      setSelected(null);
  }, [isStaff, page, modal, selected, live.jobs]);
  const data = live;
  const activeRun = live.runs.find((r) => r.status === "running" && !r.id.startsWith("daily:"));
  useEffect(() => {
    if (!isStaff || !activeRun) return;
    let stopped = false;
    const id = setInterval(async () => {
      if (runLock.current || stopped) return;
      runLock.current = true;
      try {
        await api(`/runs/${activeRun.id}/advance`, {});
        await refresh();
      } catch (e) {
        tell(e.message);
      } finally {
        runLock.current = false;
      }
    }, 2000);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [isStaff, activeRun?.id]);
  useEffect(() => {
    if (!selected && !modal) return;
    const prior = document.activeElement;
    const close = (e) => {
      if (e.key === "Escape") {
        setSelected(null);
        setModal(null);
      }
      if (e.key === "Tab") {
        const box = document.querySelector('[role="dialog"]');
        const items = box?.querySelectorAll(
          'button:not([disabled]),a[href],input,select,textarea,[tabindex="0"]',
        );
        if (!items?.length) return;
        const first = items[0],
          last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", close);
    document.querySelector('[role="dialog"] button')?.focus();
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", close);
      document.body.style.overflow = "";
      prior?.focus();
    };
  }, [!!selected, !!modal]);
  function navigate(next) {
    setPage(next);
    window.scrollTo(0, 0);
    setMobile(false);
    setSearch("");
    setTrack("All roles");
  }
  async function startSearch() {
    if (!isStaff || busy || activeRun) return;
    setBusy(true);
    try {
      await api("/runs", {});
      await refresh();
      tell("Search started. Source checks will appear in Agent activity.");
    } catch (e) {
      tell(e.message);
      if (!live.canSearch) setModal("setup");
    } finally {
      setBusy(false);
    }
  }
  async function savePreferences(event) {
    event.preventDefault();
    if (!isStudent || savingPreferences) return;
    setSavingPreferences(true);
    try {
      await api("/profile", {
        ...preferenceDraft,
        location: preferenceDraft.location.trim(),
      });
      await refresh();
      setMatchPreferences(true);
      setTrack("All roles");
      setLocation("All locations");
      setSearch("");
      setModal(null);
      tell("Job preferences saved.");
    } catch (e) {
      tell(e.message);
    } finally {
      setSavingPreferences(false);
    }
  }
  async function toggleApplied(job) {
    if (!isStudent) return;
    const current = Array.isArray(preferences.appliedIds) ? preferences.appliedIds : [];
    const nextApplied = current.includes(job.id)
      ? current.filter((id) => id !== job.id)
      : [...current, job.id];
    try {
      await api("/profile", {
        ...defaultPreferences,
        ...preferences,
        appliedIds: nextApplied,
      });
      await refresh();
      tell(current.includes(job.id) ? "Removed applied mark." : "Marked as applied.");
    } catch (e) {
      tell(e.message);
    }
  }
  async function save(job) {
    const saved = data.saved.includes(job.id);
    try {
      await api("/saved", {
        jobId: job.id,
        saved: !saved,
      });
      await refresh();
      tell(saved ? "Removed from saved jobs." : "Job saved.");
    } catch (e) {
      tell(e.message);
    }
  }
  async function recheck(job, approve = false) {
    if (!isStaff) return;
    setBusy(true);
    try {
      const updated = await api(
        `/jobs/${encodeURIComponent(job.id)}/${approve ? "approve" : "recheck"}`,
        {
          reviewed,
          ...(approve && job.fullTimeOnly && fullTimeOk ? { fullTimeConfirmed: true } : {}),
        },
      );
      setSelected(updated);
      setReviewed(false);
      setFullTimeOk(false);
      await refresh();
      tell(updated.reason);
    } catch (e) {
      await refresh();
      setSelected(null);
      tell(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function leadAction(job, action) {
    if (!isStaff) return;
    setBusy(true);
    try {
      const updated = await api(
        `/jobs/${encodeURIComponent(job.id)}/${action}`,
        action === "approve-lead"
          ? { track: leadTrack, checks: leadChecks, route: leadRoute, companyApplyUrl: leadLink.trim(),
              companyCareersUrl: leadCareers.trim(), linkedinConfirmed: leadLinkedinSeen }
          : { note: "" },
      );
      setSelected(updated);
      await refresh();
      tell(updated.reason);
    } catch (e) {
      tell(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function referrals(job, contact) {
    if (!isStaff) return;
    setBusy(true);
    try {
      await api("/referrals", contact ? { contactId: contact.id } : { jobId: job.id });
      await refresh();
      setSelected(null);
      navigate("referrals");
      tell("Referral research started. No messages or requests will be sent.");
    } catch (e) {
      tell(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function studentPeople(job) {
    setBusy(true);
    try {
      await api("/referrals", { jobId: job.id });
      await refresh();
      tell(`Looking up people at ${job.company}. This can take a minute; press Refresh to see them.`);
    } catch (e) {
      tell(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function refreshReferral(id) {
    setBusy(true);
    try {
      await api(`/referrals/${id}`);
      await refresh();
      tell("Provider status updated.");
    } catch (e) {
      tell(e.message);
    } finally {
      setBusy(false);
    }
  }
  function csv() {
    const rows = [
      [
        "Company",
        "Role",
        "Track",
        "Location",
        "Official URL",
        "Verified at",
        "Data type",
      ],
      ...filtered.map((j) => [
        j.company,
        j.title,
        j.track,
        j.location,
        j.officialUrl || "",
        date(j.checkedAt),
        "Verified",
      ]),
    ];
    const content = rows
      .map((row) =>
        row
          .map(
            (v) =>
              '"' +
              String(v)
                .replace(/^[=+@-]/, "'")
                .replaceAll('"', '""') +
              '"',
          )
          .join(","),
      )
      .join("\n");
    const a = document.createElement("a");
    const u = URL.createObjectURL(
      new Blob([content], {
        type: "text/csv;charset=utf-8",
      }),
    );
    a.href = u;
    a.download = "1st-role-verified-jobs.csv";
    a.click();
    URL.revokeObjectURL(u);
    tell("Shortlist exported.");
  }
  const base =
    page === "saved"
      ? data.jobs.filter((j) => data.saved.includes(j.id))
      : data.jobs;
  function openPreferences() {
    setPreferenceDraft({
      ...preferences,
    });
    setModal("preferences");
  }
  const hasPreferences = Boolean(
    preferences.track || preferences.location || preferences.remote,
  );
  const usePreferences =
    isStudent && page === "discover" && matchPreferences && hasPreferences;
  const trackHasOpenings =
    track === "All roles" ? data.jobs.length > 0 : data.jobs.some((job) => job.track === track);
  const filtered = useMemo(
    () =>
      base
        .filter(
          (j) =>
            (!usePreferences || matchesPreferences(j, preferences)) &&
            (track === "All roles" || j.track === track) &&
            (location === "All locations" || j.location.includes(location)) &&
            matchesJobSearch(j, search),
        )
        .sort((a, b) =>
          sort === "Company A–Z"
            ? a.company.localeCompare(b.company)
            : b.checkedAt - a.checkedAt,
        ),
    [base, track, location, search, sort, usePreferences, preferences],
  );
  const heading =
    isStudent && page === "discover"
      ? [
          "Verified fresher jobs",
          "Explore active openings for freshers in India.",
        ]
      : {
          discover: [
            "Your next chapter starts here.",
            "Real opportunities for first-time professionals.",
          ],
          saved: [
            "A shortlist with a future.",
            "Keep the roles you want to take the next step on.",
          ],
          referrals: [
            "Good connections open doors.",
            "Find relevant people and supported introduction paths.",
          ],
          companies: [
            "Build a relationship before the role.",
            "Official career pages and public recruiting contacts for the future.",
          ],
          runs: [
            "What the agent did.",
            "Is it running, what it found, and what needs your attention.",
          ],
          review: [
            "Trust starts with a second look.",
            "Uncertain and experienced roles stay out of the student feed.",
          ],
          students: [
            "Everyone who has signed up.",
            "Name and Google email of each student, newest first.",
          ],
          connections: [
            "Give your agent the right access.",
            "Connect discovery, official sources and your professional network.",
          ],
          profile: [
            "Your fresher profile.",
            "Set your skills, degree, and preferences for tailored role matching.",
          ],
        }[page];
  const connections = live.connections.length
    ? live.connections
    : [
        {
          id: "web",
          name: "Web discovery",
          state: "Not connected",
          detail: "LinkedIn, Naukri and other public search-index leads",
        },
        {
          id: "ats",
          name: "Company careers",
          state: "Needs company setup",
          detail: "Approved employer boards · Greenhouse & Lever",
        },
        {
          id: "happenstance",
          name: "Happenstance",
          state: "Not connected",
          detail: "Professional contacts and introduction paths",
        },
      ];
  const run = activeRun;
  const visibleSelection =
    selected && (isStaff || live.jobs.some((job) => job.id === selected.id));
  const selectedReferral = isStudent && selected
    ? live.referrals.find((item) => item.jobId === selected.id) ||
      live.referrals.find((item) => item.company === selected.company)
    : null;
  if (stateStatus === "signed-out") return <LoginPage signInUrl={signInUrl} />;
  if (stateStatus !== "ready") {
    return (
      <main className="access-screen">
        <section className="access-card">
          <span className="brand-mark">
            <ArrowUpRight size={23} />
          </span>
          <h1>1St-Role</h1>
          {stateStatus === "signed-out" ? (
            <>
              <p>
                Sign in to browse verified fresher jobs and save your
                preferences.
              </p>
              <a className="button primary" href={signInUrl}>
                Sign in with Google <ArrowUpRight size={15} />
              </a>
            </>
          ) : stateStatus === "error" ? (
            <>
              <p role="alert">{loadError}</p>
              <button className="button secondary" onClick={refresh}>
                Retry
              </button>
            </>
          ) : (
            <p role="status">Loading 1St-Role…</p>
          )}
        </section>
      </main>
    );
  }
  async function signOut() {
    await fetch("/auth/logout", { method: "POST" });
    setLive(blank);
    setStateStatus("signed-out");
  }
  async function cancelRenewal() {
    if (!window.confirm(`Stop automatic renewal? You keep access until ${shortDate(live.subscription.paidUntil)}.`))
      return;
    try {
      await api("/billing/cancel", {});
      await refresh();
      tell("Renewal cancelled. You will not be charged again.");
    } catch (e) {
      tell(e.message);
    }
  }
  if (live.consentRequired) {
    return <ConsentPage live={live} api={api} onAccepted={refresh} signOut={signOut} />;
  }
  if (live.paywall) {
    return (
      <Paywall
        user={live.user}
        subscription={live.subscription}
        trust={live.trust}
        onPaid={refresh}
        onSignOut={signOut}
      />
    );
  }
  if (isStudent) {
    return <StudentApp live={live} api={api} refresh={refresh} signOut={signOut} People={People} />;
  }
  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobile ? "is-open" : ""}`}>
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            navigate("discover");
          }}
        >
          <span className="brand-mark">
            <ArrowUpRight size={23} />
          </span>
          1st-role<span className="brand-dot">.</span>
        </a>
        <div className="workspace">
          <div className="workspace-avatar">1</div>
          <div>
            <b>1St-Role</b>
            <span>Admin workspace</span>
          </div>
          <span className="workspace-dot" />
        </div>
        <p className="nav-label">WORKSPACE</p>
        <nav aria-label="Main navigation">
          {navItems.map(([id, label, Icon]) => (
            <button
              key={id}
              className={`nav-item ${page === id ? "active" : ""}`}
              onClick={() => navigate(id)}
            >
              <Icon size={19} />
              <span>{label}</span>
              {id === "saved" && data.saved.length > 0 && (
                <small>{data.saved.length}</small>
              )}
              {id === "runs" && run?.status === "running" && (
                <i className="pulse" />
              )}
            </button>
          ))}
        </nav>
        {isStaff && (
          <>
            <div className="nav-divider" />
            <p className="nav-label">MANAGE</p>
            <button
              className={`nav-item ${page === "review" ? "active" : ""}`}
              onClick={() => navigate("review")}
            >
              <ShieldCheck size={19} />
              <span>Verification review</span>
              {data.review.some((j) => j.leadReady || readyToPublish(j)) && (
                <small>{data.review.filter((j) => j.leadReady || readyToPublish(j)).length}</small>
              )}
            </button>
            <button
              className={`nav-item ${page === "connections" ? "active" : ""}`}
              onClick={() => navigate("connections")}
            >
              <Plug size={19} />
              <span>Connections</span>
            </button>
            <button
              className={`nav-item ${page === "students" ? "active" : ""}`}
              onClick={() => navigate("students")}
            >
              <GraduationCap size={19} />
              <span>Students</span>
              {students?.students.length > 0 && <small>{students.students.length}</small>}
            </button>
          </>
        )}
        <div className="sidebar-bottom">
          <div className="sidebar-note">
            <ShieldCheck size={22} />
            <b>A fresh start. No exceptions.</b>
            <p>Only verified, zero-experience roles reach your shortlist.</p>
            <button onClick={() => setModal("policy")}>
              Our verification promise <ArrowUpRight size={14} />
            </button>
          </div>
          <button className="help" onClick={() => setModal("help")}>
            <HelpCircle size={18} /> How 1St-Role works{" "}
            <ArrowUpRight size={15} />
          </button>
          <div className="profile">
            <div className="profile-avatar">PI</div>
            <div>
              <b>{isStaff ? "Administrator" : "Student"}</b>
              <span>{isStaff ? "Staff workspace" : "Student dashboard"}</span>
            </div>
            <Lock size={14} />
          </div>
        </div>
      </aside>
      {mobile && (
        <button
          aria-label="Close navigation"
          className="mobile-scrim"
          onClick={() => setMobile(false)}
        />
      )}
      <div className="main-shell">
        <header className="topbar">
          <div className="breadcrumb">
            <button
              className="icon-button mobile-menu"
              aria-label="Open navigation"
              onClick={() => setMobile(true)}
            >
              <Menu size={20} />
            </button>
            <span>Workspace</span>
            <ChevronRight size={14} />
            <b>
              {navItems.find((n) => n[0] === page)?.[1] ||
                {
                  review: "Verification review",
                  connections: "Connections",
                  students: "Students",
                }[page]}
            </b>
          </div>
          <div className="topbar-right">
            {live.user?.email && (
              <span className="banner-detail" title={live.user.email}>
                {live.user.name || live.user.email}
              </span>
            )}
            {isStudent && live.subscription?.active && (
              <span className="banner-detail">
                {live.subscription.renews ? "Renews" : "Access until"}{" "}
                {shortDate(live.subscription.paidUntil)}
              </span>
            )}
            {isStudent && live.subscription?.renews && (
              <button type="button" className="text-button" onClick={cancelRenewal}>
                Cancel renewal
              </button>
            )}
            <button type="button" className="text-button" onClick={signOut}>
              Sign out
            </button>
            <div className="top-avatar">
              {(live.user?.name || "FR")
                .split(/\s+/)
                .map((part) => part[0])
                .join("")
                .slice(0, 2)
                .toUpperCase()}
            </div>
          </div>
        </header>
        {isStaff && (
          <div className="mode-banner live">
            <span>
              {
                <>
                  <span className="live-dot" />
                  <b>Official sources</b>
                  <span className="banner-detail">
                    {live.canSearch
                      ? "Approved sources are configured."
                      : "Add approved sources to begin collecting jobs."}
                  </span>
                </>
              }
            </span>
            {
              <button onClick={() => navigate("connections")}>
                Manage connections <ArrowRight size={14} />
              </button>
            }
          </div>
        )}
        <main>
          {live.pipeline?.lastCheckedAt && (
            <p className="muted" role="status" style={{marginBottom: 16}}>
              Agent last updated {date(live.pipeline.lastCheckedAt)}
              {live.pipeline.status === "partial" ? " · Some source checks need attention" : ""}
            </p>
          )}
          <div className="page-heading">
            <div>
              <div className="eyebrow">
                {page === "discover"
                  ? "A BETTER FIRST STEP"
                  : "1ST-ROLE WORKSPACE"}
              </div>
              <h1>{heading[0]}</h1>
              <p>{heading[1]}</p>
              {page === "discover" && <TrustStrip trust={live.trust} />}
            </div>
            {isStudent && page === "discover" && (
              <button className="button secondary" onClick={openPreferences}>
                <SlidersHorizontal size={17} /> Job preferences
              </button>
            )}
            {isStaff && ["discover", "runs"].includes(page) && (
              <button
                className="button primary"
                onClick={startSearch}
                disabled={busy || run?.status === "running"}
              >
                {busy || run?.status === "running" ? (
                  <Loader2 size={17} className="spin" />
                ) : (
                  <Sparkles size={17} />
                )}{" "}
                {run?.status === "running" ? "Scanning…" : "Scan configured sources"}
              </button>
            )}
          </div>
          {loadError && (
            <div className="error-banner">
              <AlertCircle size={18} />
              <span>{loadError}</span>
              <button onClick={refresh}>Retry</button>
            </div>
          )}
          {(page === "discover" || page === "saved") && (
            <>
              {isStudent && page === "discover" && (
                <div className="stats-grid">
                  <Stat
                    label="Verified fresher jobs"
                    value={data.jobs.length}
                    icon={ShieldCheck}
                    note="Official source + 0-exp verified"
                    color="green"
                  />
                  <Stat
                    label="Saved shortlist"
                    value={data.saved.length}
                    icon={Bookmark}
                    note="Your bookmarked openings"
                    onClick={() => navigate("saved")}
                  />
                  <Stat
                    label="Your track focus"
                    value={preferences.track || "All tracks"}
                    icon={Briefcase}
                    note={preferences.location || "All India locations"}
                    onClick={openPreferences}
                  />
                </div>
              )}
              {isStaff && page === "discover" && (
                <>
                  <div className="stats-grid">
                    <Stat
                      label="Verified live roles"
                      value={data.jobs.length}
                      icon={ShieldCheck}
                      note="Active in student feed"
                      color="green"
                    />
                    <Stat
                      label="Ready for approval"
                      value={data.review.filter(readyToPublish).length}
                      icon={CheckCircle2}
                      note="Passed official checks"
                      color="green"
                      onClick={() => {
                        setReviewFilter("eligible");
                        navigate("review");
                      }}
                    />
                    <Stat
                      label="Leads to check"
                      value={data.review.filter((j) => j.leadReady).length}
                      icon={FileSearch}
                      note="From LinkedIn, Naukri and the web"
                      color="amber"
                      onClick={() => {
                        setReviewFilter("leads");
                        navigate("review");
                      }}
                    />
                    <Stat
                      label="Employer contacts"
                      value={data.contacts.filter((c) => c.verified !== false).length}
                      icon={Building2}
                      note={`${data.contacts.length} total tracked`}
                      onClick={() => navigate("companies")}
                    />
                  </div>
                  {data.coverage?.length > 0 && (
                    <section className="corp-table-wrap" style={{ marginBottom: 24 }}>
                      <table className="corp-table">
                        <thead>
                          <tr>
                            <th>Track Pipeline</th>
                            <th>Total Leads</th>
                            <th>Official Checked</th>
                            <th>Verified Live</th>
                            <th>In Review</th>
                            <th>Rejected</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.coverage.map((row) => (
                            <tr key={row.track}>
                              <td><b>{row.track}</b></td>
                              <td>{row.leads}</td>
                              <td>{row.matched}</td>
                              <td><span className="badge green">{row.verified}</span></td>
                              <td><span className="badge amber">{row.held}</span></td>
                              <td><span className="badge neutral">{row.rejected}</span></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </section>
                  )}
                </>
              )}
              <div
                className={`content-grid${isStaff ? "" : " student-content-grid"}`}
              >
                <section className="jobs-section">
                  <div className="section-heading">
                    <h2>
                      {page === "saved"
                        ? "Your saved opportunities"
                        : "Explore opportunities"}{" "}
                      <span>{base.length}</span>
                    </h2>
                    <button
                      className="text-button"
                      onClick={csv}
                      disabled={!filtered.length}
                    >
                      <Download size={15} />
                      Export
                    </button>
                  </div>
                  {isStudent && page === "discover" && hasPreferences && (
                    <label className="preference-toggle">
                      <input
                        type="checkbox"
                        checked={matchPreferences}
                        onChange={(event) =>
                          setMatchPreferences(event.target.checked)
                        }
                      />
                      Match my job preferences
                    </label>
                  )}
                  <div className="search-row">
                    <label className="search-input">
                      <Search size={18} />
                      <input
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search verified jobs by role, company or skill…"
                        aria-label="Search verified jobs"
                      />
                      {search && (
                        <button
                          className="icon-button"
                          aria-label="Clear search"
                          onClick={() => setSearch("")}
                        >
                          <X size={14} />
                        </button>
                      )}
                    </label>
                    <button
                      className={`filter-button ${filterOpen ? "selected" : ""}`}
                      onClick={() => setFilterOpen(!filterOpen)}
                      aria-expanded={filterOpen}
                    >
                      <SlidersHorizontal size={17} />
                      <span>Filters</span>
                      {location !== "All locations" && <i />}
                    </button>
                  </div>
                  <div className="role-tabs" aria-label="Filter by role">
                    {["All roles", ...tracks].map((t) => (
                      <button
                        key={t}
                        className={track === t ? "active" : ""}
                        aria-pressed={track === t}
                        onClick={() => {
                          setTrack(t);
                          if (t === "All roles") setMatchPreferences(false);
                        }}
                      >
                        {t === "Java Developer"
                          ? "Java"
                          : t === "Python Developer"
                            ? "Python"
                            : t}
                      </button>
                    ))}
                  </div>
                  {filterOpen && (
                    <div className="filter-panel">
                      <label>
                        Location
                        <select
                          value={location}
                          onChange={(e) => setLocation(e.target.value)}
                        >
                          {[
                            "All locations",
                            "Pune",
                            "Mumbai",
                            "Bengaluru",
                            "Hyderabad",
                            "Remote",
                            "India",
                            ...base.map((job) => job.location).filter(Boolean),
                          ]
                            .filter(
                              (value, index, values) =>
                                values.indexOf(value) === index,
                            )
                            .map((l) => (
                              <option key={l}>{l}</option>
                            ))}
                        </select>
                      </label>
                      <label>
                        Sort by
                        <select
                          value={sort}
                          onChange={(e) => setSort(e.target.value)}
                        >
                          <option>Newest checks</option>
                          <option>Company A–Z</option>
                        </select>
                      </label>
                      <button
                        className="text-button"
                        onClick={() => {
                          setTrack("All roles");
                          setLocation("All locations");
                          setSearch("");
                        }}
                      >
                        Reset
                      </button>
                    </div>
                  )}
                  <div className="result-info">
                    <span>
                      {filtered.length}{" "}
                      {filtered.length === 1 ? "opportunity" : "opportunities"}
                      {""}
                    </span>
                    <span>
                      <ShieldCheck size={13} /> Strictly fresher
                    </span>
                  </div>
                  {filtered.length ? (
                    <div className="job-grid">
                      {filtered.map((job) => (
                        <JobCard
                          key={job.id}
                          job={job}
                          saved={data.saved.includes(job.id)}
                          applied={(preferences.appliedIds || []).includes(job.id)}
                          userSkills={preferences.skills || []}
                          onSave={() => save(job)}
                          onApply={() => toggleApplied(job)}
                          onOpen={() => {
                            setSelected(job);
                            setReviewed(false);
                            setFullTimeOk(false);
                          }}
                        />
                      ))}
                    </div>
                  ) : (
                    <Empty
                      icon={page === "saved" ? Bookmark : Search}
                      title={
                        page === "saved"
                          ? "Make room for your next step."
                          : data.jobs.length === 0
                            ? "No verified openings yet."
                            : !trackHasOpenings
                            ? `No verified ${track} openings yet.`
                            : search ||
                              track !== "All roles" ||
                              location !== "All locations"
                            ? "No roles match these filters."
                            : usePreferences &&
                                hasPreferences &&
                                data.jobs.length
                              ? "No verified openings match your preferences."
                              : "No verified openings found."
                      }
                      text={
                        page === "saved"
                          ? "Save an opportunity from Discover jobs. Expired or unverified saved jobs stay hidden."
                          : data.jobs.length === 0
                            ? "The agent has yet to confirm an active fresher vacancy on an official employer site."
                            : !trackHasOpenings
                            ? "This track will show openings as soon as they pass verification."
                            : search ||
                              track !== "All roles" ||
                              location !== "All locations"
                            ? "Try another track or clear your filters."
                            : isStaff
                              ? "Connect approved sources, run discovery and review the official evidence."
                              : "Check back for new openings after employers publish them and 1St-Role checks eligibility."
                      }
                      action={
                        page === "saved"
                          ? "Explore jobs"
                          : isStudent && data.jobs.length === 0
                            ? "Set job preferences"
                          : data.jobs.length > 0 && (search ||
                              track !== "All roles" ||
                              location !== "All locations")
                            ? "Clear filters"
                            : usePreferences &&
                                hasPreferences &&
                                data.jobs.length
                              ? "Browse all verified jobs"
                              : isStaff
                                ? "Set up connections"
                                : undefined
                      }
                      onAction={() =>
                        page === "saved"
                          ? navigate("discover")
                          : isStudent && data.jobs.length === 0
                            ? openPreferences()
                          : search ||
                              track !== "All roles" ||
                              location !== "All locations"
                            ? (setSearch(""),
                              setTrack("All roles"),
                              setLocation("All locations"),
                              setMatchPreferences(false))
                            : usePreferences
                              ? setMatchPreferences(false)
                              : navigate("connections")
                      }
                    />
                  )}
                  <div className="feed-note">
                    <CheckCheck size={15} /> Every published role needs official
                    evidence checked within 24 hours.
                  </div>
                </section>
                {isStaff && (
                  <aside className="right-rail">
                    <section className="agent-card">
                      <div className="agent-heading">
                        <span className="agent-icon">
                          <Sparkles size={18} />
                        </span>
                        <h3>Your search agent</h3>
                        <span className="agent-status">
                          {run?.status === "running" ? "Working" : "Ready"}
                        </span>
                      </div>
                      <p>
                        A little less searching.
                        <br />
                        <b>A lot more certainty.</b>
                      </p>
                      <div className="pipeline">
                        {[
                          [
                            "Discover",
                            "Find opportunities across sources",
                            Search,
                          ],
                          [
                            "Verify",
                            "Read the official careers listing",
                            Link2,
                          ],
                          [
                            "Check",
                            "Confirm zero experience required",
                            ShieldCheck,
                          ],
                          ["Connect", "Explore a relevant referral", Users],
                        ].map(([title, desc, Icon], i) => (
                          <div
                            className={`pipeline-step ${run?.step > i ? "done" : ""}`}
                            key={title}
                          >
                            <div>
                              {run?.step > i ? (
                                <Check size={15} />
                              ) : (
                                <Icon size={15} />
                              )}
                            </div>
                            <section>
                              <b>{title}</b>
                              <span>{desc}</span>
                            </section>
                            {i < 3 && <i />}
                          </div>
                        ))}
                      </div>
                      <button onClick={() => navigate("runs")}>
                        View agent activity <ArrowRight size={15} />
                      </button>
                    </section>
                    <section className="rule-card">
                      <div>
                        <ShieldCheck size={18} />
                        <h3>Fresher means fresher.</h3>
                      </div>
                      <p>
                        “Entry level” is a starting point, never proof. We check
                        what the company actually asks for.
                      </p>
                      <ul>
                        <li>
                          <Check size={14} /> No required work experience
                        </li>
                        <li>
                          <Check size={14} /> Verified official vacancy
                        </li>
                        <li>
                          <Check size={14} /> Mixed ranges held for review
                        </li>
                      </ul>
                      <button onClick={() => setModal("policy")}>
                        See verification rules <ArrowUpRight size={14} />
                      </button>
                    </section>
                    <section className="network-card">
                      <div className="orbit-art">
                        <span>PI</span>
                        <i className="orbit-person one">
                          <Users size={13} />
                        </i>
                        <i className="orbit-person two">
                          <Building2 size={13} />
                        </i>
                        <i className="orbit-person three">
                          <Link2 size={13} />
                        </i>
                      </div>
                      <h3>
                        Your network.
                        <br />
                        Their next opportunity.
                      </h3>
                      <p>
                        Use Happenstance to uncover relevant people and real
                        introduction paths.
                      </p>
                      <button
                        className="button secondary"
                        onClick={() => navigate("referrals")}
                      >
                        Explore connections <ArrowUpRight size={14} />
                      </button>
                      <small>Powered by Happenstance</small>
                    </section>
                  </aside>
                )}
              </div>
            </>
          )}
          {isStaff && page === "review" && (() => {
            const eligibleItems = data.review.filter(readyToPublish);
            const heldItems = data.review.filter((j) => j.status !== "rejected" && !readyToPublish(j));
            const rejectedItems = data.review.filter((j) => j.status === "rejected");
            // Leads where the agent found a description come first: they take seconds to check.
            const researchOrder = { "needs-staff": 0, "not-found": 1 };
            const leadItems = data.review.filter((j) => j.leadReady).sort((a, b) =>
              (researchOrder[a.research?.outcome] ?? 2) - (researchOrder[b.research?.outcome] ?? 2) ||
              b.checkedAt - a.checkedAt);
            // The same three groups the Agent activity page counts.
            const groupOf = (j) => j.research?.outcome === "needs-staff" ? "unsure"
              : j.research?.outcome === "not-found" ? "noDescription" : "notChecked";
            const leadGroups = [
              ["all", "All", leadItems.length, "Every lead from LinkedIn, Naukri and other sites that a person can approve."],
              ["unsure", "Agent unsure", leadItems.filter((j) => groupOf(j) === "unsure").length,
                "The agent found the job description but was not sure it is for freshers. Read the note, open the job, then approve or reject. Start here."],
              ["noDescription", "No description found", leadItems.filter((j) => groupOf(j) === "noDescription").length,
                "The agent searched but found no full job description. Open the job on LinkedIn or Naukri to decide."],
              ["notChecked", "Not checked yet", leadItems.filter((j) => groupOf(j) === "notChecked").length,
                "The agent has not looked at these yet; it checks them as its daily limit allows. You can check them yourself now."],
            ];
            const leadPool = leadGroup === "all" ? leadItems : leadItems.filter((j) => groupOf(j) === leadGroup);
            const activeTab =
              reviewFilter === "eligible" && !eligibleItems.length && data.review.length
                ? leadItems.length ? "leads" : "all"
                : reviewFilter;
            const pool =
              activeTab === "eligible"
                ? eligibleItems
                : activeTab === "leads"
                  ? leadPool
                : activeTab === "review"
                  ? heldItems
                  : activeTab === "rejected"
                    ? rejectedItems
                    : data.review;
            const q = reviewQuery.trim().toLowerCase();
            const shown = q
              ? pool.filter((j) =>
                  [j.company, j.title, j.track, j.reason, j.source]
                    .filter(Boolean)
                    .join(" ")
                    .toLowerCase()
                    .includes(q),
                )
              : pool;
            return (
              <>
                <div className="notice">
                  <ShieldCheck size={19} />
                  <div>
                    <b>Verification &amp; Compliance Queue</b>
                    <p>
                      Official jobs need source ownership, India eligibility and
                      fresher checks. Jobs from LinkedIn, Naukri and other sites reach
                      students only after a staff member checks them under "Leads to check".
                    </p>
                  </div>
                </div>
                <div className="corp-toolbar">
                  <div className="admin-tabs" style={{ marginBottom: 0 }}>
                    {[
                      ["eligible", `Ready to Publish (${eligibleItems.length})`],
                      ["leads", `Leads to check (${leadItems.length})`],
                      ["review", `Needs Review (${heldItems.length})`],
                      ["rejected", `Excluded (${rejectedItems.length})`],
                      ["all", `All (${data.review.length})`],
                    ].map(([id, label]) => (
                      <button
                        key={id}
                        className={`admin-tab ${activeTab === id ? "active" : ""}`}
                        onClick={() => setReviewFilter(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <label className="search-input">
                    <Search size={16} />
                    <input
                      value={reviewQuery}
                      onChange={(e) => setReviewQuery(e.target.value)}
                      placeholder="Filter by company, role, track, or reason…"
                    />
                  </label>
                </div>
                {activeTab === "leads" && (
                  <div className="lead-groups">
                    <div role="group" aria-label="Kind of lead">
                      {leadGroups.map(([id, label, count]) => (
                        <button key={id} aria-pressed={leadGroup === id} onClick={() => setLeadGroup(id)}>
                          {label} <span>{count}</span>
                        </button>
                      ))}
                    </div>
                    <p>{leadGroups.find(([id]) => id === leadGroup)[3]}</p>
                  </div>
                )}
                {shown.length ? (
                  <div className="corp-table-wrap">
                    <table className="corp-table">
                      <thead>
                        <tr>
                          <th>Company &amp; Role</th>
                          <th>Track</th>
                          <th>Source</th>
                          <th>Status</th>
                          <th>Verification Note</th>
                          <th>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {shown.slice(0, 600).map((j) => (
                          <tr key={j.id}>
                            <td>
                              <b>{j.title}</b>
                              <div className="muted" style={{ fontSize: 12.5 }}>{j.company}</div>
                            </td>
                            <td>{j.track || "Unmapped"}</td>
                            <td>{j.source || "Web"}</td>
                            <td>
                              <span
                                className={`badge ${
                                  readyToPublish(j)
                                    ? "green"
                                    : j.status === "rejected"
                                      ? "red"
                                      : "amber"
                                }`}
                              >
                                {j.eligibleForApproval
                                  ? "Ready"
                                  : j.fullTimeOnly
                                    ? "Confirm full-time"
                                  : j.newCompany
                                    ? "Confirm company"
                                  : j.status === "rejected"
                                    ? "Excluded"
                                    : "Held"}
                              </span>
                            </td>
                            <td style={{ maxWidth: 320, fontSize: 12.5, color: "#4b5b55" }}>
                              {j.research?.note || j.reason}
                            </td>
                            <td>
                              <button
                                className="button secondary"
                                style={{ padding: "6px 12px", fontSize: 12.5 }}
                                onClick={() => {
                                  setSelected(j);
                                  setReviewed(false);
                                  setFullTimeOk(false);
                                }}
                              >
                                Inspect <ArrowUpRight size={14} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <Empty
                    icon={ShieldCheck}
                    title="No items in this review filter."
                    text="Try switching tabs or clearing your search query."
                    action="Show all"
                    onAction={() => {
                      setReviewFilter("all");
                      setReviewQuery("");
                    }}
                  />
                )}
              </>
            );
          })()}
          {isStaff && page === "students" && (() => {
            const all = students?.students || [];
            const q = studentQuery.trim().toLowerCase();
            const shown = q ? all.filter((s) => `${s.name} ${s.email} ${s.college} ${s.city} ${s.track}`
              .toLowerCase().includes(q)) : all;
            const weekAgo = Date.now() - 7 * 86400000;
            function exportStudents() {
              const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
              const content = [
                ["Name", "Email", "Joined", "Last visit", "Accepted terms", "Role", "City", "Degree", "College", "Graduation year", "Jobs tracked", "Applied", "Resume"],
                ...all.map((s) => [s.name, s.email, new Date(s.joinedAt).toISOString(), new Date(s.lastSeenAt).toISOString(),
                  s.acceptedAt ? new Date(s.acceptedAt).toISOString() : "Not yet", s.track, s.city, s.degree, s.college, s.graduationYear, s.tracked, s.applied, s.resume ? "Yes" : "No"]),
              ].map((row) => row.map(cell).join(",")).join("\n");
              const a = document.createElement("a");
              const u = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
              a.href = u;
              a.download = "1st-role-students.csv";
              a.click();
              URL.revokeObjectURL(u);
            }
            return (
              <>
                <div className="stats-grid">
                  <Stat label="Students signed up" value={students ? all.length : "—"} icon={GraduationCap} />
                  <Stat label="Joined this week" value={students ? all.filter((s) => s.joinedAt >= weekAgo).length : "—"}
                    icon={Users} />
                  <Stat label="Visited this week" value={students ? all.filter((s) => s.lastSeenAt >= weekAgo).length : "—"}
                    icon={Clock} />
                  <Stat label="Uploaded a resume" value={students ? all.filter((s) => s.resume).length : "—"}
                    icon={FileSearch} />
                </div>
                <section className="settings-panel" style={{ marginBottom: 24 }}>
                  <div>
                    <h2><Megaphone size={18} style={{ verticalAlign: "-3px" }} /> Send a notice to students</h2>
                    <p>
                      For drives, sessions and deadlines only. It appears under each student's bell
                      {students?.push ? " and as a phone or browser notification for students who turned those on" : ""}.
                      Plain text, at most three notices a day. Never ask students for money, passwords or OTPs.
                    </p>
                  </div>
                  <form
                    className="notice-form"
                    style={{ display: "grid", gap: 10, maxWidth: 640 }}
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!window.confirm(`Send "${notice.title}" to ${notice.track || "all"} students?`)) return;
                      setSendingNotice(true);
                      try {
                        const result = await api("/notices", { ...notice, track: notice.track || null, link: notice.link.trim() || null });
                        tell(`Notice sent to ${result.recipients} ${result.recipients === 1 ? "student" : "students"}.`);
                        setNotice({ title: "", body: "", link: "", track: "" });
                        setStudents(await api("/students"));
                      } catch (error) {
                        tell(error.message);
                      } finally {
                        setSendingNotice(false);
                      }
                    }}
                  >
                    <input required minLength={3} maxLength={80} placeholder="Title, e.g. TCS hiring drive on 15 Dec"
                      value={notice.title} onChange={(e) => setNotice({ ...notice, title: e.target.value })} aria-label="Notice title" />
                    <textarea required maxLength={280} rows={3} placeholder="What students need to know and do (280 characters)"
                      value={notice.body} onChange={(e) => setNotice({ ...notice, body: e.target.value })} aria-label="Notice text" />
                    <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                      <input style={{ flex: "1 1 260px" }} type="url" pattern="https://.*" placeholder="Optional link (https://…)"
                        value={notice.link} onChange={(e) => setNotice({ ...notice, link: e.target.value })} aria-label="Optional link" />
                      <select value={notice.track} onChange={(e) => setNotice({ ...notice, track: e.target.value })} aria-label="Who gets it">
                        <option value="">All students</option>
                        {tracks.map((t) => <option key={t} value={t}>{t} students</option>)}
                      </select>
                      <button className="button primary" disabled={sendingNotice}>
                        {sendingNotice ? <Loader2 size={16} className="spin" /> : <Megaphone size={16} />} Send notice
                      </button>
                    </div>
                  </form>
                  {students?.sentNotices?.length > 0 && (
                    <ul className="muted" style={{ margin: "14px 0 0", paddingLeft: 18, fontSize: 13.5 }}>
                      {students.sentNotices.map((n) => (
                        <li key={n.createdAt}>{date(n.createdAt)} · <b>{n.title}</b> · {n.track || "all"} · {n.recipients} students · {n.author}</li>
                      ))}
                    </ul>
                  )}
                </section>
                {students && !students.notices && (
                  <p className="muted" role="status" style={{ marginBottom: 16 }}>
                    <Mail size={14} /> New sign-up emails are off. They start once Resend is set up
                    (RESEND_API_KEY and FIRSTROLE_ALERT_FROM).
                  </p>
                )}
                <div className="search-row" style={{ marginBottom: 16 }}>
                  <label className="search-input">
                    <Search size={17} />
                    <input value={studentQuery} onChange={(e) => setStudentQuery(e.target.value)}
                      placeholder="Search name, email, college or city" aria-label="Search students" />
                  </label>
                  <button className="button secondary" onClick={exportStudents} disabled={!all.length}>
                    <Download size={16} /> Download CSV
                  </button>
                </div>
                {!students ? (
                  <p className="muted"><Loader2 size={15} className="spin" /> Loading students…</p>
                ) : !shown.length ? (
                  <Empty icon={GraduationCap} title={all.length ? "No student matches that search." : "No students yet."}
                    text={all.length ? "Try a name, email or college." : "Students appear here the first time they sign in with Google."} />
                ) : (
                  <section className="corp-table-wrap">
                    <table className="corp-table">
                      <thead>
                        <tr>
                          <th>Name</th>
                          <th>Email</th>
                          <th>Joined</th>
                          <th>Last visit</th>
                          <th>Role · City</th>
                          <th>Activity</th>
                        </tr>
                      </thead>
                      <tbody>
                        {shown.map((s) => (
                          <tr key={s.email}>
                            <td><b>{s.name}</b>{s.college && <div className="muted">{s.college}</div>}</td>
                            <td><a href={`mailto:${s.email}`}>{s.email}</a></td>
                            <td>{date(s.joinedAt)}{!s.acceptedAt && <div><span className="badge amber">Terms not accepted</span></div>}</td>
                            <td>{date(s.lastSeenAt)}</td>
                            <td>{[s.track, s.city].filter(Boolean).join(" · ") || <span className="muted">Not set</span>}</td>
                            <td>
                              {s.applied > 0 && <span className="badge green">{s.applied} applied</span>}{" "}
                              {s.resume && <span className="badge neutral">Resume</span>}
                              {!s.applied && !s.resume && <span className="muted">{s.visits} {s.visits === 1 ? "visit" : "visits"}</span>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </section>
                )}
              </>
            );
          })()}
          {isStaff && page === "connections" && (
            <>
              <div className="connection-grid">
                {connections.map((c, i) => (
                  <section className="connection-card" key={c.id}>
                    <div className={`connection-icon c${i}`}>
                      {i === 0 ? (
                        <Search />
                      ) : i === 1 ? (
                        <Building2 />
                      ) : (
                        <Users />
                      )}
                    </div>
                    <span
                      className={`badge ${c.state === "Configured" ? "green" : "neutral"}`}
                    >
                      {c.state}
                    </span>
                    <h2>{c.name}</h2>
                    <p>{c.detail}</p>
                    <div className="connection-details">
                      {i === 0
                        ? "Search-index discovery produces leads. Official verification is always separate."
                        : i === 1
                          ? "The employer must link to its ATS board. Every published role is independently rechecked."
                          : "An authorized account and a daily request budget are needed for network research."}
                    </div>
                    <button
                      className="button secondary"
                      onClick={() =>
                        setModal(
                          c.id === "happenstance" ? "happenstance" : "setup",
                        )
                      }
                    >
                      Setup instructions <ArrowUpRight size={15} />
                    </button>
                  </section>
                ))}
              </div>
              <section className="settings-panel">
                <div>
                  <h2>Built around your students</h2>
                  <p>
                    These rules are applied to every search and publication.
                  </p>
                </div>
                <div className="setting-row">
                  <div>
                    <b>Career tracks</b>
                    <p>Focused on the courses you teach</p>
                  </div>
                  <div className="small-tags">
                    {tracks.map((t) => (
                      <span key={t}>{t}</span>
                    ))}
                  </div>
                </div>
                <div className="setting-row">
                  <div>
                    <b>Experience requirement</b>
                    <p>0, 0–1, 0–2 and 0–3 years are shown (0–2 and 0–3 marked); wider ranges stay in review</p>
                  </div>
                  <span className="setting-lock">
                    <Lock size={14} /> Strictly fresher · 0 years
                  </span>
                </div>
                <div className="setting-row">
                  <div>
                    <b>Search geography</b>
                    <p>Remote jobs must explicitly allow work from India</p>
                  </div>
                  <span>India-wide</span>
                </div>
                <div className="setting-row">
                  <div>
                    <b>Publication review</b>
                    <p>A staff member must check the complete requirements</p>
                  </div>
                  <span className="setting-lock">
                    <ShieldCheck size={14} /> Required
                  </span>
                </div>
                <div className="setting-row">
                  <div>
                    <b>Search schedule</b>
                    <p>Continuous discovery, ATS rechecks, sheet sync, and IMAP alerts</p>
                  </div>
                  <span>Automated · Every 4 hours (IST)</span>
                </div>
              </section>
            </>
          )}
          {isStaff && page === "referrals" && (
            <>
              <div className="referral-hero">
                <div className="referral-visual">
                  <Users size={42} />
                </div>
                <div>
                  <span className="eyebrow">POWERED BY HAPPENSTANCE</span>
                  <h2>Start with someone relevant.</h2>
                  <p>
                    Find team members, early-career recruiters and alumni.
                    Introduction paths appear only when your connected network
                    supports them.
                  </p>
                </div>
                <button
                  className="button primary"
                  onClick={() => setModal("happenstance")}
                >
                  Set up Happenstance <ArrowUpRight size={16} />
                </button>
              </div>
              <div className="section-heading">
                <h2>Company research</h2>
                <span className="muted">
                  Suggestions only · you choose whom to contact
                </span>
              </div>
              {data.referrals.length ? (
                <div className="referral-list">
                  {data.referrals.map((r) => (
                    <section className="settings-panel" key={r.id}>
                      <div className="section-heading">
                        <h3>{r.company}</h3>
                        <span className="badge neutral">{r.status}</span>
                      </div>
                      {r.message && <p>{r.message}</p>}
                      {r.status === "running" && (
                        <button
                          className="button secondary"
                          disabled={busy}
                          onClick={() => refreshReferral(r.id)}
                        >
                          <RotateCw size={15} /> Refresh research
                        </button>
                      )}
                      {r.status === "completed" && <People data={r.people} />}
                    </section>
                  ))}
                </div>
              ) : (
                <Empty
                  icon={Users}
                  title="Your next connection starts with a role."
                  text="Open a verified job and choose Find a referral. Happenstance will research the company using the connected account."
                  action="Explore verified jobs"
                  onAction={() => navigate("discover")}
                />
              )}
            </>
          )}
          {page === "profile" && isStudent && (
            <section className="panel" style={{ maxWidth: 680 }}>
              <div className="section-heading" style={{ marginBottom: 16 }}>
                <div>
                  <h2>{live.user?.name || "Student Profile"}</h2>
                  <p className="muted">{live.user?.email || "Signed in via Google"}</p>
                </div>
                <span className="status complete">
                  {(preferences.appliedIds || []).length} applied · {data.saved.length} saved
                </span>
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setSavingPreferences(true);
                  try {
                    await api("/profile", {
                      ...defaultPreferences,
                      ...preferenceDraft,
                      location: (preferenceDraft.location || "").trim(),
                    });
                    await refresh();
                    tell("Student profile saved.");
                  } catch (err) {
                    tell(err.message);
                  } finally {
                    setSavingPreferences(false);
                  }
                }}
                style={{ display: "grid", gap: 16 }}
              >
                <label>
                  Target fresher track
                  <select
                    value={preferenceDraft.track || ""}
                    onChange={(e) =>
                      setPreferenceDraft((p) => ({ ...p, track: e.target.value || null }))
                    }
                  >
                    <option value="">All IT tracks</option>
                    {tracks.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </label>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                  <label>
                    Preferred city
                    <input
                      value={preferenceDraft.location || ""}
                      onChange={(e) =>
                        setPreferenceDraft((p) => ({ ...p, location: e.target.value }))
                      }
                      placeholder="e.g. Pune, Bengaluru, Hyderabad"
                      maxLength={80}
                    />
                  </label>
                  <label>
                    Degree / Qualification
                    <input
                      value={preferenceDraft.degree || ""}
                      onChange={(e) =>
                        setPreferenceDraft((p) => ({ ...p, degree: e.target.value }))
                      }
                      placeholder="e.g. B.E. / B.Tech / MCA / B.Sc"
                      maxLength={60}
                    />
                  </label>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, alignItems: "end" }}>
                  <label>
                    Graduation year
                    <input
                      value={preferenceDraft.graduationYear || ""}
                      onChange={(e) =>
                        setPreferenceDraft((p) => ({ ...p, graduationYear: e.target.value }))
                      }
                      placeholder="e.g. 2025 or 2026"
                      maxLength={10}
                    />
                  </label>
                  <label className="preference-toggle" style={{ marginBottom: 8 }}>
                    <input
                      type="checkbox"
                      checked={Boolean(preferenceDraft.remote)}
                      onChange={(e) =>
                        setPreferenceDraft((p) => ({ ...p, remote: e.target.checked }))
                      }
                    />
                    Prefer remote / hybrid roles
                  </label>
                </div>
                <div>
                  <span style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                    Your skills (used to highlight matching jobs)
                  </span>
                  <div className="role-tabs">
                    {["Java", "Python", "SQL", "Spring", "Pandas", "Power BI", "Tableau", "Excel", "Machine Learning", "React", "Git", "Docker"].map((skill) => {
                      const active = (preferenceDraft.skills || []).includes(skill);
                      return (
                        <button
                          type="button"
                          key={skill}
                          className={active ? "active" : ""}
                          onClick={() =>
                            setPreferenceDraft((p) => {
                              const cur = p.skills || [];
                              return {
                                ...p,
                                skills: cur.includes(skill)
                                  ? cur.filter((s) => s !== skill)
                                  : [...cur, skill].slice(0, 15),
                              };
                            })
                          }
                        >
                          {skill}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div>
                  <button className="button primary" type="submit" disabled={savingPreferences}>
                    {savingPreferences ? "Saving…" : "Save profile"}
                  </button>
                </div>
              </form>
            </section>
          )}
          {page === "companies" && (
            <>
              <div className="notice">
                <Building2 size={20} />
                <div>
                  <b>A company lead is not a job opening.</b>
                  <p>
                    Use these sources for future opportunities. Email addresses
                    appear only when the company publishes them for recruiting.
                  </p>
                </div>
              </div>
              {isStaff && data.contacts.length > 0 ? (() => {
                const verifiedContacts = data.contacts.filter((c) => c.verified !== false);
                const heldContacts = data.contacts.filter((c) => c.verified === false);
                const pool =
                  contactFilter === "verified"
                    ? verifiedContacts
                    : contactFilter === "held"
                      ? heldContacts
                      : data.contacts;
                const q = contactQuery.trim().toLowerCase();
                const shown = q
                  ? pool.filter((c) =>
                      [c.company, c.email, c.hrPhone, c.location, c.type, c.reason]
                        .filter(Boolean)
                        .join(" ")
                        .toLowerCase()
                        .includes(q),
                    )
                  : pool;
                return (
                  <>
                    <div className="corp-toolbar">
                      <div className="admin-tabs" style={{ marginBottom: 0 }}>
                        {[
                          ["all", `All (${data.contacts.length})`],
                          ["verified", `Verified (${verifiedContacts.length})`],
                          ["held", `Held / Unverified (${heldContacts.length})`],
                        ].map(([id, label]) => (
                          <button
                            key={id}
                            className={`admin-tab ${contactFilter === id ? "active" : ""}`}
                            onClick={() => setContactFilter(id)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <label className="search-input">
                        <Search size={16} />
                        <input
                          value={contactQuery}
                          onChange={(e) => setContactQuery(e.target.value)}
                          placeholder="Search company, email, phone, or city…"
                        />
                      </label>
                    </div>
                    <div className="corp-table-wrap">
                      <table className="corp-table">
                        <thead>
                          <tr>
                            <th>Company</th>
                            <th>Location</th>
                            <th>HR Email</th>
                            <th>HR Phone</th>
                            <th>Status</th>
                            <th>Careers / Network</th>
                          </tr>
                        </thead>
                        <tbody>
                          {shown.map((c) => (
                            <tr key={c.id}>
                              <td>
                                <b>{c.company}</b>
                                <div className="muted" style={{ fontSize: 12 }}>{c.type}</div>
                              </td>
                              <td>{c.location || "—"}</td>
                              <td>
                                {c.email ? (
                                  <a href={`mailto:${c.email}`} style={{ color: "var(--green)", fontWeight: 500 }}>
                                    {c.email}
                                  </a>
                                ) : (
                                  <span className="muted">—</span>
                                )}
                              </td>
                              <td>{c.hrPhone || <span className="muted">—</span>}</td>
                              <td>
                                <span className={`badge ${c.verified === false ? "amber" : "green"}`}>
                                  {c.verified === false ? "Held" : "Verified"}
                                </span>
                                {c.reason && c.verified === false && (
                                  <div className="muted" style={{ fontSize: 11.5, maxWidth: 220 }}>{c.reason}</div>
                                )}
                              </td>
                              <td>
                                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                                  {safeLink(c.careerUrl) && (
                                    <a
                                      className="button secondary"
                                      style={{ padding: "5px 10px", fontSize: 12 }}
                                      href={safeLink(c.careerUrl)}
                                      target="_blank"
                                      rel="noreferrer"
                                    >
                                      Careers <ArrowUpRight size={13} />
                                    </a>
                                  )}
                                  {live.connections.some((item) => item.id === "happenstance" && item.state === "Configured") && (
                                    <button
                                      className="text-button"
                                      disabled={busy}
                                      onClick={() => referrals(null, c)}
                                    >
                                      Referrals
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                );
              })() : data.contacts.length ? (
                <div className="company-grid">
                  {data.contacts.map((c, i) => (
                    <article className="company-card" key={c.id}>
                      <div
                        className={`company-logo ${["mint", "lavender", "peach"][i % 3]}`}
                      >
                        {c.company[0]}
                      </div>
                      <h3>{c.company}</h3>
                      <span className="muted">{c.type}</span>
                      <div className="contact-info">
                        <Mail size={16} />
                        {c.email ? (
                          <a href={`mailto:${c.email}`}>{c.email}</a>
                        ) : (
                          <span>No public recruiting email found</span>
                        )}
                      </div>
                      {safeLink(c.careerUrl) ? (
                        <a
                          className="button secondary"
                          href={safeLink(c.careerUrl)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Visit official careers <ArrowUpRight size={15} />
                        </a>
                      ) : (
                        <div className="sample-label">
                          Official career link unavailable
                        </div>
                      )}
                      {c.checkedAt && (
                        <small>Source checked {date(c.checkedAt)}</small>
                      )}
                      {isStaff && live.connections.some((item) => item.id === "happenstance" && item.state === "Configured") && (
                        <button className="text-button" disabled={busy} onClick={() => referrals(null, c)}>
                          Find recruiter connections
                        </button>
                      )}
                    </article>
                  ))}
                </div>
              ) : (
                <Empty
                  icon={Building2}
                  title="No company contacts available yet."
                  text={
                    isStaff
                      ? "An approved employer search saves the careers page and any published recruiting contact."
                      : "Published recruiting contacts and verified career pages will appear here."
                  }
                  action={isStaff ? "Set up company sources" : undefined}
                  onAction={() => navigate("connections")}
                />
              )}
            </>
          )}
          {isStaff && page === "runs" && (
            <AgentReport
              api={api}
              onReview={(group = "unsure") => {
                setReviewFilter("leads");
                setLeadGroup(group);
                navigate("review");
              }}
              details={
                <>
                <div className="notice">
                  <Radio size={19} />
                  <div>
                    <b>Every source gets a visible outcome.</b>
                    <p>
                      Scheduled scans run in the background. Manual scans resume
                      from their saved checkpoint. A blocked source is reported
                      as incomplete coverage.
                    </p>
                  </div>
                </div>
                {data.coverage?.length > 0 && (
                  <section className="run-panel">
                    <h2>Discovery and verification by role</h2>
                    {data.coverage.map((row) => (
                      <div className="run-event" key={row.track}>
                        <div>
                          <b>{row.track}</b>
                          <p>{row.leads} leads · {row.matched} checked against an official posting · {row.held} in review · {row.rejected} rejected</p>
                        </div>
                        <span>{row.verified} with current verification</span>
                      </div>
                    ))}
                  </section>
                )}
                {data.runs.length ? (
                  <div className="run-list">
                    {data.runs.map((r) => (
                      <section className="run-panel" key={r.id}>
                        <div className="section-heading">
                          <div>
                            <h2>{"Fresher discovery search"}</h2>
                            <small className="muted">
                              {date(r.createdAt)} · {r.step} of {r.total} source
                              steps
                            </small>
                          </div>
                          <span
                            className={`badge ${r.status === "completed" ? "green" : "amber"}`}
                          >
                            {r.status}
                          </span>
                        </div>
                        <div className="progress-bar">
                          <span
                            style={{
                              width: `${(r.step / r.total) * 100}%`,
                            }}
                          />
                        </div>
                        {r.events.map((e, i) => (
                          <div className="run-event" key={i}>
                            {e.status === "error" || e.status === "retrying" ? (
                              <AlertCircle className="amber-text" size={20} />
                            ) : (
                              <CheckCircle2 size={20} />
                            )}
                            <div>
                              <b>{e.label}</b>
                              <p>{e.message}</p>
                              {e.failures?.length > 0 && (
                                <details>
                                  <summary>Pages requiring attention</summary>
                                  <ul>
                                    {e.failures.map((failure) => (
                                      <li key={failure.url}>
                                        {safeLink(failure.url) ? (
                                          <a href={safeLink(failure.url)} target="_blank" rel="noreferrer">
                                            {failure.url}
                                          </a>
                                        ) : "Source page"}
                                        {" · "}{failure.reason}
                                      </li>
                                    ))}
                                  </ul>
                                </details>
                              )}
                            </div>
                            {e.count > 0 && <span>{e.count} leads</span>}
                          </div>
                        ))}
                        {r.status === "running" && (
                          <div className="run-event">
                            <Loader2 className="spin" size={19} />
                            <b>Checking the next source…</b>
                          </div>
                        )}
                      </section>
                    ))}
                  </div>
                ) : (
                  <Empty
                    icon={Radio}
                    title="Your agent’s work, made visible."
                    text="Start a search to see which sources were checked, what was found and what needs a closer look."
                    action={"Run new search"}
                    onAction={startSearch}
                  />
                )}
                </>
              }
            />
          )}
          <footer>
            <span className="footer-brand">1st-role.</span>
            <span>Built for first steps. Backed by evidence.</span>
            <button onClick={() => setModal("help")}>
              About this workspace <ArrowUpRight size={12} />
            </button>
          </footer>
        </main>
      </div>
      {toast && (
        <div className="toast" role="status">
          <CheckCircle2 size={18} />
          <span>{toast}</span>
          <button
            className="icon-button"
            aria-label="Dismiss notification"
            onClick={() => setToast("")}
          >
            <X size={16} />
          </button>
        </div>
      )}
      {visibleSelection && (
        <div className="overlay" onClick={() => setSelected(null)}>
          <section
            className="drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="job-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="drawer-top">
              <span>{"VERIFICATION RECORD"}</span>
              <button
                className="icon-button"
                aria-label="Close job details"
                onClick={() => setSelected(null)}
              >
                <X size={21} />
              </button>
            </div>
            <div className={`company-logo ${selected.color || "mint"}`}>
              {selected.company[0]}
            </div>
            <h2 id="job-title">{selected.title}</h2>
            <p className="drawer-company">
              {selected.company} <span>·</span> {selected.location}
            </p>
            <div className="drawer-tags">
              <span
                className={`badge ${selected.status === "verified" ? "green" : selected.status === "rejected" ? "red" : "amber"}`}
              >
                {selected.status === "verified"
                  ? "Verified fresher"
                  : selected.status === "rejected"
                    ? "Excluded"
                    : "Needs review"}
              </span>
              <span className="badge neutral">{selected.track}</span>
            </div>

            <div className="evidence-box">
              <div>
                <ShieldCheck size={20} />
                <h3>What the evidence says</h3>
              </div>
              {selected.quote && <blockquote>“{selected.quote}”</blockquote>}
              <p>{selected.reason}</p>
              <small>
                <Clock size={13} /> {"Last checked"} ·{" "}
                {date(selected.checkedAt)}
              </small>
            </div>
            {staffChecked(selected) ? (
            <div className="detail-section">
              <h3>Checked by the 1St-Role team</h3>
              {leadCheckItems.map(([key, label]) => (
                <div className="check-row" key={key}>
                  {selected.leadChecks?.[key] ? <CheckCircle2 size={17} style={{ color: "var(--green)" }} /> : <Clock size={17} />}
                  <div>
                    <span>{label}</span>
                  </div>
                </div>
              ))}
              <p className="muted" style={{ fontSize: 12 }}>
                Posted on {selected.source || "a job site"}, not on an official company
                careers system. Checked {selected.staffCheckedAt ? ago(selected.staffCheckedAt) : ""};
                each check lasts 7 days.
                {viaLinkedIn(selected) && safeLink(selected.companyCareersUrl) ? (
                  <> Students apply on LinkedIn: the company's own careers page (<a href={safeLink(selected.companyCareersUrl)}
                    target="_blank" rel="noreferrer">{new URL(selected.companyCareersUrl).hostname.replace(/^www\./, "")}</a>) sends
                    applicants there{selected.linkedinRouteCheck?.by === "agent" ? ", which the agent confirmed" : ", as the staff member confirmed"}.</>
                ) : safeLink(selected.companyApplyUrl) ? (
                  <> Students apply on <a href={safeLink(selected.companyApplyUrl)} target="_blank" rel="noreferrer">
                    {new URL(selected.companyApplyUrl).hostname.replace(/^www\./, "")}</a>.</>
                ) : " No company link yet, so students do not see it. Approve it again with the company's link."}
              </p>
            </div>
            ) : (
            <div className="detail-section">
              <h3>4-Step Verification Process</h3>
              {[
                [
                  "1. Source Discovery",
                  Boolean(selected.source || selected.discoveryUrl),
                  selected.source || "Discovered lead",
                ],
                [
                  "2. Official ATS / Careers Ownership",
                  Boolean(selected.official && selected.sourceLinked),
                  selected.provider ? `${selected.provider} verified` : "Awaiting official link",
                ],
                [
                  "3. Double-Check & Integrity Hash",
                  Boolean(selected.independentCheck),
                  selected.hash ? `SHA-256 ${selected.hash.slice(0, 12)}…` : "Pending recheck",
                ],
                [
                  "4. Fresher & India Policy Gate",
                  selected.status === "verified" || Boolean(selected.eligibleForApproval),
                  selected.status === "verified"
                    ? `Published (${selected.reviewedBy || "verified"})`
                    : selected.eligibleForApproval
                      ? "Eligible for publish"
                      : selected.fullTimeOnly
                        ? "Fresher checks passed; the page does not say full-time"
                        : selected.newCompany
                          ? "Every check passed; the company is new and needs one confirmation"
                          : "Held / Excluded",
                ],
              ].map(([label, ok, detail]) => (
                <div className="check-row" key={label}>
                  {ok ? <CheckCircle2 size={17} style={{ color: "var(--green)" }} /> : <Clock size={17} />}
                  <div>
                    <span>{label}</span>
                    <div className="muted" style={{ fontSize: 12 }}>{detail}</div>
                  </div>
                  <b className={`badge ${ok ? "green" : "amber"}`}>{ok ? "Passed" : "Pending"}</b>
                </div>
              ))}
            </div>
            )}
            {isStaff && selected.research && (
              <div className="detail-section">
                <h3>Agent research</h3>
                <p className="description" style={{ marginTop: 0 }}>
                  {selected.research.note}{" "}
                  <span className="muted">({ago(selected.research.checkedAt)})</span>
                </p>
                {selected.research.evidenceText && (
                  <blockquote className="research-quote">“{selected.research.evidenceText}”</blockquote>
                )}
                {safeLink(selected.research.evidenceUrl) && (
                  <a className="source-link" href={safeLink(selected.research.evidenceUrl)} target="_blank" rel="noreferrer">
                    <ExternalLink size={15} /> Page the agent read <ArrowUpRight size={15} />
                  </a>
                )}
              </div>
            )}
            <div className="detail-section">
              <h3>Skills & requirements</h3>
              <div className="small-tags">
                {selected.skills?.map((s) => (
                  <span key={s}>{s}</span>
                ))}
              </div>
              {selected.official && (
                <p className="description">
                  Applications open{" "}
                  {selected.openingDate ?? "date not published"} · Close{" "}
                  {selected.closingDate ?? "date not published"}
                </p>
              )}
              {isStaff && selected.signals?.length > 0 && (
                <ul aria-label="Listing checks">
                  {selected.signals.map((signal) => (
                    <li key={signal}>{signal}</li>
                  ))}
                </ul>
              )}
              <p className="description">{selected.description}</p>
            </div>
            {isStaff &&
              (safeLink(selected.officialUrl) ||
                safeLink(selected.discoveryUrl)) && (
                <a
                  className="source-link"
                  href={
                    safeLink(selected.officialUrl) ||
                    safeLink(selected.discoveryUrl)
                  }
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink size={15} />
                  {selected.officialUrl
                    ? "Read the official vacancy"
                    : "Read the discovery lead"}
                  <ArrowUpRight size={15} />
                </a>
              )}
            {isStaff && selected.status !== "verified" && !selected.official && selected.status !== "rejected" && (
              <div className="review-controls">
                <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
                  Open the job link above, confirm each point and give the company's own page:
                  the job's page on the company's website, or its careers page when the company
                  takes applications through LinkedIn. Students see this job marked "Checked by the
                  1St-Role team" for 7 days.
                </p>
                {linkedInLead(selected) && (
                  <fieldset className="lead-route">
                    <legend>Where students apply</legend>
                    <label>
                      <input type="radio" name="lead-route" checked={leadRoute === "company"} onChange={() => setLeadRoute("company")} />
                      The job is on the company's own website
                    </label>
                    <label>
                      <input type="radio" name="lead-route" checked={leadRoute === "linkedin"} onChange={() => setLeadRoute("linkedin")} />
                      The company takes applications through LinkedIn
                    </label>
                  </fieldset>
                )}
                {leadRoute === "linkedin" && linkedInLead(selected) ? (
                  <>
                    <label className="lead-track">
                      The company's own careers page that sends applicants to LinkedIn
                      <input
                        type="url"
                        inputMode="url"
                        placeholder="https://company.com/careers"
                        value={leadCareers}
                        onChange={(e) => setLeadCareers(e.target.value)}
                        aria-invalid={Boolean(leadCareers) && !companyPageLink(leadCareers)}
                      />
                      <small className="muted">
                        {leadCareers && !companyPageLink(leadCareers)
                          ? "Use the company's own page, not LinkedIn or another job site."
                          : "1St-Role opens this page and checks that it links to LinkedIn jobs. Students then get this LinkedIn job's link."}
                      </small>
                    </label>
                    <label>
                      <input type="checkbox" checked={leadLinkedinSeen} onChange={(e) => setLeadLinkedinSeen(e.target.checked)} />
                      I saw this page send applicants to LinkedIn (a LinkedIn jobs or "apply" link).
                    </label>
                  </>
                ) : (
                  <label className="lead-track">
                    Job link on the company's own website
                    <input
                      type="url"
                      inputMode="url"
                      placeholder="https://company.com/careers/..."
                      value={leadLink}
                      onChange={(e) => setLeadLink(e.target.value)}
                      aria-invalid={Boolean(leadLink) && !companyPageLink(leadLink)}
                    />
                    <small className="muted">
                      {leadLink && !companyPageLink(leadLink)
                        ? "Use the company's own page, not LinkedIn, Naukri or another job site."
                        : linkedInLead(selected)
                          ? "If the company's careers page sends applicants to LinkedIn instead, choose that above."
                          : "If the company has no page for this job, do not publish it."}
                    </small>
                  </label>
                )}
                <label className="lead-track">
                  Track
                  <select value={leadTrack} onChange={(e) => setLeadTrack(e.target.value)}>
                    <option value="">Choose a track</option>
                    {tracks.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </label>
                {leadCheckItems.map(([key, label]) => (
                  <label key={key}>
                    <input
                      type="checkbox"
                      checked={leadChecks[key] === true}
                      onChange={(e) => setLeadChecks((c) => ({ ...c, [key]: e.target.checked }))}
                    />
                    {label}
                  </label>
                ))}
                <div>
                  <button
                    className="button primary"
                    disabled={busy || !leadTrack || !leadCheckItems.every(([key]) => leadChecks[key]) ||
                      (leadRoute === "linkedin" && linkedInLead(selected)
                        ? !companyPageLink(leadCareers) || !leadLinkedinSeen : !companyPageLink(leadLink))}
                    onClick={() => leadAction(selected, "approve-lead")}
                  >
                    Publish as checked by the 1St-Role team
                  </button>
                </div>
              </div>
            )}
            {isStaff && selected.status !== "verified" && selected.official && (
              <div className="review-controls">
                {selected.fullTimeOnly && (
                  <>
                    <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
                      Every check passed, including fresher eligibility, but the company's page never
                      says "full-time". Open the vacancy and publish only if it is a regular full-time job.
                      If the page changes, your confirmation lapses and the job is held again.
                    </p>
                    <label>
                      <input
                        type="checkbox"
                        checked={fullTimeOk}
                        onChange={(e) => setFullTimeOk(e.target.checked)}
                      />
                      I opened the vacancy: it is a full-time job, not an internship, apprenticeship,
                      contract, freelance or part-time role.
                    </label>
                  </>
                )}
                {selected.newCompany && (
                  <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
                    Every check passed. 1St-Role found this company by itself, so nobody has yet
                    confirmed that it is a real employer. Open the company's website and publish only
                    if it is the hiring company's own site, not a job site, a staffing firm or a
                    training institute. Publishing also confirms the company: its later jobs will
                    publish by themselves.
                  </p>
                )}
                <label>
                  <input
                    type="checkbox"
                    checked={reviewed}
                    onChange={(e) => setReviewed(e.target.checked)}
                  />
                  I have read the complete official requirements, including
                  experience, location, degree and batch restrictions.
                </label>
                <div>
                  <button
                    className="button secondary"
                    disabled={busy}
                    onClick={() => recheck(selected)}
                  >
                    Recheck official source
                  </button>
                  <button
                    className="button primary"
                    disabled={!reviewed || busy || (selected.fullTimeOnly && !fullTimeOk)}
                    onClick={() => recheck(selected, true)}
                  >
                    Review & publish
                  </button>
                </div>
              </div>
            )}
            {selected.status === "verified" && (
              <div className="drawer-actions">
                <button
                  className="button secondary"
                  onClick={() => save(selected)}
                >
                  <Bookmark
                    size={16}
                    fill={
                      data.saved.includes(selected.id) ? "currentColor" : "none"
                    }
                  />
                  {data.saved.includes(selected.id) ? "Saved" : "Save job"}
                </button>
                {applyLink(selected) && (
                  <a
                    className="button primary"
                    href={applyLink(selected)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <ExternalLink size={16} />{" "}
                    Apply on {applySiteName(selected)}
                  </a>
                )}
                {isStaff && staffChecked(selected) && (
                  <button
                    className="button secondary"
                    disabled={busy}
                    onClick={() => leadAction(selected, "withdraw")}
                  >
                    Withdraw (job closed)
                  </button>
                )}
                {isStaff && (
                  <button
                    className="button secondary"
                    disabled={busy}
                    onClick={() => referrals(selected)}
                  >
                    <Users size={16} /> Find a referral
                  </button>
                )}
                {isStudent && !selectedReferral && (
                  <button
                    className="button secondary"
                    disabled={busy}
                    onClick={() => studentPeople(selected)}
                  >
                    <Users size={16} /> People in this field at {selected.company}
                  </button>
                )}
              </div>
            )}
            {selectedReferral && (
              <div className="detail-section">
                <h3>People in this field at {selectedReferral.company}</h3>
                {selectedReferral.status === "completed" ? (
                  <People data={selectedReferral} />
                ) : selectedReferral.status === "error" ? (
                  <p className="muted">{selectedReferral.message || "The lookup could not finish."}</p>
                ) : (
                  <p className="muted">
                    Still looking.{" "}
                    <button
                      type="button"
                      className="text-button"
                      disabled={busy}
                      onClick={() => refreshReferral(selectedReferral.id)}
                    >
                      Refresh
                    </button>
                  </p>
                )}
                <p className="muted" style={{ fontSize: 12.5 }}>
                  Before you contact anyone: read their profile first, send one short, polite
                  message that mentions this job, and do not ask for a referral in your first
                  message. 1St-Role never shares email addresses or phone numbers.
                </p>
              </div>
            )}
          </section>
        </div>
      )}
      {isStudent && modal === "preferences" && (
        <div className="overlay centered" onClick={() => setModal(null)}>
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="preferences-title"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              className="icon-button modal-close"
              aria-label="Close preferences"
              onClick={() => setModal(null)}
            >
              <X size={20} />
            </button>
            <h2 id="preferences-title">Job preferences</h2>
            <p>Choose which verified jobs you want to see first.</p>
            <form className="preferences-form" onSubmit={savePreferences}>
              <label>
                Role
                <select
                  value={preferenceDraft.track ?? ""}
                  onChange={(event) =>
                    setPreferenceDraft({
                      ...preferenceDraft,
                      track: event.target.value || null,
                    })
                  }
                >
                  <option value="">All roles</option>
                  {tracks.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
              <label>
                City or state
                <input
                  value={preferenceDraft.location}
                  maxLength={80}
                  placeholder="All India"
                  onChange={(event) =>
                    setPreferenceDraft({
                      ...preferenceDraft,
                      location: event.target.value,
                    })
                  }
                />
              </label>
              <label className="preference-toggle">
                <input
                  type="checkbox"
                  checked={preferenceDraft.remote}
                  onChange={(event) =>
                    setPreferenceDraft({
                      ...preferenceDraft,
                      remote: event.target.checked,
                    })
                  }
                />
                Include remote roles open to applicants in India
              </label>
              <button
                className="button primary"
                type="submit"
                disabled={savingPreferences}
              >
                {savingPreferences ? "Saving…" : "Save preferences"}
              </button>
            </form>
          </section>
        </div>
      )}
      {modal && modal !== "preferences" && (
        <div className="overlay centered" onClick={() => setModal(null)}>
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="icon-button modal-close"
              aria-label="Close dialog"
              onClick={() => setModal(null)}
            >
              <X size={20} />
            </button>
            <span className="modal-icon">
              {modal === "happenstance" ? (
                <Users />
              ) : modal === "setup" ? (
                <Plug />
              ) : (
                <ShieldCheck />
              )}
            </span>
            <h2 id="modal-title">
              {modal === "policy"
                ? "Fresher means zero required experience."
                : modal === "setup"
                  ? "Connect the live search workspace."
                  : modal === "happenstance"
                    ? "Make your network part of the search."
                    : "A better first step, with evidence."}
            </h2>
            {modal === "policy" ? (
              <>
                <p>
                  Before a job appears in the student feed, it must pass all of
                  these checks.
                </p>
                <ol className="modal-list">
                  <li>
                    The exact active vacancy is on an official employer page or
                    an employer-linked ATS.
                  </li>
                  <li>
                    The full requirements explicitly accept freshers or require
                    no experience.
                  </li>
                  <li>
                    No positive minimum, mixed range or unresolved experience
                    condition remains.
                  </li>
                  <li>
                    A second source check and staff review confirm the evidence.
                  </li>
                  <li>The official evidence is less than 24 hours old.</li>
                </ol>
                <div className="notice compact">
                  “Junior”, “graduate” and “entry level” are never sufficient on
                  their own. A vacancy can change after checking; always read
                  the application page.
                </div>
              </>
            ) : modal === "setup" ? (
              <>
                <p>
                  The website and its storage are ready. An administrator must
                  configure these server settings to enable live discovery.
                </p>
                <div className="setup-item">
                  <b>1. Public search discovery</b>
                  <p>
                    Add <code>BRAVE_SEARCH_API_KEY</code> to discover indexed
                    leads across LinkedIn, Naukri and other sites.
                  </p>
                  <a
                    href="https://api-dashboard.search.brave.com/"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Brave Search API <ArrowUpRight size={13} />
                  </a>
                </div>
                <div className="setup-item">
                  <b>2. Approved company sources</b>
                  <p>
                    Set <code>COMPANY_SOURCES</code> to the approved employer
                    name, careers URL, Greenhouse or Lever provider and board
                    ID. The careers page must link to that exact board.
                  </p>
                </div>
                <div className="setup-item">
                  <b>3. Run, review, publish</b>
                  <p>
                    Run a live search, open Verification review and recheck
                    official evidence. Only eligible records can be approved.
                  </p>
                </div>
                <p className="muted">
                  Credentials belong in the server’s secret settings. Never
                  paste keys into a job description or the frontend.
                </p>
              </>
            ) : modal === "happenstance" ? (
              <>
                <p>
                  Happenstance helps research people at a company using an
                  authorized account. No emails or connection requests are sent
                  by 1St-Role.
                </p>
                <ol className="modal-list">
                  <li>Connect the intended account in Happenstance.</li>
                  <li>
                    Configure <code>HAPPENSTANCE_API_KEY</code> in the server’s
                    secret settings.
                  </li>
                  <li>
                    Set <code>HAPPENSTANCE_DAILY_LIMIT</code> to an approved
                    request budget. Provider credits may be used.
                  </li>
                  <li>Open a verified job and select “Find a referral”.</li>
                </ol>
                <a
                  className="button primary"
                  href="https://happenstance.ai/chat"
                  target="_blank"
                  rel="noreferrer"
                >
                  Open Happenstance <ArrowUpRight size={15} />
                </a>
                <p className="muted">
                  Profile links and introduction paths must come from provider
                  evidence. We never invent mutual connections.
                </p>
              </>
            ) : (
              <>
                <p>
                  1St-Role finds and checks fresher IT openings (Java, Python, .NET,
                  web, testing and data) across India.
                </p>
                <ol className="modal-list">
                  <li>
                    <b>Discover:</b> gather leads from configured job sources.
                  </li>
                  <li>
                    <b>Verify:</b> check the exact official vacancy and complete
                    requirements.
                  </li>
                  <li>
                    <b>Review:</b> keep uncertain or experienced jobs out of the
                    student feed.
                  </li>
                  <li>
                    <b>Connect:</b> research relevant professionals or save
                    official company contact sources.
                  </li>
                </ol>
                <p>
                  {
                    "Find openings confirmed by 1St-Role and apply through the employer's website."
                  }
                </p>
              </>
            )}
            <button
              className="button secondary modal-done"
              onClick={() => setModal(null)}
            >
              Got it <Check size={15} />
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
function Stat({ label, value, icon: Icon, note, color = "", onClick }) {
  return (
    <div
      className={`stat-card ${onClick ? "clickable" : ""}`}
      onClick={onClick}
      {...(onClick
        ? {
            role: "button",
            tabIndex: 0,
            onKeyDown: (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onClick();
              }
            },
          }
        : {})}
    >
      <div>
        <span>{label}</span>
        <Icon className={color} size={18} />
      </div>
      <strong>{String(value).padStart(2, "0")}</strong>
      <small>
        {note}
        {onClick && <ArrowUpRight size={12} />}
      </small>
    </div>
  );
}
function JobCard({ job, saved, applied, userSkills = [], onSave, onApply, onOpen }) {
  const Icon = icons[job.track] || Briefcase;
  const jobSkills = job.skills || [];
  const matchedSkills = jobSkills.filter((s) =>
    userSkills.some((u) => u.toLowerCase() === s.toLowerCase()),
  );
  const applyHref = applyLink(job);
  return (
    <article className="job-card">
      <div className="job-top">
        <div className={`company-logo ${job.color || "mint"}`}>
          {job.initial || job.company[0]}
        </div>
        <div>
          <b>{job.company}</b>
          <span>{job.track} · {job.source || "Official"}</span>
        </div>
        <button
          className={`bookmark-button ${saved ? "saved" : ""}`}
          aria-label={saved ? `Unsave ${job.title}` : `Save ${job.title}`}
          aria-pressed={saved}
          onClick={onSave}
        >
          <Bookmark size={18} fill={saved ? "currentColor" : "none"} />
        </button>
      </div>
      <button className="job-title" onClick={onOpen}>
        <h3>{job.title}</h3>
      </button>
      <div className="job-location">
        <MapPin size={14} />
        {job.location}
      </div>
      {job.quote && !staffChecked(job) && (
        <p className="job-evidence" title={job.quote}>
          “{job.quote}”
        </p>
      )}
      <div className="job-meta">
        <span>
          <Briefcase size={13} />
          Full-time · {experienceLabel(job)}
        </span>
        <i />
        {job.closingDate ? `Apply by ${job.closingDate}` : job.postedDate ? `Posted ${job.postedDate}` : job.mode || "India eligible"}
      </div>
      <div className="skills">
        {jobSkills.slice(0, 4).map((s) => {
          const isMatch = userSkills.some((u) => u.toLowerCase() === s.toLowerCase());
          return (
            <span key={s} style={isMatch ? { background: "#dcfce7", color: "#166534", fontWeight: 600 } : undefined}>
              {s}
            </span>
          );
        })}
        {matchedSkills.length > 0 && (
          <span style={{ background: "#ecfdf5", color: "#065f46" }}>
            {matchedSkills.length}/{jobSkills.length} match
          </span>
        )}
      </div>
      <div className={`verified-strip${staffChecked(job) ? " team-checked" : ""}`}>
        <ShieldCheck size={14} />
        <b>{staffChecked(job) ? "Checked by the 1St-Role team" : "Verified on company site"}</b>
        <span>
          {applied
            ? "Applied"
            : staffChecked(job)
              ? `Posted on ${job.source || "a job site"}`
              : hostOf(job.officialUrl)
                ? `Checked on ${hostOf(job.officialUrl)}`
                : "Official source checked"}
        </span>
      </div>
      <div className="job-bottom">
        <span>
          <Clock size={12} />
          {ago(job.checkedAt)}
        </span>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {onApply && (
            <button
              type="button"
              className="text-button"
              onClick={onApply}
            >
              {applied ? "Applied ✓" : "Mark applied"}
            </button>
          )}
          {applyHref && (
            <a
              className="text-button"
              href={applyHref}
              target="_blank"
              rel="noreferrer"
            >
              Apply <ExternalLink size={13} />
            </a>
          )}
          <button onClick={onOpen}>
            Details <ArrowUpRight size={15} />
          </button>
        </div>
      </div>
    </article>
  );
}
function Empty({ icon: Icon, title, text, action, onAction }) {
  return (
    <div className="empty">
      <span>
        <Icon size={29} />
      </span>
      <h2>{title}</h2>
      <p>{text}</p>
      {action && (
        <button className="button secondary" onClick={onAction}>
          {action}
          <ArrowRight size={15} />
        </button>
      )}
    </div>
  );
}
function People({ data }) {
  const people = Array.isArray(data?.people) ? data.people : [];
  return (
    <div>
      {people.length ? (
        people.map((p, i) => {
          const profile = safeLink(p.linkedin_url),
            provider = safeLink(p.happenstance_url);
          return (
            <div className="person-row" key={p.person_id || i}>
              <Users size={20} />
              <div>
                <b>{p.name || "Provider result"}</b>
                <p>
                  {p.headline ||
                    [p.current_title, p.current_company]
                      .filter(Boolean)
                      .join(" · ") ||
                    "Review the source for current affiliation."}
                </p>
                <span className="badge neutral">
                  {p.relationship?.you_know_them
                    ? "Known connection in the connected account"
                    : "No direct connection confirmed"}
                </span>
                {p.rationale_markdown && <p>{p.rationale_markdown}</p>}
                <div className="person-links">
                  {profile && (
                    <a href={profile} target="_blank" rel="noreferrer">
                      LinkedIn profile <ArrowUpRight size={13} />
                    </a>
                  )}
                  {provider && (
                    <a href={provider} target="_blank" rel="noreferrer">
                      View network evidence <ArrowUpRight size={13} />
                    </a>
                  )}
                </div>
                {p.mutuals?.length > 0 && (
                  <p>
                    {p.mutuals.length} possible introduction{" "}
                    {p.mutuals.length === 1 ? "path" : "paths"} returned. Review
                    the people and supporting evidence in Happenstance before
                    requesting an introduction.
                  </p>
                )}
                {p.links?.filter((l) => safeLink(l.url)).length > 0 && (
                  <details>
                    <summary>Supporting sources</summary>
                    {p.links
                      .filter((l) => safeLink(l.url))
                      .map((l, j) => (
                        <p key={j}>
                          <a
                            href={safeLink(l.url)}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {l.title || l.label || new URL(l.url).hostname}
                            <ArrowUpRight size={13} />
                          </a>
                        </p>
                      ))}
                  </details>
                )}
              </div>
            </div>
          );
        })
      ) : (
        <p>No supported people were returned for this search.</p>
      )}
      {data?.has_more && (
        <p className="muted">
          Showing the first provider page. More results may be available in
          Happenstance.
        </p>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
