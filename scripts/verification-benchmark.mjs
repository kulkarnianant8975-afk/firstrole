import { readFile } from "node:fs/promises";
import { env } from "./runtime-env.mjs";
import { assess } from "../server/policy.mjs";
import { inspectOne, registry } from "../server/providers.mjs";

const cases = JSON.parse(await readFile(new URL("../config/verification-benchmark.json", import.meta.url)));
const companies = registry(env);
const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const results = [];
for (const example of cases) {
  const company = companies.find(source => source.company === example.company);
  const expected = (example.postedDate && example.postedDate > today) ||
    (example.closingDate && example.closingDate < today) ? "held" : example.expected;
  try {
    if (!company) throw new Error("Employer source is missing.");
    const job = await inspectOne(company, example.id);
    const decision = assess(job);
    const actual = decision.eligibleForApproval ? "eligible" : "held";
    results.push({
      company: example.company,
      title: job.title,
      track: example.track,
      officialUrl: job.officialUrl,
      expected,
      actual,
      passed: job.track === example.track && expected === actual,
      reason: decision.reason,
    });
  } catch (error) {
    results.push({ company: example.company, track: example.track, expected,
      actual: "unavailable", passed: false, reason: error.message });
  }
}
console.log(JSON.stringify({ date: today, passed: results.filter(result => result.passed).length,
  total: results.length, results }, null, 2));
if (results.some(result => !result.passed)) process.exitCode = 1;
