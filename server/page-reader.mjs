// Reads public web pages for the research agent and the company finder.
// Every read honours robots.txt, names itself honestly, and gives up when a site
// refuses (403/429) instead of retrying or disguising itself. Pages that build
// their content with JavaScript can be opened in a headless browser, when one is
// configured, under the same rules.
import { plain, validHTTPS } from "./policy.mjs";

export const BOT_NAME = "FirstRoleBot";
export const BOT_AGENT = `Mozilla/5.0 (compatible; ${BOT_NAME}/1.0; +https://firstrole.pioneersdma.in)`;
const MAX_BYTES = 3_000_000;
const ROBOTS_TTL = 12 * 60 * 60 * 1000;
const robotsCache = new Map();

export class BlockedError extends Error {}

// Groups that name this bot win over "*". The longest matching rule decides;
// Allow wins a tie.
export function robotsAllows(robotsText, path, agent = BOT_NAME) {
  const groups = [];
  let current = null;
  let lastWasAgent = false;
  for (const raw of String(robotsText).split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const match = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!match) continue;
    const [, field, value] = match;
    const key = field.toLowerCase();
    if (key === "user-agent") {
      if (!lastWasAgent) groups.push((current = { agents: [], rules: [] }));
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (current && (key === "allow" || key === "disallow"))
      current.rules.push({ allow: key === "allow", path: value });
  }
  const name = agent.toLowerCase();
  const own = groups.filter((group) => group.agents.some((item) => item !== "*" && name.includes(item)));
  const rules = (own.length ? own : groups.filter((group) => group.agents.includes("*")))
    .flatMap((group) => group.rules)
    .filter((rule) => rule.path !== "" || rule.allow);
  let best = null;
  for (const rule of rules) {
    const pattern = new RegExp("^" + rule.path
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\\\$$/, "$"));
    if (!pattern.test(path)) continue;
    const length = rule.path.length;
    if (!best || length > best.length || (length === best.length && rule.allow)) best = { allow: rule.allow, length };
  }
  return best ? best.allow : true;
}

export async function allowedByRobots(url) {
  const { origin, pathname, search } = new URL(url);
  let entry = robotsCache.get(origin);
  if (!entry || Date.now() - entry.at > ROBOTS_TTL) {
    let text = "";
    let unreachable = false;
    try {
      const response = await fetch(origin + "/robots.txt", {
        redirect: "follow",
        headers: { "User-Agent": BOT_AGENT },
        signal: AbortSignal.timeout(8000),
      });
      // A missing robots.txt allows everything; a failing server allows nothing for now.
      if (response.ok) text = (await response.text()).slice(0, 500_000);
      else if (response.status >= 500) unreachable = true;
    } catch {
      unreachable = true;
    }
    entry = { at: Date.now(), text, unreachable };
    robotsCache.set(origin, entry);
  }
  return !entry.unreachable && robotsAllows(entry.text, pathname + search);
}

// Plain HTTPS read. Redirects are followed only to safe public addresses, each
// checked against robots.txt.
export async function fetchPage(url) {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    if (!validHTTPS(current)) throw new Error("Unsafe or invalid page address.");
    if (!(await allowedByRobots(current))) throw new BlockedError("The site's robots.txt does not allow this page.");
    const response = await fetch(current, {
      redirect: "manual",
      headers: { "User-Agent": BOT_AGENT, Accept: "text/html" },
      signal: AbortSignal.timeout(12000),
    });
    if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
      current = new URL(response.headers.get("location"), current).href;
      continue;
    }
    if (response.status === 401 || response.status === 403 || response.status === 429)
      throw new BlockedError(`The site refused automated reading (HTTP ${response.status}).`);
    if (!response.ok) throw new Error(`Page returned HTTP ${response.status}.`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let html = "", size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) {
        await reader.cancel();
        break;
      }
      html += decoder.decode(value, { stream: true });
    }
    return { url: current, html, via: "fetch" };
  }
  throw new Error("Too many redirects.");
}

// A page whose visible text is tiny is usually an empty shell filled in by JavaScript.
export function looksEmpty(html) {
  const body = String(html).replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<style\b[\s\S]*?<\/style>/gi, " ");
  return plain(body).length < 400;
}

let browserPromise = null;
let openPages = 0;
const waiting = [];
const MAX_PAGES = 2;

async function browser(env) {
  browserPromise ??= import("playwright-core").then(({ chromium }) =>
    chromium.launch({
      executablePath: env.FIRSTROLE_BROWSER_PATH,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
    })).catch((error) => {
    browserPromise = null;
    throw error;
  });
  return browserPromise;
}

export async function closeBrowser() {
  const pending = browserPromise;
  browserPromise = null;
  if (pending) await (await pending).close().catch(() => {});
}

export function browserConfigured(env) {
  return Boolean(env.FIRSTROLE_BROWSER_PATH);
}

// Opens the page in headless Chromium, at most two pages at once, without images,
// fonts or media. Every request the page makes must be public HTTPS.
export async function renderPage(url, env) {
  if (!browserConfigured(env)) throw new Error("No headless browser is configured.");
  if (!validHTTPS(url)) throw new Error("Unsafe or invalid page address.");
  if (!(await allowedByRobots(url))) throw new BlockedError("The site's robots.txt does not allow this page.");
  if (openPages >= MAX_PAGES) await new Promise((resolve) => waiting.push(resolve));
  openPages++;
  let context;
  try {
    context = await (await browser(env)).newContext({ userAgent: BOT_AGENT, javaScriptEnabled: true });
    const page = await context.newPage();
    await page.route("**/*", (route) => {
      const request = route.request();
      if (["image", "font", "media"].includes(request.resourceType()) || !validHTTPS(request.url()))
        return route.abort();
      return route.continue();
    });
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
    const status = response?.status() || 0;
    if (status === 401 || status === 403 || status === 429)
      throw new BlockedError(`The site refused automated reading (HTTP ${status}).`);
    if (status >= 400) throw new Error(`Page returned HTTP ${status}.`);
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    const finalUrl = page.url();
    if (!validHTTPS(finalUrl)) throw new Error("The page moved to an unsafe address.");
    const html = (await page.content()).slice(0, MAX_BYTES);
    return { url: finalUrl, html, via: "browser" };
  } finally {
    await context?.close().catch(() => {});
    openPages--;
    waiting.shift()?.();
  }
}

// Plain read first; the browser only when the plain page is an empty shell.
export async function readPublicPage(url, env = {}, { render = "auto" } = {}) {
  const page = await fetchPage(url);
  if (render === "never" || !browserConfigured(env) || (render === "auto" && !looksEmpty(page.html)))
    return page;
  try {
    return await renderPage(page.url, env);
  } catch (error) {
    if (error instanceof BlockedError) throw error;
    return page;
  }
}
