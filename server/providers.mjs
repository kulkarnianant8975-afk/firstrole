import { plain, roleFor, assess, digest, validHTTPS, postingDates } from "./policy.mjs";
import { canonicalJobURL } from "./email-alerts.mjs";
import { searchRefused, markSearchDown, searchDown, searchWorking } from "./search-status.mjs";
export function registry(env) {
  try {
    const a = JSON.parse(env.COMPANY_SOURCES || "[]");
    return Array.isArray(a)
      ? a
          .filter(
            (c) =>
              typeof c?.company === "string" &&
              c.company.length < 120 &&
              c.enabled !== false &&
              validHTTPS(c.careerUrl) &&
              ["greenhouse", "lever", "workable", "ashby", "smartrecruiters", "official-html"].includes(c.provider) &&
              (c.provider === "official-html" || /^[a-zA-Z0-9_-]{1,80}$/.test(c.board)),
          )
          .slice(0, 100)
      : [];
  } catch {
    return [];
  }
}
export async function read(url, options = {}) {
  let response;
  try {
    response = await fetch(url, {
      ...options,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
  } catch (error) {
    if (error.name !== "TimeoutError" && error.name !== "TypeError") throw error;
    throw Object.assign(new Error("Source could not be reached."), { retryable: true });
  }
  if (!response.ok) {
    const value = response.headers.get("retry-after");
    const retryAfter = !value ? 0 : /^\d+$/.test(value)
      ? Number(value) * 1000 : Math.max(0, Date.parse(value) - Date.now()) || 0;
    throw Object.assign(new Error(
      response.status === 429
        ? "Source rate limit reached. Try again later."
        : `Source returned HTTP ${response.status}.`,
    ), {
      sourceStatus: response.status,
      retryable: response.status === 429 || response.status >= 500,
      retryAfter,
    });
  }
  if (Number(response.headers.get("content-length")) > 4_000_000)
    throw new Error("Source response exceeds the supported size.");
  const reader = response.body.getReader();
  let total = 0,
    text = "";
  const dec = new TextDecoder();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > 4_000_000) {
      await reader.cancel();
      throw new Error("Source response exceeds the supported size.");
    }
    text += dec.decode(value, { stream: true });
  }
  return text + dec.decode();
}
const boardURL = (c) =>
  c.provider === "greenhouse"
    ? `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(c.board)}/jobs`
    : `https://api.lever.co/v0/postings/${encodeURIComponent(c.board)}`;
