import { digest, plain, validHTTPS } from "./policy.mjs";
import { jobObjects } from "./lead-intake.mjs";
import { discoverCompany } from "./providers.mjs";

export function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function cleanText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function extractEmails(value) {
  return [...new Set(String(value || "").match(/\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi) || [])]
    .map((e) => e.toLowerCase());
}

function rootHost(hostname) {
  return String(hostname || "").toLowerCase().replace(/^www\./, "");
}

function emailsMatchHost(emails, hostname) {
  const host = rootHost(hostname);
  return emails.some((email) => {
    const domain = email.split("@")[1];
    return domain === host || domain.endsWith("." + host) || host.endsWith("." + domain);
  });
}

export function parseSheetRows(csvText) {
  const rawRows = parseCSV(csvText);
  if (rawRows.length < 2) return [];
  const headers = rawRows[0].map((h) => cleanText(h).toLowerCase());
  const col = (...names) => headers.findIndex((h) => names.some((n) => h === n || h.includes(n)));

  const idxCompany = col("company name", "company");
  const idxWebsite = col("website", "career", "column 1");
  const idxPhone = col("hr phone", "phone");
  const idxEmail = col("hr email", "email");
  const idxLocation = col("location", "city");
  const idxCallOutcome = col("call outcome");
  const idxEmailOutcome = col("email outcome");
  const idxStatus = col("current status", "status");

  const records = [];
  for (const r of rawRows.slice(1)) {
    const company = cleanText(r[idxCompany]);
    const rawWebsite = cleanText(r[idxWebsite]);
    if (!company || !rawWebsite) continue;
    records.push({
      company: company.slice(0, 120),
      website: rawWebsite,
      hrPhone: cleanText(r[idxPhone]).slice(0, 40),
      hrEmails: extractEmails(r[idxEmail]),
      location: cleanText(r[idxLocation]).slice(0, 80),
      callOutcome: cleanText(r[idxCallOutcome]).slice(0, 120),
      emailOutcome: cleanText(r[idxEmailOutcome]).slice(0, 120),
      currentStatus: cleanText(r[idxStatus]).slice(0, 120),
    });
  }
  return records;
}

async function safeFetchHTML(url) {
  if (!validHTTPS(url)) throw new Error("Website must use valid public HTTPS.");
  const response = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(10000),
    headers: { "User-Agent": "FirstRoleBot/1.0 (+https://firstrole.pioneersdma.in)" },
  });
  if (!response.ok) throw new Error(`Website returned HTTP ${response.status}.`);
  const finalUrl = response.url || url;
  if (!validHTTPS(finalUrl)) throw new Error("Website redirected to an unsupported URL.");
  const text = await response.text();
  return { finalUrl, html: text.slice(0, 2_000_000) };
}

