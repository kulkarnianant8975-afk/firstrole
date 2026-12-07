import { plain, roleFor, outsideTracks } from "./policy.mjs";

export function canonicalJobURL(raw) {
  try {
    const url = new URL(raw.replace(/&amp;/g, "&"));
    if (url.protocol !== "https:") return null;
    if (/(^|\.)linkedin\.com$/i.test(url.hostname)) {
      const id = url.pathname.match(
        /^\/(?:comm\/)?jobs\/view\/(?:[a-z0-9_-]+-)?(\d+)\/?$/i,
      )?.[1];
      return id ? `https://www.linkedin.com/jobs/view/${id}/` : null;
    }
    if (
      /(^|\.)naukri\.com$/i.test(url.hostname) &&
      /^\/(?:jd\/)?job-listings-[a-z0-9-]+$/i.test(url.pathname)
    )
      return "https://www.naukri.com" + url.pathname.replace(/^\/jd\//, "/");
    if (
      /(^|\.)internshala\.com$/i.test(url.hostname) &&
      /^\/job\/detail\/[a-z0-9-]+$/i.test(url.pathname)
    )
      return "https://internshala.com" + url.pathname;
    if (
      /(^|\.)foundit\.in$/i.test(url.hostname) &&
      /^\/job\/[a-z0-9-]+$/i.test(url.pathname)
    )
      return "https://www.foundit.in" + url.pathname;
    if (
      /(^|\.)wellfound\.com$/i.test(url.hostname) &&
      /^\/jobs\/\d+(?:-[a-z0-9-]+)?$/i.test(url.pathname)
    )
      return "https://wellfound.com" + url.pathname;
    return null;
  } catch {
    return null;
  }
}
function textNodes(html) {
  return [...html.matchAll(/>([^<>]+)</g)]
    .map((m) => plain(m[1]))
    .filter((t) => t && t !== "&nbsp;" && !/^\d(?:\.\d)?$/.test(t));
}
function exclusion(lead) {
  if (
    /\b(senior|sr\.?|lead|principal|manager|architect|intern|internship)\b/i.test(
      lead.title,
    )
  )
    return "Alert title indicates an experienced role or internship.";
  if (outsideTracks(lead.title))
    return "The title is outside the four IT tracks.";
  const range = lead.url.match(/-(\d+)-to-(\d+)-years-/);
  if (range && Number(range[1]) > 0)
    return "The job-alert URL specifies required experience above zero.";
  if (
    /^(Japan|Singapore|Hong Kong|Malaysia|United States|United Kingdom|Australia)$/i.test(
      lead.location.trim(),
    )
  )
    return "The alert location is outside India.";
  return null;
}
// Greeting, header and footer lines LinkedIn puts around the job cards.
const alertChrome =
  /^(?:hi|hello|dear)\b|^\d+\s+new jobs?\b|^a new job matches\b|^new jobs from your\b|^expand your search\b|^apply now$|^easy apply$|^promoted$|^edit alert\b|^see all jobs\b|^jobs you may be interested|^view job\b|^unsubscribe\b|^manage (?:job )?alerts?\b|https?:\/\//i;
export function extractJobAlerts(messages) {
  const byURL = new Map();
  let ignoredMessages = 0;
  for (const message of messages) {
    const sender =
      message.from?.match(/<?([^\s<>]+@[^\s<>]+)>?$/)?.[1]?.toLowerCase() || "";
    if (
      !/@(?:[a-z0-9.-]+\.)?(?:linkedin\.com|naukri\.com|naukrimail\.com|internshala\.com|foundit\.in|wellfound\.com|angel\.co)$/.test(
        sender,
      )
    ) {
      ignoredMessages++;
      continue;
    }
    const add = (raw, title, company, location) => {
      const url = canonicalJobURL(raw);
      if (!url || !title || !company) return;
      const lead = {
        url,
        title: plain(title).slice(0, 240),
        company: plain(company).slice(0, 120),
        location: plain(location || ""),
        snippet: plain([title, company, location].join(" ")),
        sourceMessageId: message.id,
        sourceKind: "job-alert-email",
      };
      lead.track = roleFor(lead.title, lead.snippet);
      lead.discoveryExclusion = exclusion(lead);
      if (!byURL.has(url)) byURL.set(url, lead);
    };
    if (sender.endsWith("@linkedin.com")) {
      for (const chunk of (message.text || "").split(/-{8,}/)) {
        const match = chunk.match(/View job:\s*(https:\/\/[^\s]+)/i);
        if (!match) continue;
        const lines = chunk
          .slice(0, match.index)
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(
            (s) =>
              s &&
              !s.startsWith("Your job alert for") &&
              !/connections?$|actively hiring|Apply with resume/i.test(s) &&
              !alertChrome.test(s),
          );
        add(match[1], lines[0], lines[1], lines[2]);
      }
    } else {
      const html = message.html || "";
      const anchors = [
        ...html.matchAll(
          /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
        ),
      ].filter((m) => canonicalJobURL(m[1]));
      for (let i = 0; i < anchors.length; i++) {
        const anchor = anchors[i],
          end = anchors[i + 1]?.index || html.length;
        const nodes = textNodes(
          html.slice(anchor.index + anchor[0].length, end),
        );
        add(anchor[1], plain(anchor[2]), nodes[0], nodes[1]);
      }
    }
  }
  return { leads: [...byURL.values()], ignoredMessages };
}
