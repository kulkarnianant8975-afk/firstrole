import { read, inspectOne, inspectATSRequisition, parseATSUrl, discoverCompany, leadSignals, careerContact } from "./providers.mjs";
import {
  assess,
  digest,
  plain,
  postingDates,
  relativePosted,
  indiaDateDaysAgo,
  roleFor,
  indiaPlace,
  validHTTPS,
} from "./policy.mjs";

const canonical = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
export function jobObjects(html) {
  const jobs = [];
  function visit(value) {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== "object") return;
    const types = Array.isArray(value["@type"])
      ? value["@type"]
      : [value["@type"]];
    if (types.includes("JobPosting")) jobs.push(value);
    if (value["@graph"]) visit(value["@graph"]);
  }
  for (const match of html.matchAll(
    /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    try {
      visit(JSON.parse(match[1]));
    } catch {
      /* Invalid structured data cannot verify a job. */
    }
  }
  return jobs.length ? jobs : zohoJobs(html);
}

// Zoho Recruit career sites keep their jobs as data instead of text: a hidden
// input on the list page, a JSON.parse('...') string on a job's own page.
const JS_ESCAPES = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0" };
const fromJs = (text) => text.replace(/\\x([0-9a-f]{2})|\\u([0-9a-f]{4})|\\(.)/gi,
  (_, hex, unicode, char) => hex ? String.fromCharCode(parseInt(hex, 16)) : unicode ? String.fromCharCode(parseInt(unicode, 16))
    : JS_ESCAPES[char] ?? char);
const fromAttribute = (text) => text.replace(/&#34;|&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
export function zohoJobs(html) {
  const lists = [];
  for (const match of String(html).matchAll(/<input\b[^>]*\bvalue\s*=\s*"(\[[^"]*Posting_Title[^"]*\])"[^>]*>/gi))
    lists.push(fromAttribute(match[1]));
  for (const match of String(html).matchAll(/JSON\.parse\('((?:[^'\\]|\\.)*?Posting_Title(?:[^'\\]|\\.)*?)'\)/g))
    lists.push(fromJs(match[1]));
  const jobs = [], seen = new Set();
  for (const raw of lists) {
    let list;
    try { list = JSON.parse(raw); } catch { continue; }
    for (const item of Array.isArray(list) ? list : [list]) {
      if (!item || typeof item.Posting_Title !== "string" || seen.has(String(item.id))) continue;
      seen.add(String(item.id));
      jobs.push({
        "@type": "JobPosting",
        title: item.Posting_Title,
        description: typeof item.Job_Description === "string" ? item.Job_Description : "",
        ...(/^\d{4}-\d{2}-\d{2}$/.test(item.Date_Opened || "") ? { datePosted: item.Date_Opened } : {}),
        ...(item.Job_Type ? { employmentType: String(item.Job_Type) } : {}),
        ...(item.Work_Experience ? { experienceRequirements: String(item.Work_Experience) } : {}),
        jobLocation: { address: { addressLocality: item.City || "", addressRegion: item.State || "", addressCountry: item.Country || "" } },
        identifier: String(item.id ?? ""),
      });
    }
  }
  return jobs;
}

// The words of jobs a page keeps as data (Zoho Recruit), so passages copied from
// them can be checked like page text.
export function embeddedJobText(html) {
  return zohoJobs(html).map((job) => {
    const place = Object.values(job.jobLocation.address).filter(Boolean).join(", ");
    return [job.title, place && "Location: " + place, job.datePosted && "Date opened: " + job.datePosted,
      job.employmentType && "Job type: " + job.employmentType,
      job.experienceRequirements && "Work experience: " + job.experienceRequirements,
      job.identifier && "Job id: " + job.identifier, plain(job.description)].filter(Boolean).join("\n");
  }).join("\n\n");
}
function careerLinks(html, base) {
  return Array.from(html.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi), (match) => {
    try {
      return new URL(match[1].replace(/&amp;/g, "&"), base);
    } catch {
      return null;
    }
  }).filter(Boolean);
}

function listingUrl(url, company) {
  if (!company.trailingSlash) return url.href;
  const normalized = new URL(url);
  if (!normalized.pathname.endsWith("/")) normalized.pathname += "/";
  return normalized.href;
}

function postingAt(html, company, url, expectedTitle) {
  const expectedOrg = canonical(company.organizationName || company.company);
  const postings = jobObjects(html).filter((job) =>
    typeof job.title === "string" && typeof job.description === "string" &&
    (canonical(job.hiringOrganization?.name) === expectedOrg ||
      canonical(job.hiringOrganization?.alternateName) === expectedOrg) &&
    (!expectedTitle || canonical(job.title) === canonical(expectedTitle)) &&
    (!job.url || job.url === url),
  );
  if (postings.length !== 1)
    throw new Error("No unique employer and title match in official JobPosting data.");
  return postings[0];
}

