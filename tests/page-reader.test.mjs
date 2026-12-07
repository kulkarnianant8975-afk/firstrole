import test from "node:test";
import assert from "node:assert/strict";
import { robotsAllows, fetchPage, looksEmpty, BlockedError } from "../server/page-reader.mjs";

test("robots.txt rules: own group wins, longest rule decides, allow wins ties", () => {
  const robots = `User-agent: *\nDisallow: /private\nAllow: /private/jobs\n\nUser-agent: BadBot\nDisallow: /`;
  assert.equal(robotsAllows(robots, "/careers"), true);
  assert.equal(robotsAllows(robots, "/private/team"), false);
  assert.equal(robotsAllows(robots, "/private/jobs/1"), true);
  assert.equal(robotsAllows(robots, "/careers", "BadBot"), false);
  const named = `User-agent: *\nDisallow: /\n\nUser-agent: FirstRoleBot\nAllow: /careers\nDisallow: /`;
  assert.equal(robotsAllows(named, "/careers/java"), true);
  assert.equal(robotsAllows(named, "/blog"), false);
  assert.equal(robotsAllows("User-agent: *\nDisallow:", "/anything"), true);
  assert.equal(robotsAllows("User-agent: *\nDisallow: /*.pdf$", "/files/a.pdf"), false);
  assert.equal(robotsAllows("User-agent: *\nDisallow: /*.pdf$", "/files/a.pdf.html"), true);
});

test("pages that robots.txt forbids, or that refuse bots, are not read", async (t) => {
  const asked = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = String(input);
    asked.push([url, init?.headers?.["User-Agent"]]);
    if (url === "https://closed.example/robots.txt") return new Response("User-agent: *\nDisallow: /");
    if (url === "https://refuse.example/robots.txt") return new Response("", { status: 404 });
    if (url === "https://refuse.example/careers") return new Response("no", { status: 429 });
    return new Response("not found", { status: 404 });
  });
  await assert.rejects(fetchPage("https://closed.example/careers"), BlockedError);
  assert.equal(asked.some(([url]) => url === "https://closed.example/careers"), false);
  await assert.rejects(fetchPage("https://refuse.example/careers"), BlockedError);
  assert.match(asked.find(([url]) => url === "https://refuse.example/careers")[1], /FirstRoleBot/);
});

test("an empty JavaScript shell is recognised", () => {
  assert.equal(looksEmpty('<html><body><div id="root"></div><script>' + "x".repeat(5000) + "</script></body></html>"), true);
  assert.equal(looksEmpty("<html><body><p>" + "We are hiring Java developers in Pune. ".repeat(20) + "</p></body></html>"), false);
});