export function detectATS(html, baseUrl) {
  const links = [...html.matchAll(/(?:href|src)\s*=\s*["']([^"']+)["']/gi)]
    .map((m) => {
      try {
        return new URL(m[1].replace(/&amp;/g, "&"), baseUrl);
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  for (const u of links) {
    if (u.protocol !== "https:") continue;
    const parts = u.pathname.split("/").filter(Boolean);
    if (["boards.greenhouse.io", "job-boards.greenhouse.io"].includes(u.hostname) && parts[0]) {
      const board = u.pathname === "/embed/job_board" ? u.searchParams.get("for") : parts[0];
      if (board) return { provider: "greenhouse", board };
    }
    if (u.hostname === "jobs.lever.co" && parts[0]) return { provider: "lever", board: parts[0] };
    if (u.hostname === "apply.workable.com" && parts[0]) return { provider: "workable", board: parts[0] };
    if (u.hostname === "jobs.ashbyhq.com" && parts[0]) return { provider: "ashby", board: parts[0] };
    if ((u.hostname === "jobs.smartrecruiters.com" || u.hostname === "careers.smartrecruiters.com") && parts[0])
      return { provider: "smartrecruiters", board: parts[0] };
  }
  return null;
}

export function findCareerPage(html, baseUrl) {
  const baseOrigin = new URL(baseUrl).origin;
  const links = [...html.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)]
    .map((m) => {
      try {
        return new URL(m[1].replace(/&amp;/g, "&"), baseUrl);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  return (
    links.find(
      (u) =>
        u.origin === baseOrigin &&
        /\/(?:careers?|jobs?|join-us|work-with-us|hiring)(?:\/|$)/i.test(u.pathname),
    )?.href || null
  );
}

export async function verifySheetCompany(row) {
  const candidateUrl = row.website.startsWith("http://")
    ? row.website.replace(/^http:\/\//i, "https://")
    : row.website;
  const id = await digest(candidateUrl.toLowerCase());
  const now = Date.now();
  const base = {
    id,
    company: row.company,
    careerUrl: candidateUrl,
    source: "Google Sheet",
    location: row.location || "",
    hrPhone: row.hrPhone || null,
    checkedAt: now,
  };

  if (/closed/i.test(row.callOutcome)) {
    return {
      ...base,
      email: row.hrEmails[0] || null,
      verified: false,
      type: "Sheet lead (Requirement closed)",
      reason: `Sheet call outcome indicates: ${row.callOutcome}`,
      sourceConfig: null,
    };
  }

  let page;
  try {
    page = await safeFetchHTML(candidateUrl);
  } catch (error) {
    return {
      ...base,
      email: row.hrEmails[0] || null,
      verified: false,
      type: "Sheet lead (Website unreachable)",
      reason: error.message,
      sourceConfig: null,
    };
  }

  const finalOrigin = new URL(page.finalUrl).origin;
  const finalHost = new URL(page.finalUrl).hostname;
  const domainMatched = row.hrEmails.length > 0 && emailsMatchHost(row.hrEmails, finalHost);
  const emailBounced = /not delivered|bounce/i.test(row.emailOutcome);
  const verifiedEmail = domainMatched && !emailBounced ? row.hrEmails.find((e) => emailsMatchHost([e], finalHost)) : null;

  let careerUrl = findCareerPage(page.html, page.finalUrl) || page.finalUrl;
  let ats = detectATS(page.html, page.finalUrl);
  let hasJobPosting = jobObjects(page.html).length > 0;

  if (careerUrl !== page.finalUrl && !ats) {
    try {
      const careerPage = await safeFetchHTML(careerUrl);
      ats = detectATS(careerPage.html, careerPage.finalUrl);
      hasJobPosting = hasJobPosting || jobObjects(careerPage.html).length > 0;
      careerUrl = careerPage.finalUrl;
    } catch {
      /* Keep homepage if careers subpage fails. */
    }
  }

  const reasons = [];
  if (row.hrEmails.length && !domainMatched) {
    reasons.push(`HR email domain does not match ${rootHost(finalHost)}.`);
  }
  if (emailBounced) {
    reasons.push(`Email outcome flagged: ${row.emailOutcome}.`);
  }

  const accepted = (Boolean(ats) || hasJobPosting || Boolean(verifiedEmail)) && !emailBounced && (row.hrEmails.length === 0 || domainMatched);
  const sourceConfig = accepted && ats
    ? { company: row.company, careerUrl, provider: ats.provider, board: ats.board }
    : accepted && hasJobPosting
      ? { company: row.company, careerUrl, provider: "official-html" }
      : null;

  return {
    ...base,
    careerUrl,
    email: verifiedEmail,
    verified: accepted,
    type: accepted
      ? ats
        ? `Verified employer (${ats.provider})`
        : verifiedEmail
          ? "Verified sheet employer"
          : "Verified careers page"
      : "Sheet lead (Needs review)",
    reason: accepted
      ? `Website ${finalOrigin} verified.`
      : reasons.join(" ") || "Could not confirm official email domain or careers data.",
    sourceConfig,
  };
}

export async function syncSheetSources(db, env = {}) {
  const sheetUrl = env.FIRSTROLE_SHEET_CSV_URL;
  if (!validHTTPS(sheetUrl)) {
    return { skipped: true, reason: "Sheet CSV URL not configured." };
  }
  const response = await fetch(sheetUrl, {
    redirect: "follow",
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(`Sheet returned HTTP ${response.status}.`);
  const csvText = await response.text();
  const rows = parseSheetRows(csvText);

  let accepted = 0;
  let held = 0;
  let skippedFresh = 0;
  let jobsFound = 0;
  const now = Date.now();

  let processed = 0;
  for (const row of rows) {
    if (processed >= 50) break;
    const candidateUrl = row.website.startsWith("http://")
      ? row.website.replace(/^http:\/\//i, "https://")
      : row.website;
    const id = await digest(candidateUrl.toLowerCase());
    const existing = await db.prepare("SELECT payload FROM contacts WHERE id=?").bind(id).first();
    if (existing) {
      const parsed = JSON.parse(existing.payload);
      if (parsed.checkedAt && now - parsed.checkedAt < 20 * 60 * 60 * 1000) {
        skippedFresh++;
        continue;
      }
    }
    processed++;
    const verified = await verifySheetCompany(row);
    const { sourceConfig, ...contactRecord } = verified;
    await db
      .prepare(
        "INSERT INTO contacts (id,payload) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
      )
      .bind(contactRecord.id, JSON.stringify(contactRecord))
      .run();
    if (verified.verified) {
      accepted++;
      if (sourceConfig && sourceConfig.provider !== "official-html") {
        try {
          const discovered = await discoverCompany(sourceConfig);
          for (const job of discovered.jobs) {
            await db
              .prepare("INSERT INTO jobs (id,status,checked_at,payload) VALUES (?,?,?,?) ON CONFLICT(id) DO NOTHING")
              .bind(job.id, job.status, job.checkedAt, JSON.stringify(job))
              .run();
            jobsFound++;
          }
        } catch {
          /* Ignore transient ATS fetch failure during sheet sync. */
        }
      }
    } else {
      held++;
    }
  }

  return { skipped: false, totalRows: rows.length, accepted, held, skippedFresh, jobsFound };
}
