// Large employers often publish every vacancy in a public sitemap: the list of
// pages they ask search engines to read. For those employers the agent reads the
// sitemap, keeps job pages whose address names an India city (when the site puts
// cities in its addresses) and an IT title that is not senior, and opens a few
// new ones each hour, newest first. It costs nothing, and robots.txt is honoured
// on every read.
import { fetchPage, BlockedError } from "./page-reader.mjs";
import { jobObjects } from "./lead-intake.mjs";
import { indiaPlace, outsideTracks } from "./policy.mjs";

const MAX_CHILD_SITEMAPS = 5;
// Titles for people with years of experience, as they appear in job addresses.
const seniorWords =
  /\b(?:senior|sr|lead|principal|manager|staff|architect|director|head|vp|vice president|avp|officer|chief|intermediate|intmd)\b/i;
const fresherWords = /\b(?:fresher|graduate|trainee|entry|junior|campus|associate)\b/i;
const jobAddress = /\/(?:jobs?|careers?|openings?|positions?|vacanc(?:y|ies))\//i;

export function sitemapLocations(xml) {
  return sitemapEntries(xml).map((entry) => entry.loc);
}

// Each <url> with its address and, when given, when it last changed.
export function sitemapEntries(xml) {
  return [...String(xml).matchAll(/<(?:url|sitemap)>([\s\S]*?)<\/(?:url|sitemap)>/gi)].map(([, body]) => ({
    loc: (body.match(/<loc>\s*([^<\s]+)\s*<\/loc>/i)?.[1] || "").replace(/&amp;/g, "&"),
    lastmod: Date.parse(body.match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i)?.[1] || ""),
  })).filter((entry) => entry.loc);
}

// Job systems number vacancies in order, so the largest number is the newest job.
const jobNumber = (url) => Math.max(0, ...(new URL(url).pathname.match(/\d{4,}/g) || []).map(Number));

// The words of a job address: /job/pune/java-developer/287/104 -> "job pune java developer".
export function addressWords(url) {
  let path;
  try {
    path = decodeURIComponent(new URL(url).pathname);
  } catch {
    return "";
  }
  return path.replace(/[-_/+.]+/g, " ").replace(/\b\d+\b/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
}

// Job pages worth opening, fresher-sounding titles first.
export function sitemapCandidates(urls, origin) {
  const jobs = [...new Set(urls)].filter((url) => {
    try {
      return new URL(url).origin === origin && jobAddress.test(new URL(url).pathname);
    } catch {
      return false;
    }
  });
  // Only when the site writes cities into its addresses can they rule a job out.
  const citiesInAddress = jobs.some((url) => indiaPlace.test(addressWords(url)));
  return jobs
    .filter((url) => {
      const words = addressWords(url);
      return !seniorWords.test(words) && !outsideTracks(words) && (!citiesInAddress || indiaPlace.test(words));
    })
    .sort((a, b) => jobNumber(b) - jobNumber(a) ||
      Number(fresherWords.test(addressWords(b))) - Number(fresherWords.test(addressWords(a))));
}

function inIndia(posting) {
  const places = [posting.jobLocation].flat().filter(Boolean).map((place) => {
    const address = place.address || place;
    if (typeof address === "string") return address;
    const country = address.addressCountry?.name || address.addressCountry || "";
    return [address.addressLocality, address.addressRegion, country].filter(Boolean).join(" ");
  });
  return places.some((text) => /\b(?:IN|IND|India)\b/.test(text) || indiaPlace.test(text));
}

async function readSitemap(url, read) {
  const { html } = await read(url);
  if (!/<sitemapindex\b/i.test(html)) return sitemapEntries(html);
  const locations = sitemapLocations(html);
  // A sitemap index lists further sitemaps; the job ones are usually named so.
  const children = locations.filter((loc) => /job|career|position|vacanc/i.test(loc));
  const urls = [];
  for (const child of (children.length ? children : locations).slice(0, MAX_CHILD_SITEMAPS))
    urls.push(...sitemapEntries((await read(child)).html));
  return urls;
}

// Reads the sitemap and up to `limit` job pages not read before. `seen` maps each
// page already read to when; pages gone from the sitemap are forgotten. `pages`
// lists every page read this time; `result` is filled in for pages with no India
// posting, and left for the caller to decide otherwise.
export async function sitemapPostings(sitemap, { seen = {}, limit = 30, read = fetchPage, pause = 1500, now = Date.now(),
  newerThanDays = 4 } = {}) {
  // A page unchanged since before the window cannot hold a newer opening.
  const since = now - (newerThanDays + 1) * 24 * 60 * 60 * 1000;
  const urls = (await readSitemap(sitemap, read))
    .filter((entry) => !Number.isFinite(entry.lastmod) || entry.lastmod >= since)
    .map((entry) => entry.loc);
  const candidates = sitemapCandidates(urls, new URL(sitemap).origin);
  const kept = Object.fromEntries(candidates.filter((url) => seen[url]).map((url) => [url, seen[url]]));
  const fresh = candidates.filter((url) => !seen[url]);
  const found = [], pages = [];
  let pagesRead = 0, blocked = false;
  for (const url of fresh.slice(0, limit)) {
    if (pagesRead && pause) await new Promise((resolve) => setTimeout(resolve, pause));
    try {
      const page = await read(url);
      pagesRead++;
      kept[url] = now;
      const postings = jobObjects(page.html).filter((posting) => typeof posting.title === "string");
      const india = postings.filter(inIndia);
      for (const posting of india) found.push({ posting, page });
      pages.push({ url, title: postings[0]?.title || "", posted: String(postings[0]?.datePosted || "").slice(0, 10),
        ...(!postings.length ? { result: "No job details on the page", tone: "muted" }
          : !india.length ? { result: "Not in India", tone: "muted" } : {}) });
    } catch (error) {
      if (error instanceof BlockedError) {
        blocked = true;
        break;
      }
      // A page that fails is tried again in a later run.
    }
  }
  return { found, pages, seen: kept, pagesRead, remaining: fresh.length - pagesRead, candidates: candidates.length, blocked };
}
