// Fresher-job blogs as hints. Blogs such as freshersvoice.com post "X is hiring
// freshers" every day, each post linking to the employer's own apply page. A blog
// post is never shown to students and never trusted: 1St-Role takes only the
// employer's link from it, reads that page itself, and applies the same fixed
// rules as for every other job. The employer named on the page must own the page
// (its own domain, or its account on a hiring system). Every employer found this
// way also joins the watched companies, so its careers page is read from then on.
// Blogs whose robots.txt forbids automated reading are not read.
import { assess, carryOver, judged, companyLink, roleFor, plain, validHTTPS } from "./policy.mjs";
import { readPublicPage, BlockedError } from "./page-reader.mjs";
import { jobObjects } from "./lead-intake.mjs";
import { parseATSUrl, inspectATSRequisition } from "./providers.mjs";
import { officialJob, judgePosting, isEmployerPage, aiPostings } from "./lead-research.mjs";
import { addCompany, notAnEmployerSite, isJobSite, withEmployerCheck } from "./company-finder.mjs";
import { tenantOf, kekaOrganisation, RateLimited } from "./hiring-systems.mjs";
import { recordSource } from "./collection.mjs";
import { spendSearch } from "./search-budget.mjs";
import feeds from "../config/lead-feeds.json" with { type: "json" };

const DAY = 24 * 60 * 60 * 1000;
const pause = (env) => new Promise((resolve) =>
  setTimeout(resolve, env.FIRSTROLE_PAGE_PAUSE_MS === undefined ? 1200 : Number(env.FIRSTROLE_PAGE_PAUSE_MS)));
