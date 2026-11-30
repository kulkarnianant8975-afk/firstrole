import { plain, roleFor, assess, digest, validHTTPS, postingDates } from "./policy.mjs";
import { canonicalJobURL } from "./email-alerts.mjs";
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
              ["greenhouse", "lever", "workable", "official-html"].includes(c.provider) &&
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

export async function inspectOne(c, id) {
  if (c.provider === "official-html") {
    const { inspectOfficialHTML } = await import("./lead-intake.mjs");
    return inspectOfficialHTML(c, id);
  }
  await mapping(c);
  if (c.provider === "workable") {
    const first = (await workableJobs(c)).get(id);
    if (!first) throw new Error("This vacancy is absent from the employer's published jobs list.");
    const second = (await workableJobs(c)).get(id);
    const evidence = workableEvidence(first);
    if (!second || evidence !== workableEvidence(second))
      throw new Error("The official listing changed during the second check.");
    return { ...second, independentCheck: true, hash: await digest(evidence) };
  }
  const url =
    boardURL(c) +
    "/" +
    encodeURIComponent(id) +
    (c.provider === "lever" ? "?mode=json" : "");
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
  }
  return null;
}

const alternateRoles = {
  "Java Developer": "Java trainee",
  "Python Developer": "Python software engineer",
  "Data Science": "associate data scientist",
  "Data Analyst": "graduate data analyst",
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

export async function discoverWeb(track, key, companies = [], scope = {}) {
  const language = `("${track}" OR "${alternateRoles[track]}")`;
  const eligibility = '(fresher OR "fresh graduate" OR "0 years" OR "no experience" OR "entry level" OR trainee)';
  const query = `${language} ${eligibility} India` +
    (scope.region ? " " + scope.region : "") + (scope.domain ? " site:" + scope.domain : "");
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  const params = new URLSearchParams({
    q: query,
    count: "20",
    country: "IN",
    freshness: "pm",
  });
  if (Number.isInteger(scope.offset) && scope.offset > 0)
    params.set("offset", String(scope.offset));
  url.search = params;
  const data = JSON.parse(
    await read(url.href, {
      headers: { "X-Subscription-Token": key, Accept: "application/json" },
    }),
  );
  const jobs = [];
  const seen = new Set();
  for (const r of data.web?.results || []) {
    if (!validHTTPS(r.url)) continue;
    const identity = indexedIdentity(r.title);
    const isPortal = /(^|\.)(linkedin\.com|naukri\.com)$/i.test(new URL(r.url).hostname);
    const sourceUrl = isPortal ? canonicalJobURL(r.url) : r.url;
    if (!sourceUrl || seen.has(sourceUrl)) continue;
    seen.add(sourceUrl);
    const match = exactBoardLead(sourceUrl, companies);
    const description = plain(r.description);
    const signals = leadSignals(description, match
      ? new URL(match.company.careerUrl).hostname.replace(/^www\./, "")
      : null);
    // Bound additional official requests per discovery step.
    if (match && !jobs.some((job) => job.officialCheckAttempted)) {
      try {
        const official = await inspectOne(match.company, match.id);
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