const indiaCities = /^(?:pune|mumbai|new delhi|delhi|noida|gurugram|gurgaon|bengaluru|bangalore|hyderabad|chennai|kolkata|ahmedabad|indore|kochi|nagpur|coimbatore|thiruvananthapuram|mohali)$/i;
const countryName = (value) => typeof value === "string" ? value : value?.name;
const isIndia = (value) => typeof value === "string" && /^(?:IN|India)$/i.test(value.trim());

// A posting's places, and whether the job can be done from India.
function placesOf(job) {
  const locations = [job.jobLocation].flat().map((place) => place?.address).filter(Boolean);
  const remoteIndia = job.jobLocationType === "TELECOMMUTE" && [job.applicantLocationRequirements].flat().some((area) =>
    isIndia(countryName(area)),
  );
  const indiaEligible = remoteIndia || locations.some((address) => typeof address === "string"
    ? isIndia(address) || indiaCities.test(address.trim()) || indiaPlace.test(address)
    : isIndia(countryName(address.addressCountry)) ||
      (!countryName(address.addressCountry) && indiaPlace.test([address.addressLocality, address.addressRegion].filter(Boolean).join(" "))));
  return { locations, remoteIndia, indiaEligible };
}
// True when the posting's structured data places it only in other countries: it
// gives a country for every place and none is India. A posting with no place, or
// a place given only as words, is not judged here.
export function postedOnlyAbroad(job) {
  const { locations, indiaEligible } = placesOf(job);
  return !indiaEligible && locations.length > 0 &&
    locations.every((address) => typeof address !== "string" && Boolean(String(countryName(address.addressCountry) || "").trim()));
}

export async function officialHTMLJob(company, url, job, verified, applicationConcern = null) {
  const { locations, remoteIndia, indiaEligible } = placesOf(job);
  const location = locations.map((address) => typeof address === "string" ? address :
    [address.addressLocality, address.addressRegion, countryName(address.addressCountry)].filter(Boolean).join(", "));
  const experience = job.experienceRequirements;
  const experienceRequirements = typeof experience === "string" ? plain(experience) : "";
  const experienceMonths = experience?.monthsOfExperience;
  const text = plain(job.description + (experienceRequirements
    ? " Experience requirements: " + experienceRequirements
    : Number(experienceMonths) > 0 ? " Required experience: " + experienceMonths + " months." : ""));
  const dates = postingDates(text);
  const posted = typeof job.datePosted === "string" ? job.datePosted.slice(0, 10) : null;
  // No date, but the vacancy's own text says "Posted 1mo ago": that age gives the date.
  const ago = posted || dates.postedDate ? null : relativePosted(text);
  const closing = typeof job.validThrough === "string" ? Date.parse(job.validThrough) : NaN;
  const deadline = Number.isFinite(closing) ? job.validThrough.slice(0, 10) : dates.closingDate;
  const result = {
    id: await digest(url),
    company: company.company,
    officialUrl: url,
    careerUrl: company.careerUrl,
    source: new URL(url).hostname,
    title: job.title,
    description: text,
    track: roleFor(job.title, text),
    location: location.filter(Boolean).join(" / ") || (remoteIndia ? "Remote – India" : "Location to confirm"),
    employment: [job.employmentType].flat().filter(Boolean).join(" ").replace(/_/g, "-"),
    experienceRequirements,
    applicationConcern,
    ...dates,
    postedDate: posted || dates.postedDate || (ago ? indiaDateDaysAgo(ago.days) : null),
    ...(ago ? { postedDateFrom: "relative" } : {}),
    closingDate: deadline,
    dateConflict: dates.dateConflict || Boolean(job.validThrough && !Number.isFinite(closing)) ||
      Boolean(deadline && dates.closingDate && deadline !== dates.closingDate),
    indiaEligible,
    official: true,
    sourceLinked: true,
    independentCheck: verified,
    active: job.totalJobOpenings !== 0 && (!Number.isFinite(closing) ||
      (job.validThrough.length === 10 || closing > Date.now())),
    checkedAt: Date.now(),
    staffReviewed: false,
    hash: await digest(JSON.stringify(applicationConcern ? [job, applicationConcern] : job)),
    provider: "official-html",
    requisitionId: url,
    board: company.careerUrl,
    skills: typeof job.skills === "string" ? job.skills.split(",").map((skill) => skill.trim()).filter(Boolean) : [],
  };
  return { ...result, ...assess(result) };
}