export function boardMapping(html, c) {
  const links = [...html.matchAll(/(?:href|src)\s*=\s*["']([^"']+)["']/gi)]
    .map((m) => {
      try {
        return new URL(m[1].replace(/&amp;/g, "&"), c.careerUrl);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const found = links.find((u) => {
    if (u.protocol !== "https:") return false;
    if (c.provider === "lever")
      return u.hostname === "jobs.lever.co" && u.pathname.split("/")[1] === c.board;
    if (c.provider === "workable")
      return u.hostname === "apply.workable.com" &&
        u.pathname.split("/").filter(Boolean).join("/") === c.board;
    if (c.provider === "ashby")
      return u.hostname === "jobs.ashbyhq.com" && u.pathname.split("/")[1] === c.board;
    if (c.provider === "smartrecruiters")
      return (u.hostname === "jobs.smartrecruiters.com" || u.hostname === "careers.smartrecruiters.com") &&
        u.pathname.split("/")[1] === c.board;
    if (!["boards.greenhouse.io", "job-boards.greenhouse.io"].includes(u.hostname))
      return false;
    return u.pathname.split("/")[1] === c.board ||
      (u.pathname === "/embed/job_board" && u.searchParams.get("for") === c.board);
  });
  if (found) return found.href;
  // Instawork's official page constructs its documented Greenhouse API URL.
  // Match both the literal board declaration and the API construction, not a guessed slug.
  if (c.provider === "greenhouse") {
    const declarations = [...html.matchAll(/\b(?:const|let|var)\s+ghSlug\s*=\s*["']([a-zA-Z0-9_-]+)["']/g)];
    const usesAPI = /["']https:\/\/boards-api\.greenhouse\.io\/v1\/boards\/["']\s*\+\s*ghSlug\b/.test(html);
    if (usesAPI && declarations.length === 1 && declarations[0][1] === c.board)
      return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(c.board)}/jobs`;
  }
  return null;
}
export async function mapping(c) {
  // URLs are approved server-side. Browser input never controls these fetches.
  const html = await read(c.careerUrl);
  const found = boardMapping(html, c);
  if (!found)
    throw new Error(
      "The configured careers page does not link to this ATS board. Ownership could not be verified.",
    );
  const emails = [...html.matchAll(/mailto:([^?"'<>\s]+)/gi)]
    .map((m) => m[1])
    .filter((e) =>
      /^(careers?|jobs?|recruit(?:ing|ment)?|hr|talent)@/i.test(e),
    );
  return { url: found, contact: emails[0] || null };
}
export async function careerContact(company, html) {
  const ownerHost = new URL(company.careerUrl).hostname.replace(/^www\./, "");
  const email = Array.from(html.matchAll(/mailto:([^?"'<>\s]+)/gi), (match) => match[1])
    .find((value) => {
      const [account, host] = value.toLowerCase().split("@");
      return host && (host === ownerHost || ownerHost.endsWith("." + host) || host.endsWith("." + ownerHost)) &&
        /^(careers?|jobs?|hr|recruit(?:ment|ing)?|talent)$/.test(account);
    }) || null;
  const configured = company.recruitingEmail;
  const configuredHost = configured?.toLowerCase().split("@")[1];
  const published = configuredHost === ownerHost && html.includes(configured) ? configured : email;
  return {
    id: await digest(company.careerUrl), company: company.company, careerUrl: company.careerUrl,
    email: published, source: company.careerUrl, checkedAt: Date.now(),
    type: published ? "Published recruiting email" : "Official careers page",
  };
}
// The date the hiring system says the job was published: Lever's createdAt,
// Greenhouse's first_published.
function feedPosted(raw, c) {
  const at = c.provider === "lever" ? Number(raw.createdAt) : Date.parse(raw.first_published || "");
  return Number.isFinite(at) && at > 0 ? { postedDate: new Date(at + 330 * 60_000).toISOString().slice(0, 10) } : {};
}
function normalize(raw, c, linked) {
  const title = c.provider === "greenhouse" ? raw.title : raw.text;
  const description = plain(
    c.provider === "greenhouse"
      ? raw.content
      : [
          raw.descriptionPlain,
          ...(raw.lists || []).map((x) => `${x.text} ${x.content}`),
          raw.additionalPlain,
        ]
          .filter(Boolean)
          .join(" "),
  );
  const location =
    c.provider === "greenhouse" ? raw.location?.name : raw.categories?.location;
  const employment =
    c.provider === "lever"
      ? raw.categories?.commitment || ""
      : (raw.metadata || []).find((x) => /employment|commitment/i.test(x.name))
          ?.value || "";
  return {
    id: `${c.provider}:${c.board}:${raw.id}`,
    company: c.company,
    title,
    description,
    ...postingDates(description),
    ...feedPosted(raw, c),
    track: roleFor(title || "", description),
    location: location || "Location not specified",
    employment: String(employment),
    indiaEligible:
      /\b(india|pune|mumbai|bengaluru|bangalore|hyderabad|delhi|noida|gurugram|gurgaon|chennai|kolkata|ahmedabad|indore|kochi|nagpur|coimbatore|thiruvananthapuram|mohali)\b/i.test(
        location || "",
      ),
    official: true,
    sourceLinked: linked,
    independentCheck: false,
    active: true,
    checkedAt: Date.now(),
    staffReviewed: false,
    provider: c.provider,
    board: c.board,
    requisitionId: String(raw.id),
    officialUrl: c.provider === "greenhouse" ? raw.absolute_url : raw.hostedUrl,
    careerUrl: c.careerUrl,
    source: c.provider === "greenhouse" ? "Greenhouse" : "Lever",
    skills: [
      "Java",
      "Python",
      "SQL",
      "Spring",
      "Power BI",
      "Tableau",
      "Pandas",
      "Excel",
      "Machine Learning",
    ].filter((x) => new RegExp(`\\b${x}\\b`, "i").test(description)),
  };
}

async function workableJobs(c) {
  // Workable's documented public jobs endpoint redirects to this widget URL.
  const url = `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(c.board)}?details=true`;
  const { jobs } = JSON.parse(await read(url));
  if (!Array.isArray(jobs)) throw new Error("Workable did not return a public jobs list.");
  const postings = new Map();
  for (const raw of jobs) {
    if (!/^[A-Z0-9]{10}$/.test(raw?.shortcode || "") ||
        typeof raw.title !== "string" || typeof raw.description !== "string") continue;
    const description = plain(raw.description);
    const shortcode = raw.shortcode;
    const dates = postingDates(description);
    const published = typeof raw.published_on === "string"
      ? postingDates("Posted on: " + raw.published_on) : {};
    const locations = Array.isArray(raw.locations)
      ? raw.locations.filter((location) => location && !location.hidden) : [];
    const indiaEligible = raw.country === "India" ||
      locations.some((location) => location.countryCode === "IN");
    postings.set(shortcode, {
      id: `workable:${c.board}:${shortcode}`,
      company: c.company,
      title: raw.title,
      description,
      track: roleFor(raw.title, description),
      location: [raw.city, raw.state, raw.country].filter(Boolean).join(", ") ||
        "Location not specified",
      employment: raw.employment_type || "",
      ...dates,
      postedDate: published.postedDate || dates.postedDate,
      dateConflict: dates.dateConflict || published.dateConflict ||
        Boolean(published.postedDate && dates.postedDate && published.postedDate !== dates.postedDate),
      indiaEligible,
      official: true,
      sourceLinked: true,
      independentCheck: false,
      active: true,
      checkedAt: Date.now(),
      staffReviewed: false,
      provider: "workable",
      board: c.board,
      requisitionId: shortcode,
      officialUrl: `https://apply.workable.com/${c.board}/j/${shortcode}/`,
      careerUrl: c.careerUrl,
      source: "Workable",
      skills: [],
    });
  }
  return postings;
}

function workableEvidence({ checkedAt, ...job }) {
  return JSON.stringify(job);
}

const SKILLS = [
  "Java",
  "Python",
  "SQL",
  "Spring",
  "Power BI",
  "Tableau",
  "Pandas",
  "Excel",
  "Machine Learning",
];

function extractSkills(description) {
  return SKILLS.filter((x) => new RegExp(`\\b${x}\\b`, "i").test(description));
}

function normalizeEmployment(value = "") {
  return String(value).replace(/^FullTime$/i, "Full-time").replace(/_/g, "-");
}

async function ashbyJobs(c) {
  const url = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(c.board)}?includeCompensation=true`;
  const { jobs } = JSON.parse(await read(url));
  if (!Array.isArray(jobs)) throw new Error("Ashby did not return a public jobs list.");
  const postings = new Map();
  for (const raw of jobs) {
    if (typeof raw?.id !== "string" || typeof raw.title !== "string" ||
        typeof (raw.descriptionPlain || raw.descriptionHtml) !== "string") continue;
    const description = plain(raw.descriptionPlain || raw.descriptionHtml);
    const dates = postingDates(description);
    const published = typeof raw.publishedAt === "string"
      ? postingDates("Posted on: " + raw.publishedAt.slice(0, 10)) : {};
    const addr = raw.address?.postalAddress || {};
    const location = raw.location ||
      [addr.addressLocality, addr.addressRegion, addr.addressCountry].filter(Boolean).join(", ") ||
      "Location not specified";
    const indiaEligible = /^(?:IN|India)$/i.test(addr.addressCountry || "") ||
      /\b(india|pune|mumbai|bengaluru|bangalore|hyderabad|delhi|noida|gurugram|gurgaon|chennai|kolkata|ahmedabad|indore|kochi|nagpur|coimbatore|thiruvananthapuram|mohali)\b/i.test(location);
    postings.set(raw.id, {
      id: `ashby:${c.board}:${raw.id}`,
      company: c.company,
      title: raw.title,
      description,
      track: roleFor(raw.title, description),
      location,
      employment: normalizeEmployment(raw.employmentType || ""),
      ...dates,
      postedDate: published.postedDate || dates.postedDate,
      dateConflict: dates.dateConflict || published.dateConflict ||
        Boolean(published.postedDate && dates.postedDate && published.postedDate !== dates.postedDate),
      indiaEligible,
      official: true,
      sourceLinked: true,
      independentCheck: false,
      active: raw.isListed !== false,
      checkedAt: Date.now(),
      staffReviewed: false,
      provider: "ashby",
      board: c.board,
      requisitionId: raw.id,
      officialUrl: raw.jobUrl || `https://jobs.ashbyhq.com/${c.board}/${raw.id}`,
      careerUrl: c.careerUrl,
      source: "Ashby",
      skills: extractSkills(description),
    });
  }
  return postings;
}

