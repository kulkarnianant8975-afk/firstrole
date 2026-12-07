import test from "node:test";
import assert from "node:assert/strict";
import { verifyExtraction, extractJobs, aiConfigured } from "../server/ai-reader.mjs";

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
  assert.equal(body.model, "claude-opus-5-5");
  assert.equal(body.fallbacks, "default");
  assert.equal(body.output_config.format.type, "json_schema");
  assert.match(body.messages[0].content, /<page url="https:\/\/example.com\/careers">/);
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].experienceQuote, "Experience: 0-1 years.");
});