export async function inspectOfficialHTML(company, url, expectedTitle) {
  if (!validHTTPS(url) || new URL(url).origin !== new URL(company.careerUrl).origin)
    throw new Error("The vacancy is outside the approved employer website.");
  const [careers, firstHtml] = await Promise.all([
    read(company.careerUrl),
    read(url),
  ]);
  if (url !== company.careerUrl && !careerLinks(careers, company.careerUrl).some((link) =>
    listingUrl(link, company) === url))
    throw new Error("The official careers page does not link to this exact vacancy.");
  const first = postingAt(firstHtml, company, url, expectedTitle);
  const detail = await read(url);
  const second = postingAt(detail, company, url, first.title);
  if (JSON.stringify(first) !== JSON.stringify(second))
    throw new Error("Official evidence changed during verification.");
  const application = second.applicationContact?.url;
  let applicationConcern = null;
  if (validHTTPS(application) && new URL(application).origin === new URL(url).origin &&
      application !== url && careerLinks(detail, url).some((link) => link.href === application)) {
    const form = plain(await read(application));
    if (/\baadhaar number\s*\*/i.test(form) && /\b(?:aadhaar front|mandatory additional kyc)\b/i.test(form))
      applicationConcern = "The application requires government ID documents at the initial application stage.";
  }
  return officialHTMLJob(company, url, second, true, applicationConcern);
}

