export const POLICY_VERSION = "strict-fresher-2";
export const MAX_AGE = 24 * 60 * 60 * 1000;
export const TRACKS = [
  "Java Developer",
  "Python Developer",
  "Data Science",
  "Data Analyst",
];
export function plain(html = "") {
  return String(html)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;|&#34;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    // Numeric codes such as "5&#43; years" (5+ years) must read as the character.
    .replace(/&#(\d{1,7});/g, (code, n) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(Number(n)) : code))
    .replace(/&#x([0-9a-f]{1,6});/gi, (code, n) => (parseInt(n, 16) > 0 && parseInt(n, 16) <= 0x10ffff
      ? String.fromCodePoint(parseInt(n, 16)) : code))
    .replace(/\s+/g, " ")
    .trim();
}
// Titles that mention a track but are not engineering or analysis jobs.
const notTrackWork =
  /\b(?:recruit\w*|talent acquisition|trainer|instructor|faculty|teacher|tutor|mentor|writer|content|evangelist|advocate)\b/;
const notDeveloperWork =
  /\b(?:sales|marketing|support|customer success|business development|operations|ops)\b/;
export function roleFor(title, description = "") {
  const s = title.toLowerCase(),
    d = description.toLowerCase();
  if (notTrackWork.test(s)) return null;
  if (/data\s*(scientist|science)|machine learning/.test(s))
    return "Data Science";
  if (/data\s*analyst|business intelligence|analytics analyst/.test(s))
    return "Data Analyst";
  if (notDeveloperWork.test(s)) return null;
  if (/\bpython\b/.test(s) && /developer|engineer|fresher|trainee|associate|graduate/.test(s))
    return "Python Developer";
  if (/\bjava\b/.test(s) && /developer|engineer|fresher|trainee|associate|graduate/.test(s))
    return "Java Developer";
  if (/software|backend|back.end|graduate\s+engineer|associate\s+engineer/.test(s) && /developer|engineer|trainee/.test(s)) {
    if (/\bjava\b/.test(d)) return "Java Developer";
    if (/\bpython\b/.test(d)) return "Python Developer";
  }
  return null;
}
// Each phrase must state fresher eligibility on its own. Bare mentions such as
// "new graduates" or "for freshers" also appear in senior and negated text.
const zero =
  /\b(?:freshers?\s+(?:are\s+)?(?:welcome|eligible|can apply|may apply)|(?:open to|ideal for|suitable for)\s+(?:freshers?|(?:fresh|recent|new)\s+graduates?)|fresher\s+candidates?|experience\s*:\s*freshers?(?!\s*(?:\/|or\b|and\b))\b|(?:looking for|seeking|hiring)\s+(?:[\w-]+\s+){0,6}(?:freshers|(?:fresh|recent)\s+graduates?)(?:\s+to join)?|if you are a recent graduate or in your final year|graduate\s+(?:engineer\s+)?trainee|campus\s+(?:hire|hiring|drive|placement)|off[- ]campus\s+(?:hiring|drive)|202[4-7]\s*(?:batch|pass[- ]?outs?|graduates)|no\s+(?:prior\s+|professional\s+|work\s+)?experience\s+(?:is\s+)?(?:required|necessary|needed|mandatory)|zero\s+(?:years?\s+(?:of\s+)?)?(?:professional\s+|work\s+)?experience|0\s*(?:years?|yrs?)(?:\s+of)?\s*(?:(?:professional|work|industry)\s+)?experience|0\s*(?:[-–—]|to)\s*1\s*(?:years?|yrs?))\b/i;
// Accept unambiguous calendar dates from official listing text only.
export function postingDates(description) {
  function extract(label) {
    const values = Array.from(description.matchAll(
      new RegExp(label + String.raw`\s*:?\s*(\d{4}-\d{2}-\d{2})(?![\dT])`, "gi"),
    ), (match) => match[1]);
    if (!values.length) return { value: null, conflict: false };
    const value = values[0];
    const timestamp = Date.parse(value);
    const valid = Number.isFinite(timestamp) &&
      new Date(timestamp).toISOString().slice(0, 10) === value;
    const conflict = !valid || values.some((candidate) => candidate !== value);
    return { value: conflict ? null : value, conflict };
  }

  const opening = extract(String.raw`\b(?:applications open(?: on)?|opening date)`);
  const posted = extract(String.raw`\b(?:posted on|posting date|date posted)`);
  const closing = extract(String.raw`\b(?:apply by|application deadline|closing date|applications close(?: on)?)`);
  return {
    postedDate: posted.value,
    openingDate: opening.value,
    closingDate: closing.value,
    dateConflict: posted.conflict || opening.conflict || closing.conflict ||
      Boolean(opening.value && closing.value && opening.value > closing.value),
  };
}

