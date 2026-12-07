import test from "node:test";
import assert from "node:assert/strict";
import { assess, visible, roleFor, MAX_AGE } from "../server/policy.mjs";
const now = 1800000000000;
const good = () => ({
  title: "Java Developer",
  track: "Java Developer",
  description:
    "Full-time. Freshers are welcome. No prior experience is required. Java and SQL skills.",
  employment: "Full-time",
  official: true,
  sourceLinked: true,
  independentCheck: true,
  active: true,
  checkedAt: now,
  staffReviewed: true,
  indiaEligible: true,
});
test("accepts explicit zero experience only with all evidence", () =>
  assert.equal(assess(good(), now).status, "verified"));
for (const [name, change] of Object.entries({
  missingSource: { official: false },
  wrongCompany: { sourceLinked: false },
  noRecheck: { independentCheck: false },
  closed: { active: false },
  missingStaffReview: { staffReviewed: false },
  stale: { checkedAt: now - MAX_AGE - 1 },
  futureClock: { checkedAt: now + 60001 },
  unknownGeography: { indiaEligible: false },
}))
  test(name + " is hidden", () =>
    assert.notEqual(assess({ ...good(), ...change }, now).status, "verified"),
  );
for (const text of [
  "0–2 years of experience",
  "0 to 1 years experience",
  "Minimum 2 years of experience",
  "one year of professional experience",
  "6 months of work experience",
  "Freshers are not eligible",
  "Experienced candidates only",
  "Prior professional experience required",
])
  test("holds contradictory evidence: " + text, () =>
    assert.notEqual(
      assess({ ...good(), description: good().description + " " + text }, now)
        .status,
      "verified",
    ),
  );
test("entry-level title alone does not prove eligibility", () =>
  assert.equal(
    assess(
      {
        ...good(),
        title: "Entry Level Java Developer",
        description: "Full-time Java development role.",
      },
      now,
    ).status,
    "review",
  ));
test("excludes senior title", () =>
  assert.equal(
    assess({ ...good(), title: "Senior Java Developer" }, now).status,
    "rejected",
  ));
test("excludes internships", () =>
  assert.equal(
    assess({ ...good(), employment: "Internship" }, now).status,
    "rejected",
  ));
test("does not confuse JavaScript with Java", () =>
  assert.equal(roleFor("JavaScript Developer", "React"), null));
test("expired verified record is suppressed at read time", () =>
  assert.equal(
    visible({ ...good(), status: "verified" }, now + MAX_AGE + 1),
    false,
  ));
for (const phrase of [
  "Open to recent graduates.",
  "Ideal for 2025 batch passouts.",
  "Graduate Engineer Trainee program.",
  "We are hiring freshers for our Pune office.",
  "Campus hiring for the 2026 batch. Experience with Spring Boot 2.0+ is a plus.",
  "Open to freshers.",
]) {
  test("accepts standard fresher/graduate phrasing: " + phrase, () =>
    assert.equal(
      assess({ ...good(), description: "Full-time India role. " + phrase }, now).status,
      "verified",
    ),
  );
}
for (const phrase of [
  "This role is not for freshers.",
  "We are not hiring freshers for this role.",
  "Freshers need not apply.",
  "Campus hiring is not applicable. Lateral hires only.",
  "0+ years of experience.",
  "You will mentor new graduates joining the team.",
  "Responsible for onboarding university graduates.",
  "You will mentor new graduates. Three-plus years building services.",
  "Freshers are welcome. Strong background in distributed systems over the past decade.",
  "Freshers are welcome. 2+ yrs of experience with Java.",
]) {
  test("holds negated or experienced phrasing: " + phrase, () =>
    assert.notEqual(
      assess({ ...good(), description: "Full-time India role. " + phrase }, now).status,
      "verified",
    ),
  );
}
for (const title of [
  "Python Graduate Recruiter",
  "Java Developer Advocate",
  "Associate, Java Platform Support",
  "Graduate Trainee - Python (Sales Ops)",
  "Data Science Trainer",
])
  test("non-engineering title is outside the tracks: " + title, () =>
    assert.equal(roleFor(title, "Java Python"), null));
for (const [title, track] of [
  ["Associate Software Engineer", "Java Developer"],
  ["Python Developer Trainee", "Python Developer"],
  ["Marketing Data Analyst", "Data Analyst"],
  ["Graduate Data Scientist", "Data Science"],
])
  test("engineering title keeps its track: " + title, () =>
    assert.equal(roleFor(title, "Java"), track));
