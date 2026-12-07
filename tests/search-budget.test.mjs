import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { spendSearch, searchUsage, indiaDayStart } from "../server/search-budget.mjs";

function db() {
  const sql = new DatabaseSync(":memory:");
  for (const file of readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort())
    sql.exec(readFileSync("drizzle/" + file, "utf8"));
  return {
    prepare(q) {
      let args = [];
      const s = {
        bind(...v) { args = v; return s; },
        async all() { return { results: sql.prepare(q).all(...args) }; },
        async first() { return sql.prepare(q).get(...args) || null; },
        async run() { return { meta: { changes: sql.prepare(q).run(...args).changes } }; },
      };
      return s;
    },
  };
}

test("each kind has its own daily limit that resets at midnight India time", async () => {
  const d = db();
  const env = { FIRSTROLE_RESEARCH_SEARCHES_PER_DAY: "2" };
  const now = Date.parse("2026-12-07T10:00:00Z");
  const spent = await Promise.all([1, 2, 3].map((n) => spendSearch(d, env, "research", "q" + n, { now })));
  // Parallel callers may finish in any order; exactly the limit gets through.
  assert.equal(spent.filter((t) => t.ok).length, 2);
  assert.equal((await spendSearch(d, env, "discovery", "q4", { now })).ok, true);
  assert.equal(indiaDayStart(now), Date.parse("2026-12-06T18:30:00Z"));
  const usage = await searchUsage(d, env, now);
  assert.deepEqual([usage.research.today, usage.research.limit, usage.discovery.today], [2, 2, 1]);
  assert.equal((await spendSearch(d, env, "research", "q5", { now: Date.parse("2026-12-07T18:31:00Z") })).ok, true);
});

test("a repeated discovery query is not sent again within the window", async () => {
  const d = db();
  const now = Date.now();
  const window = 20 * 60 * 60 * 1000;
  assert.equal((await spendSearch(d, {}, "discovery", "same", { repeatWithinMs: window, now })).ok, true);
  assert.deepEqual(await spendSearch(d, {}, "discovery", "same", { repeatWithinMs: window, now: now + 1000 }),
    { ok: false, reason: "repeat" });
  assert.equal((await spendSearch(d, {}, "discovery", "same", { repeatWithinMs: window, now: now + window + 1 })).ok, true);
});