// "0–1 years" is the usual Indian way to say freshers can apply. Wider ranges
// such as 0–2 years stay held.
const zeroToOne = /\b0\s*(?:[-–—]|to)\s*1\s*(?:years?|yrs?)\b/gi;
// Fail closed on ranges, contradictory clauses, written numbers and months.
// Human review cannot override these rules.
export function experienceConflict(text) {
  const t = text.replace(zeroToOne, " zerotoone ");
  const numeric =
    /\b(?:[1-9]\d*(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|several|many|multiple)\s*(?:\+|-?\s*plus|[-–—]\s*\d+|or more)?\s*(?:years?|yrs?|months?)\b.{0,65}\b(?:experience|work|professional|industry|building|developing|working)\b|\bexperience\b.{0,35}\b(?:[1-9]\d*|one|two|three|four|five)\s*\+?\s*(?:years?|yrs?|months?)\b|\b0\s*\+\s*(?:years?|yrs?)|\b0\s*[-–—to]+\s*[1-9]\d*\s*(?:years?|yrs?|months?)|\b(?:past|last)\s+decade\b|\b(?:not\s+(?:[\w-]+\s+){0,3}(?:freshers?|(?:fresh|recent|new)\s+graduates?)|no\s+freshers|freshers?\s+(?:candidates?\s+)?(?:are\s+|need\s+|should\s+|will\s+)?(?:not|need not|cannot|can't)|campus\s+(?:hire|hiring|drive|placement)s?\s+(?:is|are)\s+not|lateral\s+(?:hires?|hiring|candidates)\s+only|experienced\s+(?:candidates|professionals|hires)\s+only)\b/gi;
  if (numeric.test(t))
    return "Experience requirements or a mixed range need review; hidden from students.";
  const experienceText = t.replace(
    /\bno\s+(?:prior\s+|professional\s+|work\s+)?experience\s+(?:is\s+)?(?:required|necessary)\b/gi,
    "",
  );
  if (
    /\b(?:must|required|mandatory)\b.{0,50}\b(?:prior|previous|professional|industry|commercial|hands.on|internship)\s+experience\b|\b(?:prior|previous|professional|industry|commercial|internship)\s+experience\b.{0,40}\b(?:must|required|mandatory)\b/i.test(
      experienceText,
    )
  )
    return "A mandatory experience condition may conflict with fresher eligibility.";
  return null;
}

// Titles worth a staff check: IT work in or near the four tracks, never
// mechanical, sales or hardware roles that share words like "engineer".
const itTitle =
  /\b(?:software|developer|programmer|sde|backend|back-end|full.?stack|python|java|data|analyst|analytics|machine learning|ml|ai|scientist|business intelligence|bi|sql|trainee|graduate engineer|associate engineer)\b/i;
const notItTitle =
  /\b(?:mechanical|civil|electrical|hvac|chassis|structural|automotive|piping|plumbing|cad|catia|solidworks|manufacturing|production|maintenance|site engineer|sales|account executive|marketing|clearance|handler|animator|artist|game|gpu|hardware|vlsi|rtl|emulation|embedded|firmware|asic|analog|rf|teacher|trainer|recruit\w*)\b/i;
export function outsideTracks(title = "") {
  return !itTitle.test(title) || notItTitle.test(title);
}

export const indiaPlace =
  /\b(?:india|bengaluru|bangalore|mumbai|pune|hyderabad|chennai|gurgaon|gurugram|noida|delhi|ncr|kolkata|ahmedabad|jaipur|kochi|cochin|indore|chandigarh|mohali|coimbatore|nagpur|nashik|aurangabad|thane|mysore|mysuru|bhubaneswar|lucknow|vadodara|surat|trivandrum|thiruvananthapuram|visakhapatnam|vizag|bhopal|goa|maharashtra|karnataka|telangana|tamil nadu|kerala|gujarat|haryana|uttar pradesh|west bengal|rajasthan|madhya pradesh|andhra pradesh|odisha|punjab|parbhani|nanded|latur|solapur|kolhapur)\b/i;
// Mid-level and senior markers in a title: "Staff", "Engineer II", "Development Engineer 3".
const experiencedTitle =
  /\b(?:senior|sr\.?|lead|principal|manager|staff|architect|director|head|vp)\b|\b(?:engineer|developer|analyst|scientist|sde)\s*(?:ii|iii|iv|[2-9])\b/i;
// Search results for fresher keywords are often guides, salary pages and listicles.
const articleTitle =
  /\b(?:how to|salary|salaries|resume|cv format|interview questions|roadmap|guide|tips|training|course|certification|learning path|career path|become an?|what is|syllabus|companies hiring|top|vacancies|jobs\s+(?:in|for)|fresher jobs|skills (?:do|you)|^(?:what|which|why|where)|\d+\+?\s+(?:\w+\s+){0,3}jobs)\b|\?/i;
// A range above "0–1 years" written into the title, e.g. "0 to 2 years of experience".
const experienceInTitle = /\b(?:0\s*(?:[-–—]|to)\s*(?:[2-9]|1\d)|[1-9]\d*\s*\+?\s*(?:[-–—]|to)?\s*\d*)\s*(?:years?|yrs?)\b/i;
// Why a lead from a job alert or web search should not reach the staff queue.
export function leadExclusion({ title = "", location = "" } = {}) {
  if (experiencedTitle.test(title) || /\b(?:intern|internship)\b/i.test(title))
    return "Alert title indicates an experienced role or internship.";
  if (articleTitle.test(title)) return "This is an article or course page, not a vacancy.";
  if (experienceInTitle.test(title.replace(zeroToOne, " "))) return "The title asks for more than 0–1 years of experience.";
  if (outsideTracks(title)) return "The title is outside the four IT tracks.";
  const place = location.trim();
  if (place && !indiaPlace.test(place) && !/^(?:remote|hybrid|on-?site|location to confirm|india eligibility to confirm)$/i.test(place))
    return "The alert location is outside India.";
  return null;
}

export const LEAD_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

// Only openings posted in the last few days are collected (FIRSTROLE_NEW_JOB_DAYS,
// default 4). Jobs found earlier are kept and rechecked as before.
const DAY_MS = 24 * 60 * 60 * 1000;
export function newJobDays(env = {}) {
  const days = Number(env.FIRSTROLE_NEW_JOB_DAYS);
  return Number.isFinite(days) && days > 0 ? days : 4;
}
// True when the employer's posted date is before that window (India dates). A job
// without a posted date is not counted as old.
export function postedTooLongAgo(job, env = {}, now = Date.now()) {
  const posted = Date.parse(String(job?.postedDate || "").slice(0, 10));
  if (!Number.isFinite(posted)) return false;
  const cutoff = new Date(now + 330 * 60_000 - newJobDays(env) * DAY_MS).toISOString().slice(0, 10);
  return posted < Date.parse(cutoff);
}
// A lead from an alert or web search counts from the last time it arrived.
export function leadTooOld(lead, env = {}, now = Date.now()) {
  return postedTooLongAgo(lead, env, now) ||
    (Number.isFinite(lead.checkedAt) && now - lead.checkedAt > newJobDays(env) * DAY_MS);
}
const LEAD_CHECKS = ["linkOpen", "companyReal", "fresher", "india"];
// Jobs from LinkedIn, Naukri and similar sites have no official board to
// recheck, so a staff member confirms them by hand and the check lasts 7 days.
function staffCheckedLead(job, t, now) {
  if (!LEAD_CHECKS.every((check) => job.leadChecks?.[check] === true))
    return { status: "review", reason: "Staff must confirm the link, company, fresher eligibility and India location." };
  if (!/^https:\/\//.test(job.discoveryUrl || ""))
    return { status: "review", reason: "A working job link is required." };
  if (!Number.isFinite(job.staffCheckedAt) || now - job.staffCheckedAt > LEAD_MAX_AGE ||
      job.staffCheckedAt > now + 60000)
    return { status: "review", reason: "The staff check is older than 7 days. Open the job link again and re-approve." };
  if (!TRACKS.includes(job.track))
    return { status: "rejected", reason: "The role is outside the four selected IT tracks." };
  const conflict = t && experienceConflict(t);
  if (conflict) return { status: "review", reason: conflict };
  return {
    status: "verified",
    reviewTier: "staff-checked",
    reason: "Checked by the placement team: link open, real company, fresher-friendly, India.",
  };
}

export function assess(job, now = Date.now()) {
  const t = plain(job.description),
    title = job.title || "";
  if (/\b(senior|sr\.?|lead|principal|manager|staff|architect)\b/i.test(title))
    return {
      status: "rejected",
      reason: "The title indicates an experienced position.",
    };
  if (
    /\b(internship|intern|contract|freelance|part.time)\b/i.test(
      title + " " + job.employment,
    )
  )
    return {
      status: "rejected",
      reason: "This workspace is for full-time fresher roles.",
    };
  if (job.dateConflict)
    return { status: "review", reason: "Official posting dates conflict or are invalid." };
  const today = new Date(now + 330 * 60_000).toISOString().slice(0, 10);
  if (job.postedDate && String(job.postedDate).slice(0, 10) > today)
    return { status: "review", reason: "The employer's posted date is in the future." };
  if (job.postedDate && !job.closingDate) {
    const postedMs = Date.parse(String(job.postedDate).slice(0, 10));
    if (Number.isFinite(postedMs) && now - postedMs > 60 * 24 * 60 * 60 * 1000)
      return { status: "review", reason: "The employer's posted date is older than 60 days without a closing deadline." };
  }
  if (job.closingDate && job.closingDate < today)
    return { status: "rejected", reason: "The published application deadline has passed." };
  if (job.openingDate && job.openingDate > today)
    return { status: "review", reason: "Applications have not opened yet." };
  if (!job.official && job.reviewTier === "staff-checked")
    return staffCheckedLead(job, t, now);
  if (
    !job.official ||
    !job.sourceLinked ||
    !job.independentCheck ||
    !job.active
  )
    return {
      status: "review",
      reason:
        "An active official vacancy and a second source check are required.",
    };
  if (
    !t ||
    !Number.isFinite(job.checkedAt) ||
    now - job.checkedAt > MAX_AGE ||
    job.checkedAt > now + 60000
  )
    return {
      status: "review",
      reason: "Official evidence is missing or older than 24 hours.",
    };
  if (!TRACKS.includes(job.track))
    return {
      status: "rejected",
      reason: "The role is outside the four selected IT tracks.",
    };
  if (!job.indiaEligible)
    return {
      status: "review",
      reason: "Eligibility to work from India needs confirmation.",
    };
  if (job.applicationConcern)
    return { status: "review", reason: job.applicationConcern };
  if (!/full.time/i.test(job.employment + " " + t))
    return {
      status: "review",
      reason: "Full-time employment is not explicit in the source.",
    };
  const conflict = experienceConflict(t);
  if (conflict) return { status: "review", reason: conflict };
  const match = t.match(zero)?.[0] ||
    (/^freshers?(?: only)?$/i.test(job.experienceRequirements || "") ? job.experienceRequirements : null);
  if (!match)
    return {
      status: "review",
      reason: "Explicit zero-experience or fresher eligibility was not found.",
    };
  if (!job.staffReviewed)
    return {
      status: "review",
      reason:
        "Official checks passed. Staff must review all requirements before publication.",
      eligibleForApproval: true,
      quote: match,
    };
  return {
    status: "verified",
    reason:
      "Explicit fresher eligibility, official source and staff review confirmed.",
    quote: match,
  };
}
export function visible(job, now = Date.now()) {
  return job.status === "verified" && assess(job, now).status === "verified";
}
export async function digest(value) {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
  ]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
}
export function validHTTPS(value) {
  try {
    const u = new URL(value);
    return (
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      !u.port &&
      u.hostname.includes(".") &&
      !/^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(
        u.hostname,
      ) &&
      !u.hostname.endsWith(".local") &&
      !u.hostname.includes(":")
    );
  } catch {
    return false;
  }
}