const anchors = (html, base) => [...String(html).matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
  .map((match) => {
    try {
      return { url: new URL(match[1].replace(/&amp;/g, "&"), base).href, text: plain(match[2]).slice(0, 80) };
    } catch {
      return null;
    }
  }).filter(Boolean);

const postWords = /recruit|off-?campus|hiring|drive|job|career|fresher|engineer|developer|analyst|trainee|walk-?in|opening/i;
const notPost = /^(?:category|tag|page|author|about|contact|privacy|disclaimer|terms|wp-|feed|latest|search)/i;

// Addresses on a blog's list page that look like single job posts.
export function postLinks(html, listingUrl) {
  const host = new URL(listingUrl).hostname.replace(/^www\./, "");
  const found = new Set();
  for (const { url } of anchors(html, listingUrl)) {
    const link = new URL(url);
    link.search = "";
    const parts = link.pathname.split("/").filter(Boolean);
    if (link.hostname.replace(/^www\./, "") !== host || !parts.length || parts.length > 3) continue;
    if (notPost.test(parts[0]) || parts.at(-1).length < 12 || !postWords.test(link.pathname)) continue;
    if (link.href.replace(/\/$/, "") === listingUrl.replace(/\/$/, "")) continue;
    link.protocol = "https:";
    found.add(link.href);
  }
  // Posts about one employer ("ibm-off-campus-drive-2027") before list pages ("jobs-in-chennai").
  const single = (url) => /recruitment|off-?campus-drive|hiring|walk-?in-drive|-20\d\d/i.test(new URL(url).pathname) &&
    !/^\/(?:jobs-|career-|off-campus-drives?\/?$|.*\/(?:work-from-home|jobs-in-))/i.test(new URL(url).pathname) ? 0 : 1;
  return [...found].sort((a, b) => single(a) - single(b));
}

const applyWords = /\b(?:apply|click here|official|register|careers?)\b/i;
const notApply = /(?:^|\.)(?:google\.[a-z.]+|forms\.gle|goo\.gl|play\.google\.com|apple\.com|pinterest\.[a-z.]+|wp\.com|wordpress\.(?:com|org)|gravatar\.com|microsoft\.com|office\.com)$/i;

// The employers' own pages a post sends applicants to.
export function employerLinks(html, postUrl) {
  const host = new URL(postUrl).hostname.replace(/^www\./, "");
  const found = new Set();
  for (const { url, text } of anchors(html, postUrl)) {
    if (!validHTTPS(url) || !applyWords.test(text) || text.length > 60) continue;
    const link = new URL(url);
    if (link.hostname.replace(/^www\./, "") === host || !companyLink(url) || notAnEmployerSite(url) || notApply.test(link.hostname)) continue;
    found.add(url);
  }
  return [...found].slice(0, 3);
}

// A readable name for a hiring-system board: "brillio-2" → "Brillio".
const boardName = (board) => String(board).replace(/[-_]?\d+$/, "").replace(/[-_]+/g, " ").trim()
  .replace(/\b[a-z]/g, (letter) => letter.toUpperCase()) || String(board);

async function store(db, env, job, { feed, postUrl, now }) {
  const existing = await db.prepare("SELECT status, payload FROM jobs WHERE id=?").bind(job.id).first();
  if (existing?.status === "verified") return "already-live";
  // Judged at the moment of reading, not against the time the run started.
  // A company this route found is confirmed once as an employer before its jobs are shown.
  let next = judged(await withEmployerCheck(db, carryOver(existing ? JSON.parse(existing.payload) : null,
    { ...job, foundBy: "lead-feed", origin: `feed:${feed}`, discoveryUrl: job.discoveryUrl || postUrl }, now), job.officialUrl));
  if (env.FIRSTROLE_AUTO_APPROVE_OFFICIAL === "1" && next.eligibleForApproval)
    next = judged({ ...next, staffReviewed: true, reviewedBy: "auto-official-policy" });
  await db.prepare(`INSERT INTO jobs (id,status,checked_at,payload) VALUES (?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET status=excluded.status,checked_at=excluded.checked_at,payload=excluded.payload`)
    .bind(next.id, next.status, next.checkedAt, JSON.stringify(next)).run();
  await recordSource(db, next.id, next.officialUrl, "official");
  await recordSource(db, next.id, postUrl, "fresher-blog");
  return next.status === "verified" ? "published" : next.status === "rejected" ? "not-a-job" : "held";
}

// Reads one employer page a blog post linked to. Returns what came of it.
export async function followEmployerLink(db, env, url, { feed, postUrl, hint = "", spend = async () => false, now = Date.now() }) {
  // A company's account on a hiring system: the company joins the watched list and
  // the company checker reads its whole list within the hour.
  const tenant = tenantOf(url);
  if (tenant?.system === "keka") {
    const organisation = await kekaOrganisation(tenant.tenant, env);
    if (!organisation.exists) return "not-a-job";
    await addCompany(db, { name: organisation.name, website: tenant.origin + "/", careersUrl: tenant.careersUrl, source: "feed" });
    return "company-added";
  }
  const board = parseATSUrl(url);
  if (board) {
    const name = boardName(board.board);
    await addCompany(db, { name, website: board.careerUrl, careersUrl: board.careerUrl, source: "feed" });
    const job = await inspectATSRequisition(board.provider, board.board, board.id, name, board.careerUrl);
    if (!job.track) return "not-a-job";
    return store(db, env, { ...job, ...assess(job) }, { feed, postUrl, now });
  }
  const page = await readPublicPage(url, env);
  // A link that ends on a job site (its own pages say so) is not an employer's page.
  if (isJobSite(page.html, page.url)) return "not-a-job";
  let postings = jobObjects(page.html).filter((posting) => typeof posting?.title === "string");
  // No structured data: the AI reads the page, within its daily limit.
  if (!postings.length && hint) postings = await aiPostings(page, env, hint, spend);
  let best = "not-a-job";
  for (const posting of postings.slice(0, 3)) {
    const organisation = String(posting.hiringOrganization?.name || "").trim();
    // The page must be the named employer's own: a copy on another site proves nothing.
    if (!organisation || !isEmployerPage(page.url, organisation)) continue;
    if (!roleFor(posting.title, plain(posting.description || ""))) continue;
    if (judgePosting(posting, page.url, organisation).outcome === "rejected") continue;
    const job = await officialJob(page, posting, organisation, env, postUrl);
    await addCompany(db, { name: organisation, website: new URL(page.url).origin + "/", source: "feed" });
    const result = await store(db, env, job, { feed, postUrl, now });
    if (result === "published" || (result === "held" && best !== "published") || best === "not-a-job") best = result;
  }
  return best;
}

// Reads each blog's list pages and follows the new posts, a few per run.
export async function readLeadFeeds(db, env, { now = Date.now(), postsPerFeed = 8, budgetMs = 6 * 60_000, list = feeds } = {}) {
  const counts = { feeds: 0, posts: 0, links: 0, published: 0, held: 0, companies: 0, blocked: 0, noLink: 0, errors: 0 };
  const started = Date.now();
  const spend = async (kind, query) => (await spendSearch(db, env, kind, query, { now })).ok;
  const seen = async (url) => Boolean(await db.prepare("SELECT url FROM feed_posts WHERE url=?").bind(url).first());
  const remember = (url, feed, result) => db.prepare(`INSERT INTO feed_posts (url,feed,seen_at,result) VALUES (?,?,?,?)
    ON CONFLICT(url) DO UPDATE SET seen_at=excluded.seen_at,result=excluded.result`).bind(url, feed, now, result).run();
  for (const feed of list) {
    counts.feeds++;
    const fresh = [];
    for (const listing of feed.listings || []) {
      try {
        const page = await readPublicPage(listing, env, { render: "never" });
        for (const url of postLinks(page.html, page.url))
          if (!fresh.includes(url) && !(await seen(url))) fresh.push(url);
      } catch (error) {
        if (error instanceof BlockedError) counts.blocked++;
        else counts.errors++;
      }
      await pause(env);
    }
    for (const postUrl of fresh.slice(0, postsPerFeed)) {
      if (Date.now() - started > budgetMs) return counts;
      counts.posts++;
      let result = "no-link";
      try {
        const post = await readPublicPage(postUrl, env, { render: "never" });
        const links = employerLinks(post.html, post.url);
        const hint = plain(post.html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || "").slice(0, 120);
        if (!links.length) counts.noLink++;
        for (const link of links) {
          counts.links++;
          await pause(env);
          let outcome;
          try {
            outcome = await followEmployerLink(db, env, link, { feed: feed.name, postUrl, hint, spend, now });
          } catch (error) {
            // A hiring system asking us to slow down: the post is tried again next run.
            if (error instanceof RateLimited) throw error;
            outcome = error instanceof BlockedError ? "blocked" : "error";
          }
          if (outcome === "published") counts.published++;
          else if (outcome === "held") counts.held++;
          else if (outcome === "company-added") counts.companies++;
          else if (outcome === "blocked") counts.blocked++;
          else if (outcome === "error") counts.errors++;
          const rank = ["no-link", "error", "blocked", "not-a-job", "already-live", "company-added", "held", "published"];
          if (rank.indexOf(outcome) > rank.indexOf(result)) result = outcome;
        }
      } catch (error) {
        if (error instanceof RateLimited) continue;
        result = error instanceof BlockedError ? "blocked" : "error";
        counts.errors++;
      }
      await remember(postUrl, feed.name, result);
      await pause(env);
    }
  }
  await db.prepare("DELETE FROM feed_posts WHERE seen_at<?").bind(now - 120 * DAY).run();
  return counts;
}
