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
  /\b(?:freshers?\s+(?:are\s+)?(?:welcome|eligible|can apply|may apply)|(?:open to|ideal for|suitable for)\s+(?:freshers?|(?:fresh|recent|new)\s+graduates?)|fresher\s+candidates?|experience\s*:\s*freshers?(?!\s*(?:\/|or\b|and\b))\b|(?:looking for|seeking|hiring)\s+(?:[\w-]+\s+){0,6}(?:freshers|(?:fresh|recent)\s+graduates?)(?:\s+to join)?|if you are a recent graduate or in your final year|graduate\s+(?:engineer\s+)?trainee|campus\s+(?:hire|hiring|drive|placement)|off[- ]campus\s+(?:hiring|drive)|202[4-7]\s*(?:batch|pass[- ]?outs?|graduates)|no\s+(?:prior\s+|professional\s+|work\s+)?experience\s+(?:is\s+)?(?:required|necessary|needed|mandatory)|zero\s+(?:years?\s+(?:of\s+)?)?(?:professional\s+|work\s+)?experience|0\s*(?:years?|yrs?)(?:\s+of)?\s*(?:(?:professional|work|industry)\s+)?experience)\b/i;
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
  // Fail closed on ranges, contradictory clauses, written numbers and months. Human review cannot override these rules.
  const numeric =
    /\b(?:[1-9]\d*(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|several|many|multiple)\s*(?:\+|-?\s*plus|[-–—]\s*\d+|or more)?\s*(?:years?|yrs?|months?)\b.{0,65}\b(?:experience|work|professional|industry|building|developing|working)\b|\bexperience\b.{0,35}\b(?:[1-9]\d*|one|two|three|four|five)\s*\+?\s*(?:years?|yrs?|months?)\b|\b0\s*\+\s*(?:years?|yrs?)|\b0\s*[-–—to]+\s*[1-9]\d*\s*(?:years?|yrs?|months?)|\b(?:past|last)\s+decade\b|\b(?:not\s+(?:[\w-]+\s+){0,3}(?:freshers?|(?:fresh|recent|new)\s+graduates?)|no\s+freshers|freshers?\s+(?:candidates?\s+)?(?:are\s+|need\s+|should\s+|will\s+)?(?:not|need not|cannot|can't)|campus\s+(?:hire|hiring|drive|placement)s?\s+(?:is|are)\s+not|lateral\s+(?:hires?|hiring|candidates)\s+only|experienced\s+(?:candidates|professionals|hires)\s+only)\b/gi;
  if (numeric.test(t))
    return {
      status: "review",
      reason:
        "Experience requirements or a mixed range need review; hidden from students.",
    };
  const experienceText = t.replace(
    /\bno\s+(?:prior\s+|professional\s+|work\s+)?experience\s+(?:is\s+)?(?:required|necessary)\b/gi,
    "",
  );
  if (
    /\b(?:must|required|mandatory)\b.{0,50}\b(?:prior|previous|professional|industry|commercial|hands.on|internship)\s+experience\b|\b(?:prior|previous|professional|industry|commercial|internship)\s+experience\b.{0,40}\b(?:must|required|mandatory)\b/i.test(
      experienceText,
    )
  )
    return {
      status: "review",
      reason:
        "A mandatory experience condition may conflict with fresher eligibility.",
    };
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
