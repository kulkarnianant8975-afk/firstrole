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
import { isCourseSite } from "../server/providers.mjs";
test("web discovery skips course sellers but keeps job boards and employers", () => {
  for (const url of ["https://www.upgrad.com/blog/java-jobs", "https://intellipaat.com/x", "https://www.guvi.in/jobs",
    "https://bostoninstituteofanalytics.org/a", "https://skillcureacademy.com/b", "https://www.learnbay.co/c"])
    assert.equal(isCourseSite(url), true, url);
  for (const url of ["https://www.naukri.com/job-listings-x", "https://internshala.com/job/detail/x",
    "https://www.linkedin.com/jobs/view/1/", "https://jobs.lever.co/meesho/1", "https://www.freshersworld.com/jobs/x",
    "https://careers.cognizant.com/x", "https://www.devanshedutech.com/careers"])
    assert.equal(isCourseSite(url), false, url);
});