function normalizeSmartRecruiters(raw, c) {
  const sections = Object.values(raw.jobAd?.sections || {})
    .map((section) => section?.text || "")
    .filter(Boolean)
    .join(" ");
  const description = plain(sections);
  const dates = postingDates(description);
  const published = typeof raw.releasedDate === "string"
    ? postingDates("Posted on: " + raw.releasedDate.slice(0, 10)) : {};
  const location = [raw.location?.city, raw.location?.region, raw.location?.country]
    .filter(Boolean).join(", ") || "Location not specified";
  const indiaEligible = /^in$/i.test(raw.location?.country || "") ||
    /\b(india|pune|mumbai|bengaluru|bangalore|hyderabad|delhi|noida|gurugram|gurgaon|chennai|kolkata|ahmedabad|indore|kochi|nagpur|coimbatore|thiruvananthapuram|mohali)\b/i.test(location);
  const id = String(raw.id);
  return {
    id: `smartrecruiters:${c.board}:${id}`,
    company: c.company,
    title: raw.name,
    description,
    track: roleFor(raw.name || "", description),
    location,
    employment: normalizeEmployment(raw.typeOfEmployment?.label || raw.typeOfEmployment?.id || ""),
    ...dates,
    postedDate: published.postedDate || dates.postedDate,
    dateConflict: dates.dateConflict || published.dateConflict ||
      Boolean(published.postedDate && dates.postedDate && published.postedDate !== dates.postedDate),
    indiaEligible,
    official: true,
    sourceLinked: true,
    independentCheck: false,
    active: true,
    checkedAt: Date.now(),
    staffReviewed: false,
    provider: "smartrecruiters",
    board: c.board,
    requisitionId: id,
    officialUrl: raw.postingUrl || `https://jobs.smartrecruiters.com/${c.board}/${id}`,
    careerUrl: c.careerUrl,
    source: "SmartRecruiters",
    skills: extractSkills(description),
  };
}