export async function discoverOfficialHTML(company, retryUrls) {
  const careers = await read(company.careerUrl);
  const origin = new URL(company.careerUrl).origin;
  const candidates = careerLinks(careers, company.careerUrl).filter((url) => {
    if (url.origin !== origin || url.search || url.hash || !url.pathname.startsWith(company.postingPath)) return false;
    const slug = url.pathname.slice(company.postingPath.length).replace(/\/$/, "");
    return /^[a-z0-9-]+$/i.test(slug) &&
      (!company.postingSuffix || slug.endsWith(company.postingSuffix)) &&
      (roleFor(slug.replace(/-/g, " ")) || /\b(software|backend|graduate|trainee)\b/i.test(slug));
  });
  const links = [...new Set(candidates.map((url) => listingUrl(url, company)))];
  const batchSize = 5;
  const selected = retryUrls ? links.filter(url => retryUrls.includes(url)) : links;
  const detailLinks = selected.slice(0, 20);
  const results = [];
  for (let i = 0; i < detailLinks.length; i += batchSize) {
    const batch = await Promise.allSettled(detailLinks.slice(i, i + batchSize).map(async (url) =>
      officialHTMLJob(company, url, postingAt(await read(url), company, url), false),
    ));
    results.push(...batch);
  }
  const jobs = results.filter((result) => result.status === "fulfilled" && result.value.track).map(({value}) => value);
  const failures = results.flatMap((result, index) => result.status === "rejected"
    ? [{ url: detailLinks[index], reason: result.reason.message, retryable: result.reason.retryable === true,
      retryAfter: result.reason.retryAfter || 0 }] : []);
  const unchecked = failures.length + Math.max(0, selected.length - 20);
  return { jobs, failures, partial: unchecked > 0, contact: await careerContact(company, careers), coverage: unchecked ?
    jobs.length + " relevant leads; " + unchecked + " detail pages could not be checked." :
    jobs.length + " relevant leads; each requires a separate official recheck." };
}
export async function verifyDiscoveredLead(lead, companies, catalogs = new Map()) {
  if (
    !lead ||
    !validHTTPS(lead.url) ||
    typeof lead.company !== "string" ||
    typeof lead.title !== "string"
  )
    throw new Error(
      "A public source URL, employer and job title are required.",
    );
  const description = plain(lead.snippet || "").slice(0, 12000);
  const base = {
    id: await digest(lead.url),
    company: lead.company.slice(0, 120),
    title: lead.title.slice(0, 240),
    track: roleFor(lead.title, description),
    description,
    discoveryUrl: lead.url,
    source: new URL(lead.url).hostname,
    location: lead.location || "Location to confirm",
    checkedAt: Date.now(),
    status: "review",
    active: false,
    official: false,
    skills: [],
    signals: leadSignals(description),
    sourceKind: lead.sourceKind || "indexed-web",
  };
  if (lead.discoveryExclusion)
    return { ...base, status: "rejected", reason: lead.discoveryExclusion };
  const company = companies.find(
    (c) => canonical(c.company) === canonical(lead.company),
  );
  if (!company) {
    const atsTarget = parseATSUrl(lead.officialUrl || lead.url);
    if (atsTarget) {
      try {
        const job = await inspectATSRequisition(
          atsTarget.provider,
          atsTarget.board,
          atsTarget.id,
          lead.company,
          atsTarget.careerUrl,
        );
        return { ...job, ...assess(job), discoveryUrl: lead.url, signals: base.signals, sourceKind: base.sourceKind };
      } catch (error) {
        return { ...base, officialUrl: lead.officialUrl || lead.url, reason: error.message };
      }
    }
    return {
      ...base,
      reason:
        "Employer identity and its official careers URL need confirmation.",
    };
  }
  let officialUrl = lead.officialUrl;
  try {
    if (!validHTTPS(officialUrl)) {
      const city = String(lead.location || "").split(",")[0].trim();
      if (!indiaCities.test(city) || (company.provider === "official-html" && !company.postingPath))
        throw new Error("No exact official vacancy has been found for this lead.");
      if (!catalogs.has(company.careerUrl)) catalogs.set(company.careerUrl, discoverCompany(company));
      const { jobs } = await catalogs.get(company.careerUrl);
      const exact = jobs.filter((job) => canonical(job.title) === canonical(lead.title) &&
        job.indiaEligible && job.location.split(",")[0].trim().toLowerCase() === city.toLowerCase());
      if (exact.length !== 1)
        throw new Error("Employer board did not identify one exact posting with this title and city.");
      officialUrl = exact[0].officialUrl;
    }
    const u = new URL(officialUrl),
      parts = u.pathname.split("/").filter(Boolean);
    if (
      company.provider === "greenhouse" &&
      ["boards.greenhouse.io", "job-boards.greenhouse.io"].includes(
        u.hostname,
      ) &&
      parts[0] === company.board &&
      parts[1] === "jobs" &&
      /^\d+$/.test(parts[2] || "")
    ) {
      const job = await inspectOne(company, parts[2]);
      if (canonical(job.title) !== canonical(lead.title) || job.track !== base.track)
        throw new Error("The official title differs from the discovered lead.");
      return {
        ...job,
        ...assess(job),
        discoveryUrl: lead.url,
        signals: base.signals,
      };
    }
    if (
      company.provider === "lever" &&
      u.hostname === "jobs.lever.co" &&
      parts[0] === company.board &&
      parts.length === 2
    ) {
      const job = await inspectOne(company, parts[1]);
      if (canonical(job.title) !== canonical(lead.title) || job.track !== base.track)
        throw new Error("The official title differs from the discovered lead.");
      return {
        ...job,
        ...assess(job),
        discoveryUrl: lead.url,
        signals: base.signals,
      };
    }
    if (
      company.provider === "workable" &&
      u.hostname === "apply.workable.com" &&
      parts[0] === company.board &&
      parts[1] === "j" &&
      parts.length === 3 &&
      /^[A-Z0-9]{10}$/.test(parts[2])
    ) {
      const job = await inspectOne(company, parts[2]);
      if (canonical(job.title) !== canonical(lead.title) || job.track !== base.track)
        throw new Error("The official title differs from the discovered lead.");
      return { ...job, ...assess(job), discoveryUrl: lead.url, signals: base.signals };
    }
    if (
      company.provider === "ashby" &&
      u.hostname === "jobs.ashbyhq.com" &&
      parts[0] === company.board &&
      parts.length >= 2
    ) {
      const job = await inspectOne(company, parts[1]);
      if (canonical(job.title) !== canonical(lead.title) || job.track !== base.track)
        throw new Error("The official title differs from the discovered lead.");
      return { ...job, ...assess(job), discoveryUrl: lead.url, signals: base.signals };
    }
    if (
      company.provider === "smartrecruiters" &&
      (u.hostname === "jobs.smartrecruiters.com" || u.hostname === "careers.smartrecruiters.com") &&
      parts[0] === company.board &&
      parts.length >= 2
    ) {
      const job = await inspectOne(company, parts[1].split("-")[0]);
      if (canonical(job.title) !== canonical(lead.title) || job.track !== base.track)
        throw new Error("The official title differs from the discovered lead.");
      return { ...job, ...assess(job), discoveryUrl: lead.url, signals: base.signals };
    }
    const job = await inspectOfficialHTML(company, officialUrl, lead.title);
    return { ...job, discoveryUrl: lead.url, signals: base.signals, sourceKind: base.sourceKind };
  } catch (error) {
    return { ...base, officialUrl, reason: error.message };
  }
}
