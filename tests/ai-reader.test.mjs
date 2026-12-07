import test from "node:test";
import assert from "node:assert/strict";
import { verifyExtraction, extractJobs, aiConfigured, aiAvailable, QuotaError } from "../server/ai-reader.mjs";

const page = "Careers at Example. Junior Java Developer, Pune. Freshers are welcome to apply for this full-time role. " +
  "You will build Spring Boot services with our team and learn code review. Experience: 0-1 years.";

test("only text that really is on the page survives", () => {
  const good = { title: "Junior Java Developer", company: "Example", location: "Pune", employment_type: "Full-time", url: "",
    experience_quote: "Experience: 0-1 years.",
    excerpt: "Freshers are welcome to apply for this full-time role. You will build Spring Boot services with our team" };
  assert.equal(verifyExtraction([good], page, []).length, 1);
  assert.equal(verifyExtraction([{ ...good, experience_quote: "No experience needed at all." }], page, []).length, 0);
  assert.equal(verifyExtraction([{ ...good, excerpt: "Freshers are welcome. Great pay and no experience required for this full-time job." }], page, []).length, 0);
  assert.equal(verifyExtraction([{ ...good, title: "Senior Architect" }], page, []).length, 0);
  assert.equal(verifyExtraction([{ ...good, url: "https://evil.example/x" }], page, [])[0].url, null);
});

test("extractJobs asks Claude for JSON and drops invented quotes", async (t) => {
  assert.equal(aiConfigured({}), false);
  let body;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    assert.match(String(input), /api\.anthropic\.com\/v1\/messages/);
    body = JSON.parse(init.body);
    return Response.json({
      id: "msg_1", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 10 },
      content: [{ type: "text", text: JSON.stringify({ jobs: [
        { title: "Junior Java Developer", company: "Example", location: "Pune", employment_type: "Full-time", url: "",
          experience_quote: "Experience: 0-1 years.", excerpt: "Freshers are welcome to apply for this full-time role. You will build Spring Boot services" },
        { title: "Junior Java Developer", company: "Example", location: "Pune", employment_type: "", url: "",
          experience_quote: "Freshers with no experience are guaranteed a job.", excerpt: "Freshers are welcome to apply for this full-time role. You will build Spring Boot services" },
      ] }) }],
    });
  });
  const result = await extractJobs({ url: "https://example.com/careers", html: `<p>${page}</p>` },
    { ANTHROPIC_API_KEY: "test" }, { hint: "Junior Java Developer" });
  assert.equal(body.model, "claude-haiku-5-5");
  assert.equal(body.fallbacks, undefined);
  assert.equal(body.output_config.format.type, "json_schema");
  assert.match(body.messages[0].content, /<page url="https:\/\/example.com\/careers">/);
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].experienceQuote, "Experience: 0-1 years.");
});

const job = { title: "Junior Java Developer", company: "Example", location: "Pune", employment_type: "Full-time", url: "",
  experience_quote: "Experience: 0-1 years.", excerpt: "Freshers are welcome to apply for this full-time role. You will build Spring Boot services" };
const geminiReply = () => Response.json({ candidates: [{ finishReason: "STOP",
  content: { parts: [{ text: JSON.stringify({ jobs: [job] }) }] } }] });
const claudeReply = (model) => Response.json({ id: "m", type: "message", role: "assistant", model, stop_reason: "end_turn",
  usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text: JSON.stringify({ jobs: [job] }) }] });
const pageInput = { url: "https://example.com/careers", html: `<p>${page}</p>` };

test("Gemini is tried first, with its key in a header and a JSON schema", async (t) => {
  let call;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    call = { url: String(input), init };
    return geminiReply();
  });
  const result = await extractJobs(pageInput, { GEMINI_API_KEY: "g-key", ANTHROPIC_API_KEY: "c-key" });
  assert.equal(result.provider, "gemini");
  assert.equal(result.jobs.length, 1);
  assert.match(call.url, /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-3\.5-flash-lite:generateContent$/);
  assert.equal(call.init.headers["x-goog-api-key"], "g-key");
  assert.equal(call.url.includes("g-key"), false);
  assert.equal(JSON.parse(call.init.body).generationConfig.responseMimeType, "application/json");
});

test("when Gemini's quota ends, Claude takes over; when both end, reading waits for tomorrow", async (t) => {
  const asked = [];
  let claudeLimited = false;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = String(input);
    asked.push(url.includes("googleapis") ? "gemini" : "claude");
    if (url.includes("googleapis")) return Response.json({ error: { status: "RESOURCE_EXHAUSTED" } }, { status: 429 });
    if (claudeLimited) return Response.json({ type: "error", error: { type: "rate_limit_error", message: "limit" } }, { status: 429 });
    return claudeReply(JSON.parse(init.body).model);
  });
  const env = { GEMINI_API_KEY: "g", ANTHROPIC_API_KEY: "c" };
  const now = Date.parse("2026-12-08T06:00:00Z");
  const first = await extractJobs(pageInput, env, { now });
  assert.equal(first.provider, "claude");
  // Gemini is not asked again today.
  asked.length = 0;
  await extractJobs(pageInput, env, { now: now + 1000 });
  assert.deepEqual(asked, ["claude"]);
  claudeLimited = true;
  await assert.rejects(extractJobs(pageInput, env, { now: now + 2000 }), QuotaError);
  assert.equal(aiAvailable(env, now + 3000), false);
  // After midnight India time both are tried again.
  assert.equal(aiAvailable(env, Date.parse("2026-12-08T18:31:00Z")), true);
});

test("a busy Gemini is retried, then the page goes to Claude without using up Gemini for the day", async (t) => {
  let geminiCalls = 0;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    if (String(input).includes("googleapis")) {
      geminiCalls++;
      return Response.json({ error: { status: "UNAVAILABLE" } }, { status: 503 });
    }
    return claudeReply(JSON.parse(init.body).model);
  });
  const env = { GEMINI_API_KEY: "g2", ANTHROPIC_API_KEY: "c2" };
  const now = Date.parse("2026-12-09T06:00:00Z");
  const result = await extractJobs(pageInput, env, { now, retryDelays: [0, 0] });
  assert.equal(result.provider, "claude");
  assert.equal(geminiCalls, 3);
  assert.equal(aiAvailable({ GEMINI_API_KEY: "g2" }, now + 1000), true);
});