async function smartRecruitersJobs(c) {
  const url = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(c.board)}/postings?limit=100`;
  const { content } = JSON.parse(await read(url));
  if (!Array.isArray(content)) throw new Error("SmartRecruiters did not return a public jobs list.");
  const relevant = content.filter((raw) => raw?.id && typeof raw.name === "string" &&
    (roleFor(raw.name, "") || /\b(software|backend|graduate|trainee)\b/i.test(raw.name))).slice(0, 20);
  const details = await Promise.all(
    relevant.map(async (raw) => normalizeSmartRecruiters(
      JSON.parse(await read(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(c.board)}/postings/${encodeURIComponent(raw.id)}`)),
      c,
    )),
  );
  return details;
}

export async function inspectOne(c, id) {
  if (c.provider === "official-html") {
    const { inspectOfficialHTML } = await import("./lead-intake.mjs");
    return inspectOfficialHTML(c, id);
  }
  if (c.provider === "workable") {
    const [, firstMap] = await Promise.all([mapping(c), workableJobs(c)]);
    const first = firstMap.get(id);
    if (!first) throw new Error("This vacancy is absent from the employer's published jobs list.");
    const second = (await workableJobs(c)).get(id);
    const evidence = workableEvidence(first);
    if (!second || evidence !== workableEvidence(second))
      throw new Error("The official listing changed during the second check.");
    return { ...second, independentCheck: true, hash: await digest(evidence) };
  }
  if (c.provider === "ashby") {
    const [, firstMap] = await Promise.all([mapping(c), ashbyJobs(c)]);
    const first = firstMap.get(id);
    if (!first) throw new Error("This vacancy is absent from the employer's published jobs list.");
    const second = (await ashbyJobs(c)).get(id);
    const evidence = workableEvidence(first);
    if (!second || evidence !== workableEvidence(second))
      throw new Error("The official listing changed during the second check.");
    return { ...second, independentCheck: true, hash: await digest(evidence) };
  }
  if (c.provider === "smartrecruiters") {
    const detailUrl = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(c.board)}/postings/${encodeURIComponent(id)}`;
    const [, firstRaw] = await Promise.all([mapping(c), read(detailUrl)]);
    const first = normalizeSmartRecruiters(JSON.parse(firstRaw), c);
    const second = normalizeSmartRecruiters(JSON.parse(await read(detailUrl)), c);
    const evidence = workableEvidence(first);
    if (first.requisitionId !== String(id) || evidence !== workableEvidence(second))
      throw new Error("Official listing changed during the second check. Keep this vacancy in review.");
    return { ...second, independentCheck: true, hash: await digest(evidence) };
  }
  const url =
    boardURL(c) +
    "/" +
    encodeURIComponent(id) +
    (c.provider === "lever" ? "?mode=json" : "");
  const [, firstRaw] = await Promise.all([mapping(c), read(url)]);
  const first = normalize(JSON.parse(firstRaw), c, true);
  const second = normalize(JSON.parse(await read(url)), c, true);
  if (first.requisitionId !== String(id) || second.requisitionId !== String(id))
    throw new Error("The source returned a different requisition.");
  if (
    first.description !== second.description ||
    first.title !== second.title ||
    first.location !== second.location ||
    first.employment !== second.employment ||
    first.officialUrl !== second.officialUrl
  )
    throw new Error(
      "Official listing changed during the second check. Keep this vacancy in review.",
    );
  second.independentCheck = true;
  second.hash = await digest(
    JSON.stringify([
      second.title,
      second.description,
      second.location,
      second.employment,
      second.officialUrl,
    ]),
  );
  return second;
}
export async function discoverCompany(c, retryUrls) {
  if (c.provider === "official-html") {
    const { discoverOfficialHTML } = await import("./lead-intake.mjs");
    return discoverOfficialHTML(c, retryUrls);
  }
  const proof = await mapping(c);
  if (c.provider === "workable")
    return companyResults(c, proof, [...(await workableJobs(c)).values()]);
  if (c.provider === "ashby")
    return companyResults(c, proof, [...(await ashbyJobs(c)).values()]);
  if (c.provider === "smartrecruiters")
    return companyResults(c, proof, await smartRecruitersJobs(c));
  const data = JSON.parse(
    await read(
      boardURL(c) +
        (c.provider === "greenhouse"
          ? "?content=true"
          : "?mode=json&limit=100"),
    ),
  );
  const list = c.provider === "greenhouse" ? data.jobs : data;
  if (!Array.isArray(list))
    throw new Error("The source returned an unsupported job format.");
  return companyResults(c, proof, list.map((r) => normalize(r, c, true)));
}

async function companyResults(c, proof, postings) {
  const jobs = postings.filter((j) => j.track);
  return {
    jobs: jobs.map((j) => ({ ...j, ...assess(j) })),
    coverage:
      jobs.length +
      " relevant leads; each requires a separate official recheck.",
    contact: {
      id: await digest(c.careerUrl),
      company: c.company,
      careerUrl: c.careerUrl,
      email: proof.contact,
      source: c.careerUrl,
      checkedAt: Date.now(),
      type: proof.contact
        ? "Published recruiting email"
        : "Official careers page",
    },
  };
}
export function leadSignals(description, employerHost) {
  const hosts = [...new Set(Array.from(
    description.matchAll(/\b[\w.+-]+@([a-z0-9.-]+\.[a-z]{2,})\b/gi),
    (match) => match[1].toLowerCase(),
  ))];
  const signals = ["Poster affiliation has not been verified."];
  if (!hosts.length) signals.push("No email visible in the search snippet. Check the official application portal.");
  for (const host of hosts) {
    if (/^(gmail\.com|yahoo\.(com|co\.in)|outlook\.com|hotmail\.com|proton\.me)$/.test(host))
      signals.push("Personal email domain in the listing: " + host);
    else if (!employerHost || (host !== employerHost && !host.endsWith("." + employerHost)))
      signals.push("Email domain needs employer or recruiter confirmation: " + host);
  }
  return signals;
}

export function parseATSUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:") return null;
    const parts = u.pathname.split("/").filter(Boolean);
    if (["boards.greenhouse.io", "job-boards.greenhouse.io"].includes(u.hostname) &&
        parts.length === 3 && parts[1] === "jobs" && /^\d+$/.test(parts[2])) {
      return { provider: "greenhouse", board: parts[0], id: parts[2], careerUrl: `https://${u.hostname}/${parts[0]}` };
    }
    if (u.hostname === "jobs.lever.co" && parts.length === 2 && /^[a-f0-9-]{36}$/i.test(parts[1])) {
      return { provider: "lever", board: parts[0], id: parts[1], careerUrl: `https://jobs.lever.co/${parts[0]}` };
    }
    if (u.hostname === "apply.workable.com" && parts.length === 3 && parts[1] === "j" && /^[A-Z0-9]{10}$/.test(parts[2])) {
      return { provider: "workable", board: parts[0], id: parts[2], careerUrl: `https://apply.workable.com/${parts[0]}` };
    }
    if (u.hostname === "jobs.ashbyhq.com" && parts.length >= 2 && /^[a-zA-Z0-9-]+$/.test(parts[1])) {
      return { provider: "ashby", board: parts[0], id: parts[1], careerUrl: `https://jobs.ashbyhq.com/${parts[0]}` };
    }
    if ((u.hostname === "jobs.smartrecruiters.com" || u.hostname === "careers.smartrecruiters.com") &&
        parts.length >= 2 && /^[a-zA-Z0-9-]+$/.test(parts[1])) {
      return { provider: "smartrecruiters", board: parts[0], id: parts[1].split("-")[0], careerUrl: `https://${u.hostname}/${parts[0]}` };
    }
    return null;
  } catch {
    return null;
  }
}

