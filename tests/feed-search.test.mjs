import assert from "node:assert/strict";
import test from "node:test";
import { matchesJobSearch } from "../src/data.js";

test("verified jobs can be found through their track and employer terminology", () => {
  const job = {
    title: "Associate Data Scientist (W)",
    track: "Data Science",
    company: "V4C.ai",
    description: "Knowledge of Python, machine learning and JavaScript.",
  };
  assert.equal(matchesJobSearch(job, "  Data Science "), true);
  assert.equal(matchesJobSearch(job, "v4c.ai machine learning"), true);
  assert.equal(matchesJobSearch(job, "Java"), false);
  assert.equal(matchesJobSearch(job, "JavaScript"), true);
});
