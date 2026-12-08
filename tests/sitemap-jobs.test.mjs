import test from "node:test";
import assert from "node:assert/strict";
import { sitemapCandidates, sitemapPostings, addressWords } from "../server/sitemap-jobs.mjs";

const ORIGIN = "https://jobs.example.com";
const urls = [
  `${ORIGIN}/job/pune/java-developer/287/1`,
  `${ORIGIN}/job/chennai/senior-java-developer-assistant-vice-president/287/2`,
  `${ORIGIN}/job/london/python-developer/287/3`,
  `${ORIGIN}/job/mumbai/branch-relationship-banker/287/4`,
  `${ORIGIN}/job/pune/graduate-trainee-data-analyst/287/5`,
  `${ORIGIN}/category/technology-jobs/287/9/1`,
  `https://elsewhere.example.com/job/pune/java-developer/1`,
];

test("job addresses keep India IT titles that are not senior, fresher titles first", () => {
  assert.equal(addressWords(urls[0]), "job pune java developer");
  assert.deepEqual(sitemapCandidates(urls, ORIGIN), [urls[4], urls[0]]);
});

test("job pages are read once, India postings kept, and robots refusals stop the run", async () => {
  const sitemap = `<?xml version="1.0"?><urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`;
  const posting = (title, country, city = "Pune") => `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title,
    description: "Build services.", jobLocation: { "@type": "Place", address: { addressLocality: city, addressCountry: country } } })}</script>`;
  const pages = { [urls[0]]: posting("Java Developer", "IN"), [urls[4]]: posting("Graduate Trainee Data Analyst", "US", "Austin") };
  const opened = [];
  const read = async (url) => {
    opened.push(url);
    return { url, html: url.endsWith("sitemap.xml") ? sitemap : pages[url] };
  };
  const first = await sitemapPostings(`${ORIGIN}/sitemap.xml`, { read, pause: 0, limit: 1, now: 10 });
  assert.equal(first.pagesRead, 1);
  assert.equal(first.remaining, 1);
  assert.deepEqual(first.found, []); // the trainee page says US
  const second = await sitemapPostings(`${ORIGIN}/sitemap.xml`, { read, pause: 0, seen: first.seen, now: 20 });
  assert.deepEqual(second.found.map((f) => f.posting.title), ["Java Developer"]);
  assert.equal(second.remaining, 0);
  assert.deepEqual(Object.keys(second.seen).sort(), [urls[0], urls[4]].sort());
  assert.equal(opened.filter((url) => url === urls[4]).length, 1);
});

test("newest job numbers are read first and pages unchanged for weeks are skipped", async () => {
  const now = Date.parse("2026-12-08T06:30:00Z");
  const sitemap = `<urlset>
    <url><loc>${ORIGIN}/job/pune/java-developer/287/100</loc><lastmod>2026-11-01</lastmod></url>
    <url><loc>${ORIGIN}/job/pune/python-developer/287/300</loc><lastmod>2026-12-08</lastmod></url>
    <url><loc>${ORIGIN}/job/pune/data-analyst/287/200</loc></url></urlset>`;
  const opened = [];
  const read = async (url) => {
    opened.push(url);
    return { url, html: url.endsWith("sitemap.xml") ? sitemap : "" };
  };
  const result = await sitemapPostings(`${ORIGIN}/sitemap.xml`, { read, pause: 0, now });
  assert.equal(result.candidates, 2);
  assert.deepEqual(opened.slice(1), [`${ORIGIN}/job/pune/python-developer/287/300`, `${ORIGIN}/job/pune/data-analyst/287/200`]);
});
