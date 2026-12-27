// Every paid web search is recorded here before it is sent. Each kind of search
// has its own daily limit (India day), so discovery and the research agent cannot
// starve each other or run up the bill.
import { digest } from "./policy.mjs";

const DAY = 24 * 60 * 60 * 1000;
const IST = 330 * 60 * 1000;
// "ai" counts paid AI page reads and "companies" the searches that find new
// employers; both share this ledger with the web searches.
// AI page reads are cheap (one short page each) and are what lets the agent read
// small companies' careers pages, so they get the largest daily allowance.
// "agent" counts job pages the Claude research agent hands in through MCP.
// A month of numbers showed where paid searches pay off: 1,518 discovery searches
// and 1,320 research searches led to one live job between them, while the few
// company searches fed the watched list that most jobs come from. So searches for
// companies get the larger share, and the total is lower than before (90 a day,
// was 150).
const DEFAULT_LIMITS = { discovery: 20, research: 30, companies: 40, ai: 150, agent: 400, agentPages: 2000 };
const LIMIT_SETTINGS = {
  discovery: "FIRSTROLE_DISCOVERY_SEARCHES_PER_DAY",
  research: "FIRSTROLE_RESEARCH_SEARCHES_PER_DAY",
  companies: "FIRSTROLE_COMPANY_SEARCHES_PER_DAY",
  ai: "FIRSTROLE_AI_PAGES_PER_DAY",
  agent: "FIRSTROLE_AGENT_SUBMISSIONS_PER_DAY",
  agentPages: "FIRSTROLE_AGENT_PAGES_PER_DAY",
};

export function searchLimit(env, kind) {
  const value = Number(env[LIMIT_SETTINGS[kind]]);
  return Number.isInteger(value) && value >= 0 ? value : DEFAULT_LIMITS[kind];
}

export function indiaDayStart(now = Date.now()) {
  return Math.floor((now + IST) / DAY) * DAY - IST;
}

// Reserves one search. The count and the insert are one statement, so parallel
// workers cannot pass the limit together. With repeatWithinMs, a query already
// sent in that window is not sent again. cap lowers the day's limit for this
// caller, so part of the allowance stays for others.
export async function spendSearch(db, env, kind, query, { repeatWithinMs = 0, now = Date.now(), cap } = {}) {
  const key = await digest(query);
  if (repeatWithinMs) {
    const recent = await db.prepare("SELECT id FROM search_log WHERE query_key=? AND created_at>? LIMIT 1")
      .bind(key, now - repeatWithinMs).first();
    if (recent) return { ok: false, reason: "repeat" };
  }
  const result = await db.prepare(`INSERT INTO search_log (query_key,kind,query,created_at)
    SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM search_log WHERE kind=? AND created_at>=?) < ?`)
    .bind(key, kind, query.slice(0, 500), now, kind, indiaDayStart(now),
      cap === undefined ? searchLimit(env, kind) : Math.min(searchLimit(env, kind), cap)).run();
  return result.meta.changes ? { ok: true } : { ok: false, reason: "budget" };
}

export async function searchUsage(db, env, now = Date.now()) {
  const rows = (await db.prepare(`SELECT kind,
      SUM(CASE WHEN created_at>=? THEN 1 ELSE 0 END) AS today,
      COUNT(*) AS month
    FROM search_log WHERE created_at>=? GROUP BY kind`)
    .bind(indiaDayStart(now), now - 30 * DAY).all()).results;
  return Object.fromEntries(Object.keys(DEFAULT_LIMITS).map((kind) => {
    const row = rows.find((item) => item.kind === kind);
    return [kind, { today: row?.today || 0, limit: searchLimit(env, kind), last30Days: row?.month || 0 }];
  }));
}