export async function inspectATSRequisition(provider, board, id, companyName, careerUrl) {
  if (provider === "oracle") {
    const { inspectOracle } = await import("./oracle-hcm.mjs");
    return inspectOracle(board, id, companyName, careerUrl);
  }
  const c = {
    company: companyName || board,
    provider,
    board,
    careerUrl: careerUrl || `https://${provider}.example/${board}`,
  };
  if (provider === "workable") {
    const first = (await workableJobs(c)).get(id);
    if (!first) throw new Error("This vacancy is absent from the employer's published jobs list.");
    const second = (await workableJobs(c)).get(id);
    const evidence = workableEvidence(first);
    if (!second || evidence !== workableEvidence(second))
      throw new Error("The official listing changed during the second check.");
    return { ...second, independentCheck: true, hash: await digest(evidence) };
  }
  if (provider === "ashby") {
    const first = (await ashbyJobs(c)).get(id);
    if (!first) throw new Error("This vacancy is absent from the employer's published jobs list.");
    const second = (await ashbyJobs(c)).get(id);
    const evidence = workableEvidence(first);
    if (!second || evidence !== workableEvidence(second))
      throw new Error("The official listing changed during the second check.");
    return { ...second, independentCheck: true, hash: await digest(evidence) };
  }
  if (provider === "smartrecruiters") {
    const detailUrl = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(board)}/postings/${encodeURIComponent(id)}`;
    const first = normalizeSmartRecruiters(JSON.parse(await read(detailUrl)), c);
    const second = normalizeSmartRecruiters(JSON.parse(await read(detailUrl)), c);
    const evidence = workableEvidence(first);
    if (first.requisitionId !== String(id) || evidence !== workableEvidence(second))
      throw new Error("Official listing changed during the second check. Keep this vacancy in review.");
    return { ...second, independentCheck: true, hash: await digest(evidence) };
  }
  const url = boardURL(c) + "/" + encodeURIComponent(id) + (provider === "lever" ? "?mode=json" : "");
  const first = normalize(JSON.parse(await read(url)), c, true);
  const second = normalize(JSON.parse(await read(url)), c, true);
  if (first.requisitionId !== String(id) || second.requisitionId !== String(id))
    throw new Error("The source returned a different requisition.");
  if (
    first.description !== second.description ||
    first.title !== second.title ||
    first.location !== second.location ||
    first.employment !== second.employment ||
    first.officialUrl !== second.officialUrl
  )
    throw new Error("Official listing changed during the second check. Keep this vacancy in review.");
  second.independentCheck = true;
  second.hash = await digest(
    JSON.stringify([second.title, second.description, second.location, second.employment, second.officialUrl]),
  );
  return second;
}

function exactBoardLead(url, companies) {
  const {hostname, pathname} = new URL(url);
  const parts = pathname.split("/").filter(Boolean);
  for (const company of companies) {
    if (company.provider === "official-html" && company.postingPath &&
        new URL(url).origin === new URL(company.careerUrl).origin &&
        pathname.startsWith(company.postingPath) && url !== company.careerUrl)
      return { company, id: url };
    if (parts[0] !== company.board) continue;
    if (company.provider === "greenhouse" &&
        ["boards.greenhouse.io", "job-boards.greenhouse.io"].includes(hostname) &&
        parts.length === 3 && parts[1] === "jobs" && /^\d+$/.test(parts[2]))
      return { company, id: parts[2] };
    if (company.provider === "lever" && hostname === "jobs.lever.co" &&
        parts.length === 2 && /^[a-f0-9-]{36}$/i.test(parts[1]))
      return { company, id: parts[1] };
    if (company.provider === "workable" && hostname === "apply.workable.com" &&
        parts.length === 3 && parts[1] === "j" && /^[A-Z0-9]{10}$/.test(parts[2]))
      return { company, id: parts[2] };
    if (company.provider === "ashby" && hostname === "jobs.ashbyhq.com" &&
        parts.length >= 2 && /^[a-zA-Z0-9-]+$/.test(parts[1]))
      return { company, id: parts[1] };
    if (company.provider === "smartrecruiters" &&
        (hostname === "jobs.smartrecruiters.com" || hostname === "careers.smartrecruiters.com") &&
        parts.length >= 2 && /^[a-zA-Z0-9-]+$/.test(parts[1]))
      return { company, id: parts[1].split("-")[0] };
  }
  return null;
}

const alternateRoles = {
  "Java Developer": "Java trainee",
  "Python Developer": "Python software engineer",
  "Data Science": "associate data scientist",
  "Data Analyst": "graduate data analyst",
  "Software Engineer": "associate software engineer",
  ".NET Developer": "dotnet developer",
  "Web Developer": "react developer",
  "Software Tester": "QA engineer",
};

function indexedIdentity(rawTitle) {
  const raw = plain(rawTitle).replace(/\s*\|\s*(?:LinkedIn|Naukri).*$/i, "").trim();
  const at = raw.match(/^(.+?)\s+at\s+(.+?)\s*[—–]\s*(.+)$/i);
  const hiring = raw.match(/^(.+?)\s+hiring\s+(.+?)\s*[—–]\s*(.+)$/i);
  const match = at || hiring;
  if (!match) return { title: raw, company: "Employer to confirm", location: "India eligibility to confirm" };
  const place = plain(match[3]).replace(/\s*\|\s*(?:LinkedIn|Naukri).*$/i, "").trim();
  return {
    title: plain(at ? match[1] : match[2]),
    company: plain(at ? match[2] : match[1]),
    location: place || "India eligibility to confirm",
  };
}

// Course sellers, coaching institutes and blogs rank highly for "fresher" searches
// but advertise training, not vacancies.
const courseSiteHost =
  /(?:academy|institute|training|school|learn|skill|course|codemy|tutor|classes|coaching|bootcamp)|(?:^|\.)(?:upgrad\.com|intellipaat\.com|guvi\.in|simplilearn\.com|analytixlabs\.co\.in|imarticus\.org|nxtwave\.in|codegnan\.com|4achievers\.com|fita\.in|acte\.in|ethans\.co\.in|igmguru\.com|qedgetech\.com|aimoretechnologies\.com|dev\.to|intervue\.io|mocklingo\.com|interviewquestions\.guru|collegedunia\.com)$/i;
export function isCourseSite(url) {
  try {
    return courseSiteHost.test(new URL(url).hostname);
  } catch {
    return true;
  }
}

const atsRoleKeywords = {
  "Java Developer": '("Java" OR "Backend" OR "Software Engineer")',
  "Python Developer": '("Python" OR "Backend" OR "Software Engineer")',
  "Data Science": '("Data Scientist" OR "Machine Learning" OR "AI Engineer" OR "Data Engineer")',
  "Data Analyst": '("Data Analyst" OR "Business Intelligence" OR "Power BI" OR "Analytics")',
  "Software Engineer": '("Associate Software Engineer" OR "Software Engineer Trainee" OR "Graduate Software Engineer")',
  ".NET Developer": '(".NET" OR "C#" OR "ASP.NET")',
  "Web Developer": '("React" OR "Angular" OR "Frontend" OR "Full Stack" OR "Node.js")',
  "Software Tester": '("QA" OR "Test Engineer" OR "Software Tester" OR "SDET")',
};

// The exact search a discovery task sends, so callers can budget and deduplicate it.
export function webSearchParams(track, scope = {}) {
  const isATS = /^(?:boards\.greenhouse\.io|job-boards\.greenhouse\.io|jobs\.lever\.co|apply\.workable\.com|jobs\.ashbyhq\.com|jobs\.smartrecruiters\.com)$/.test(scope.domain || "");
  const language = isATS
    ? atsRoleKeywords[track]
    : `("${track}" OR "${alternateRoles[track]}")`;
  const eligibility = isATS
    ? '(India OR Bengaluru OR Bangalore OR Pune OR Hyderabad OR Chennai OR Mumbai OR Noida)'
    : '(fresher OR "fresh graduate" OR "0 years" OR "no experience" OR "entry level" OR trainee)';
  const query = isATS
    ? `${language} ${eligibility} site:${scope.domain}`
    : `${language} ${eligibility} India -course -training -institute -certification` +
      (scope.region ? " " + scope.region : "") + (scope.domain ? " site:" + scope.domain : "");
  const params = new URLSearchParams({
    q: query,
    count: "20",
    country: "IN",
    ...(!isATS ? { freshness: "pm" } : {}),
  });
  if (Number.isInteger(scope.offset) && scope.offset > 0)
    params.set("offset", String(scope.offset));
  return params;
}

export async function discoverWeb(track, key, companies = [], scope = {}) {
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.search = webSearchParams(track, scope);
  if (searchDown()) throw Object.assign(new Error(searchDown().reason), { searchDown: true });
  let data;
  try {
    data = JSON.parse(
      await read(url.href, {
        headers: { "X-Subscription-Token": key, Accept: "application/json" },
      }),
    );
  } catch (error) {
    if (searchRefused(error.sourceStatus)) throw Object.assign(markSearchDown(error.sourceStatus), { searchDown: true });
    throw error;
  }
  searchWorking();
  const jobs = [];
  const seen = new Set();
  for (const r of data.web?.results || []) {
    if (!validHTTPS(r.url) || isCourseSite(r.url)) continue;
    const identity = indexedIdentity(r.title);
    const isPortal = /(^|\.)(linkedin\.com|naukri\.com)$/i.test(new URL(r.url).hostname);
    const sourceUrl = isPortal ? canonicalJobURL(r.url) : r.url;
    if (!sourceUrl || seen.has(sourceUrl)) continue;
    seen.add(sourceUrl);
    const match = exactBoardLead(sourceUrl, companies);
    const atsFallback = !match ? parseATSUrl(sourceUrl) : null;
    const description = plain(r.description);
    const signals = leadSignals(description, match
      ? new URL(match.company.careerUrl).hostname.replace(/^www\./, "")
      : null);
    // Bound additional official requests per discovery step (up to 5 per search page).
    const attemptedCount = jobs.filter((job) => job.officialCheckAttempted).length;
    if ((match || atsFallback) && attemptedCount < 5) {
      try {
        const official = match
          ? await inspectOne(match.company, match.id)
          : await inspectATSRequisition(
              atsFallback.provider,
              atsFallback.board,
              atsFallback.id,
              identity.company !== "Employer to confirm" ? identity.company : atsFallback.board,
              atsFallback.careerUrl,
            );
        jobs.push({...official, ...assess(official), discoveryUrl: sourceUrl,
          signals, officialCheckAttempted: true});
        continue;
      } catch {
        signals.push("The exact official posting could not be confirmed.");
      }
    }
    jobs.push({
      signals,
      officialCheckAttempted: Boolean(match),
      id: await digest(sourceUrl),
      company: identity.company,
      title: identity.title,
      track,
      description,
      location: identity.location,
      source: new URL(sourceUrl).hostname.replace(/^www\./, ""),
      discoveryUrl: sourceUrl,
      checkedAt: Date.now(),
      status: "review",
      reason:
        "Search lead only. The exact official vacancy has not been verified.",
      official: false,
      active: false,
      skills: [],
    });
  }
  return {
    jobs,
    coverage: `${jobs.length} search leads. Index coverage is partial; no direct LinkedIn or Naukri account access.`,
  };
}

const INDIA_FEED_LOCATION = /\b(india|worldwide|anywhere|global|apac|pune|mumbai|bengaluru|bangalore|hyderabad|delhi|noida|gurugram|gurgaon|chennai|kolkata|ahmedabad|indore|kochi)\b/i;

export async function fetchPublicFeedLeads() {
  const leads = [];
  const seen = new Set();

  function maybeAdd({ url, officialUrl, company, title, location, snippet, sourceKind }) {
    if (!validHTTPS(url) || seen.has(url) || typeof title !== "string" || typeof company !== "string") return;
    if (/\b(senior|sr\.?|lead|principal|manager|staff|architect|intern|internship)\b/i.test(title)) return;
    const text = plain(snippet || "").slice(0, 12000);
    if (!roleFor(title, text)) return;
    seen.add(url);
    leads.push({
      url,
      ...(validHTTPS(officialUrl) ? { officialUrl } : {}),
      company: plain(company).slice(0, 120),
      title: plain(title).slice(0, 240),
      location: plain(location || "India / Remote").slice(0, 120),
      snippet: text,
      sourceKind,
    });
  }

  const [himalayas, arbeitnow] = await Promise.allSettled([
    read("https://himalayas.app/jobs/api?limit=50").then((raw) => JSON.parse(raw)),
    read("https://www.arbeitnow.com/api/job-board-api").then((raw) => JSON.parse(raw)),
  ]);

  if (himalayas.status === "fulfilled" && Array.isArray(himalayas.value?.jobs)) {
    for (const job of himalayas.value.jobs) {
      const restrictions = Array.isArray(job.locationRestrictions) ? job.locationRestrictions.join(", ") : "";
      const eligibleLoc = !restrictions || INDIA_FEED_LOCATION.test(restrictions);
      if (!eligibleLoc) continue;
      maybeAdd({
        url: job.guid || job.applicationLink,
        officialUrl: job.applicationLink,
        company: job.companyName,
        title: job.title,
        location: restrictions || "Remote – Worldwide / India",
        snippet: job.description || job.excerpt || "",
        sourceKind: "public-feed:himalayas",
      });
    }
  }

  if (arbeitnow.status === "fulfilled" && Array.isArray(arbeitnow.value?.data)) {
    for (const job of arbeitnow.value.data) {
      const loc = job.location || "";
      if (!INDIA_FEED_LOCATION.test(loc) && !job.remote) continue;
      if (job.remote && loc && !INDIA_FEED_LOCATION.test(loc)) continue;
      maybeAdd({
        url: job.url,
        company: job.company_name,
        title: job.title,
        location: loc || "Remote – India",
        snippet: job.description || "",
        sourceKind: "public-feed:arbeitnow",
      });
    }
  }

  return leads.slice(0, 25);
}
