export const STAGES = [
  ["saved", "Saved"],
  ["applied", "Applied"],
  ["interview", "Interview"],
  ["offer", "Offer"],
  ["rejected", "Not selected"],
];
export const stageLabel = Object.fromEntries(STAGES);

// Data Science and Data Analyst are the owner's main priority, so students see them first.
export const TRACKS = ["Data Science", "Data Analyst", "Java Developer", "Python Developer", "Software Engineer",
  ".NET Developer", "Web Developer", "Software Tester"];

// Same rule as trackFits in server/policy.mjs: developer students also see
// general software roles.
const DEVELOPER_TRACKS = ["Java Developer", "Python Developer", ".NET Developer", "Web Developer"];
export function trackFits(jobTrack, preferredTrack) {
  if (!preferredTrack) return true;
  return jobTrack === preferredTrack ||
    (jobTrack === "Software Engineer" && DEVELOPER_TRACKS.includes(preferredTrack));
}

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function safeLink(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

export function ago(time) {
  if (!time) return "";
  const minutes = Math.floor((Date.now() - time) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

export const staffChecked = (job) => job.reviewTier === "staff-checked";
// A LinkedIn job page: https://www.linkedin.com/jobs/view/123/
const linkedInJob = (url) => {
  const link = safeLink(url);
  return Boolean(link) && /^(?:www\.)?linkedin\.com$/i.test(new URL(link).hostname) && /^\/jobs\/view\/\d+\/?$/.test(new URL(link).pathname);
};
// True when the company's own careers page sends applicants to LinkedIn.
export const viaLinkedIn = (job) => staffChecked(job) && job.applyRoute === "linkedin" && linkedInJob(job.discoveryUrl);
// Same rule as studentApplyUrl in server/policy.mjs: the employer's own page, or for
// a job checked by staff the company's link (LinkedIn only when the company's own
// careers page sends applicants there).
export const applyLink = (job) => safeLink(job.officialUrl) ||
  (!staffChecked(job) ? null : job.applyRoute === "linkedin" ? (viaLinkedIn(job) ? safeLink(job.discoveryUrl) : null)
    : safeLink(job.companyApplyUrl));
export const applySiteName = (job) => viaLinkedIn(job) ? "LinkedIn" : hostOf(applyLink(job)) || "the employer's site";
// "0–2 years" and "0–3 years" jobs take freshers too; they are shown in their own
// section, each marked with its range.
export const wider = (job) => job.experienceBand === "0-2" || job.experienceBand === "0-3";
export const experienceLabel = (job) =>
  job.experienceBand === "0-3" ? "Freshers can apply · 0–3 yrs"
    : wider(job) ? "Freshers can apply · 0–2 yrs"
    : staffChecked(job) || /\b0\s*(?:[-–—]|to)\s*1\b/.test(job.quote || "") ? "Fresher · 0–1 yrs" : "Fresher";
export const isRemote = (job) => /\bremote\b/i.test(`${job.location || ""} ${job.mode || ""}`);

export function matchesProfile(job, prefs = {}) {
  if (!trackFits(job.track, prefs.track)) return false;
  const location = String(job.location || "").toLowerCase();
  if (isRemote(job)) return Boolean(prefs.remote) && job.indiaEligible === true;
  return !prefs.location || location.includes(String(prefs.location).toLowerCase());
}

// Share of the job's listed skills that the student has, or null when the job lists none.
export function skillMatch(job, prefs = {}) {
  const jobSkills = (job.skills || []).map((skill) => skill.toLowerCase());
  if (!jobSkills.length || !(prefs.skills || []).length) return null;
  const mine = new Set(prefs.skills.map((skill) => skill.toLowerCase()));
  return Math.round((jobSkills.filter((skill) => mine.has(skill)).length / jobSkills.length) * 100);
}

// Higher is a better fit: track, then city or remote, then skills, then freshness.
export function fitScore(job, prefs = {}) {
  let score = 0;
  if (prefs.track && job.track === prefs.track) score += 50;
  else if (prefs.track && trackFits(job.track, prefs.track)) score += 35;
  if (matchesProfile(job, { ...prefs, track: null })) score += 25;
  score += (skillMatch(job, prefs) || 0) / 5;
  score += Math.max(0, 7 - (Date.now() - postedAt(job)) / 86400000);
  return score;
}

export function profileCompleteness(prefs = {}, resume) {
  const parts = [
    Boolean(prefs.track),
    Boolean(prefs.location) || prefs.remote,
    Boolean(prefs.degree && prefs.college),
    Boolean(prefs.graduationYear),
    (prefs.skills || []).length >= 3,
    (prefs.projects || []).length > 0,
    Boolean(resume),
  ];
  return Math.round((parts.filter(Boolean).length / parts.length) * 100);
}

// When the employer posted the job; when it gives no date, when 1St-Role first found it.
export function postedAt(job) {
  const posted = Date.parse(String(job.postedDate || "").slice(0, 10));
  return Number.isFinite(posted) ? posted : job.foundAt || job.staffCheckedAt || job.checkedAt;
}
export function postedLabel(job) {
  const day = (ms) => new Date(ms).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
  const posted = Date.parse(String(job.postedDate || "").slice(0, 10));
  if (Number.isFinite(posted)) return `Posted ${day(posted)}`;
  return `Found ${day(postedAt(job))} · posting date not given`;
}
