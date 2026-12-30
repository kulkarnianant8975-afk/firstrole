import test from "node:test";
import assert from "node:assert/strict";
import { assess, visible, roleFor, outsideTracks, MAX_AGE, LEAD_MAX_AGE } from "../server/policy.mjs";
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
  "0–4 years of experience",
  "0-5 yrs experience",
  "0–12 months of experience",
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
  assert.equal(roleFor("JavaScript Developer", "React"), "Web Developer"));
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
for (const phrase of ["Experience: 0-1 years.", "0 to 1 years experience", "0–1 yrs of work experience"])
  test("0–1 years counts as fresher-eligible: " + phrase, () =>
    assert.equal(
      assess({ ...good(), description: "Full-time India role. Java and SQL. " + phrase }, now).status,
      "verified",
    ));
const lead = () => ({
  title: "Software Engineer",
  company: "Example Startup",
  track: "Java Developer",
  description: "Software Engineer Example Startup Pune",
  discoveryUrl: "https://www.linkedin.com/jobs/view/123/",
  companyApplyUrl: "https://examplestartup.in/careers/software-engineer",
  official: false,
  reviewTier: "staff-checked",
  leadChecks: { linkOpen: true, companyReal: true, fresher: true, india: true },
  staffCheckedAt: now,
  checkedAt: now,
  status: "verified",
});
test("a staff-checked lead with all four checks is shown with its own label", () => {
  const decision = assess(lead(), now);
  assert.equal(decision.status, "verified");
  assert.equal(decision.reviewTier, "staff-checked");
  assert.equal(visible(lead(), now), true);
});
for (const [name, change] of Object.entries({
  missingCheck: { leadChecks: { linkOpen: true, companyReal: true, fresher: true } },
  notIndia: { leadChecks: { linkOpen: true, companyReal: true, fresher: true, india: false } },
  expired: { staffCheckedAt: now - LEAD_MAX_AGE - 1 },
  noLink: { discoveryUrl: "" },
  noCompanyLink: { companyApplyUrl: undefined },
  jobSiteCompanyLink: { companyApplyUrl: "https://www.naukri.com/job-listings-software-engineer-1" },
  noTrack: { track: null },
  experiencedSnippet: { description: "Software Engineer 2+ years of experience in Java" },
  seniorTitle: { title: "Senior Software Engineer" },
  internship: { title: "Software Engineer Intern" },
  notStaffChecked: { reviewTier: undefined },
}))
  test("staff-checked lead is hidden when " + name, () =>
    assert.equal(visible({ ...lead(), ...change }, now), false));
for (const title of ["Hi Anant,", "33 new jobs match your preferences.", "Mechanical Design Engineer",
  "HVAC Design Engineer", "Account Executive", "NVIDIA 2027 New College Graduate: GPU Architecture Engineering"])
  test("not an IT job for the tracks: " + title, () => assert.equal(outsideTracks(title), true));
for (const title of ["Software Engineer", "Associate Software Engineer", "Data Engineer", "SDE 1",
  "Python Developer Trainee", "Junior Data Analyst"])
  test("IT title worth a staff check: " + title, () => assert.equal(outsideTracks(title), false));
import { leadExclusion } from "../server/policy.mjs";
for (const lead of [
  { title: "[Remote] Backend Engineer | Build Scalable Systems", location: "Tokyo" },
  { title: "Developer Technology Engineer - New College Graduate 2027", location: "Shenzhen" },
  { title: "Staff Software Engineer", location: "Pune Division" },
  { title: "Software Engineer II", location: "Bengaluru" },
  { title: "Development Engineer 3", location: "Chennai" },
  { title: "Mechanical Design Engineer", location: "Pune" },
])
  test("lead kept out of the staff queue: " + lead.title + " / " + lead.location, () =>
    assert.notEqual(leadExclusion(lead), null));
for (const lead of [
  { title: "Associate Software Engineer", location: "Greater Bengaluru Area" },
  { title: "Python Developer", location: "Pune, Maharashtra, India" },
  { title: "Junior Data Analyst", location: "Remote" },
  { title: "SDE 1", location: "" },
  { title: "Graduate Engineer Trainee - Java", location: "Noida" },
])
  test("lead reaches the staff queue: " + lead.title + " / " + lead.location, () =>
    assert.equal(leadExclusion(lead), null));
for (const title of ["How to Become a Data Analyst in India in 2027 ?", "Data Analyst Salary in India: Fresher Offers by Role",
  "60+ Remote Data Analyst Jobs for Freshers in India (Nov 2026)", "Data Analyst Resume for Freshers: Format, Sample and Tips",
  "Data Science Training for Freshers in Bangalore", "Top Data Analytics Companies in India Hiring Freshers (2026 Guide)",
  "Data Analyst - Hyderabad - Sphinxhire Ai - 0 to 4 years of experience", "Java Developer 2-4 yrs"])
  test("article or experienced title is not a lead: " + title, () =>
    assert.notEqual(leadExclusion({ title, location: "" }), null));
for (const title of ["Data Analyst - Fresher", "Custom Software Engineer", "Java Developer (0-1 years)", "Python Developer 2026 batch"])
  test("vacancy title stays a lead: " + title, () => assert.equal(leadExclusion({ title, location: "Pune" }), null));
for (const title of ["Data Analytics Fresher Jobs - Find 59 Vacancies in Dec 2026", "Data Science Jobs in Delhi - 165 Vacancies in Nov 2026",
  "What Skills Do You Need for a Job in AI and Data Science", "Python Developer Jobs in November 2026 (9+ New) | HireDoor",
  "Top Data Science Jobs in Hyderabad for Freshers & Professionals - Skillfloor"])
  test("job-listing page is not a lead: " + title, () => assert.notEqual(leadExclusion({ title, location: "" }), null));
for (const title of ["Junior Developer / Developer Trainee (Python & Django) Jobs at IVBM Pvt Ltd", "Zensar junior Python developer 2026"])
  test("single vacancy page stays a lead: " + title, () => assert.equal(leadExclusion({ title, location: "" }), null));

test("only openings posted in the last few days count as new", async () => {
  const { postedTooLongAgo, leadTooOld, newJobDays } = await import("../server/policy.mjs");
  const now = Date.parse("2026-12-08T06:30:00Z"); // 12:00 in India
  assert.equal(newJobDays({}), 4);
  assert.equal(newJobDays({ FIRSTROLE_NEW_JOB_DAYS: "3" }), 3);
  assert.equal(postedTooLongAgo({ postedDate: "2026-12-04" }, {}, now), false);
  assert.equal(postedTooLongAgo({ postedDate: "2026-12-03" }, {}, now), true);
  assert.equal(postedTooLongAgo({ postedDate: "2026-12-04" }, { FIRSTROLE_NEW_JOB_DAYS: "3" }, now), true);
  assert.equal(postedTooLongAgo({}, {}, now), false);
  assert.equal(leadTooOld({ checkedAt: now - 3 * 86400000 }, {}, now), false);
  assert.equal(leadTooOld({ checkedAt: now - 5 * 86400000 }, {}, now), true);
});

// The fifth track: general software roles that name no language.
for (const [title, description, track] of [
  ["Associate Software Engineer", "", "Software Engineer"],
  ["Software Engineer Trainee", "Strong programming fundamentals.", "Software Engineer"],
  ["Junior Software Developer", "", "Software Engineer"],
  ["SDE 1", "", "Software Engineer"],
  ["Programmer Analyst Trainee", "", "Software Engineer"],
  ["Software Engineer", "Python and Django.", "Python Developer"],
  ["Full Stack Developer", "Java, Spring Boot and React.", "Java Developer"],
  ["Graduate Engineer Trainee", "B.Tech (CSE/IT) graduates. Coding round.", "Software Engineer"],
  ["Graduate Engineer Trainee", "Java and SQL basics.", "Java Developer"],
  ["React Developer", "", "Web Developer"],
  ["Software Engineer", "Node.js and React.", "Web Developer"],
  ["Full Stack Developer", "MERN stack.", "Web Developer"],
  ["Angular Developer (Fresher)", "", "Web Developer"],
  ["Software Test Engineer", "", "Software Tester"],
  ["QA Engineer - Fresher", "Manual testing and test cases.", "Software Tester"],
  ["Automation Test Engineer", "Selenium.", "Software Tester"],
  [".NET Developer Fresher", "", ".NET Developer"],
  ["Associate Software Engineer", "C#, ASP.NET MVC and SQL Server.", ".NET Developer"],
  ["Junior AI/ML Engineer", "", "Data Science"],
  ["Generative AI Engineer", "", "Data Science"],
  ["Gen AI Developer", "", "Data Science"],
  ["Associate Data Engineer", "", "Data Science"],
  ["Power BI Developer", "", "Data Analyst"],
  ["BI Analyst", "", "Data Analyst"],
  ["Associate Business Analyst", "SQL, Excel and Power BI dashboards.", "Data Analyst"],
])
  test(`general software title is in a track: ${title} / ${description || "no description"}`, () =>
    assert.equal(roleFor(title, description), track));
for (const [title, description] of [
  ["Graduate Engineer Trainee", "B.E. Mechanical. Production planning on the shop floor."],
  ["Associate Engineer", "Diploma in civil engineering. Site supervision."],
  ["PHP Developer", ""],
  ["Web Developer", "PHP and Laravel."],
  ["Junior Software Developer", "Flutter mobile apps."],
  ["Quality Engineer", "Manufacturing plant inspections."],
  ["Test Engineer", "Automotive ECU validation."],
  ["AI Security Engineer", ""],
  ["Data Network Engineer", ""],
  ["Business Analyst", "Gather requirements from stakeholders."],
  ["Data Science Trainer", ""],
])
  test(`not a general software job for our students: ${title} / ${description || "no description"}`, () =>
    assert.equal(roleFor(title, description), null));

test("Java and Python students also get general software jobs; other tracks do not", async () => {
  const { trackFits } = await import("../server/policy.mjs");
  assert.equal(trackFits("Software Engineer", "Java Developer"), true);
  assert.equal(trackFits("Software Engineer", "Python Developer"), true);
  assert.equal(trackFits("Software Engineer", ".NET Developer"), true);
  assert.equal(trackFits("Software Engineer", "Web Developer"), true);
  assert.equal(trackFits("Software Engineer", "Software Tester"), false);
  assert.equal(trackFits("Software Engineer", "Data Analyst"), false);
  assert.equal(trackFits("Java Developer", "Python Developer"), false);
  assert.equal(trackFits("Data Analyst", null), true);
});

// Jobs that charge freshers, keep their documents or tie them with a bond.
for (const text of [
  "Candidates must pay a refundable security deposit of Rs. 25,000 before joining.",
  "A registration fee of Rs 500 applies.",
  "Selected candidates have to deposit their original certificates at joining.",
  "2 years service bond applies.",
  "Bond: 2 years.",
  "You will have to sign a bond with the company.",
  "Pay a one-time training fee to start the program.",
])
  test("job asking freshers for money, documents or a bond is rejected: " + text, () => {
    const decision = assess({ ...good(), description: "Full-time. Freshers are welcome. " + text }, now);
    assert.equal(decision.status, "rejected");
    assert.match(decision.reason, /pay money|original documents|bond/);
  });
for (const text of [
  "There is no registration fee.",
  "We never charge any fee from candidates.",
  "There is no bond.",
  "Bond: No.",
  "Certification fees are reimbursed by the company.",
  "We pay INR 4,00,000 per annum.",
  "You will build payment processing systems.",
  "No service agreement.",
])
  test("ordinary job text is not taken for a payment demand: " + text, () =>
    assert.equal(assess({ ...good(), description: "Full-time. Freshers are welcome. Java and SQL. " + text }, now).status, "verified"));

test("'Permanent' counts as full-time; a permanent address does not", () => {
  const job = { ...good(), employment: "", description: "Freshers are welcome. Java and SQL. Job type: Permanent." };
  assert.equal(assess(job, now).status, "verified");
  assert.equal(assess({ ...job, description: "Freshers are welcome. Java and SQL. Give your permanent address." }, now).status, "review");
});

for (const title of ["SDE-III", "Software Engineer II", "SDE 2", "Data Scientist – 3", "Backend Developer III"])
  test("a title above the first level is experienced: " + title, () => {
    assert.equal(assess({ ...good(), title }, now).status, "rejected");
    assert.notEqual(leadExclusionOf(title), null);
  });
for (const title of ["SDE 1", "Software Engineer I", "Python Developer - 3 openings", "Data Analyst 2026 batch"])
  test("not a level above the first: " + title, () => assert.equal(leadExclusionOf(title), null));
function leadExclusionOf(title) {
  return leadExclusionFn({ title, location: "Pune" });
}
import { leadExclusion as leadExclusionFn, experienceConflict } from "../server/policy.mjs";
test("a company's history ('more than 200 years of experience') is not a requirement", async () => {
  const { requiredYears } = await import("../server/lead-research.mjs");
  const text = "Citi has more than 200 years of experience helping clients. Freshers are welcome.";
  assert.equal(requiredYears(text), 0);
  assert.equal(experienceConflict(text), null);
  assert.equal(requiredYears("Minimum 3 years of experience in Java."), 3);
});

test("a staff-checked LinkedIn job is shown with the LinkedIn link only when the company's own page sends applicants there", async () => {
  const { studentApplyUrl } = await import("../server/policy.mjs");
  const viaLinkedIn = { ...lead(), companyApplyUrl: undefined, applyRoute: "linkedin",
    companyCareersUrl: "https://examplestartup.in/careers" };
  assert.equal(assess(viaLinkedIn, now).status, "verified");
  assert.match(assess(viaLinkedIn, now).reason, /through LinkedIn/);
  assert.equal(studentApplyUrl({ ...viaLinkedIn, status: "verified" }), "https://www.linkedin.com/jobs/view/123/");
  // The proof page must be the company's own; the job must be a LinkedIn job.
  assert.equal(assess({ ...viaLinkedIn, companyCareersUrl: "https://www.linkedin.com/company/example/jobs/" }, now).status, "review");
  assert.equal(assess({ ...viaLinkedIn, discoveryUrl: "https://www.naukri.com/job-listings-software-engineer-1" }, now).status, "review");
  // The company route still gives the company's own link.
  assert.equal(studentApplyUrl(lead()), "https://examplestartup.in/careers/software-engineer");
  assert.equal(studentApplyUrl({ ...lead(), companyApplyUrl: undefined }), null);
});

test("staff full-time confirmation is tied to the evidence it was given for", async () => {
  const { assess, heldOnlyForFullTime, keepFullTime, FULL_TIME_UNSTATED } = await import("../server/policy.mjs");
  const now = Date.now();
  const job = { official: true, sourceLinked: true, independentCheck: true, active: true, indiaEligible: true,
    checkedAt: now, track: "Java Developer", title: "Java Developer", employment: "",
    description: "Freshers are welcome. Java SQL.", hash: "h1", status: "review" };
  assert.equal(assess(job, now).reason, FULL_TIME_UNSTATED);
  assert.equal(heldOnlyForFullTime(job, now), true);
  assert.equal(heldOnlyForFullTime({ ...job, checkedAt: now - 3 * 86400000 }, now), true);
  assert.equal(heldOnlyForFullTime({ ...job, description: "Java SQL." }, now), false);
  assert.equal(heldOnlyForFullTime({ ...job, description: "Full-time. Freshers are welcome." }, now), false);
  const confirmed = { ...job, fullTimeConfirmed: { by: "owner", at: now, hash: "h1" } };
  assert.equal(assess(confirmed, now).eligibleForApproval, true);
  assert.equal(assess({ ...confirmed, staffReviewed: true }, now).status, "verified");
  assert.equal(assess({ ...confirmed, hash: "h2" }, now).reason, FULL_TIME_UNSTATED);
  assert.equal(keepFullTime(confirmed, { ...job }).fullTimeConfirmed.by, "owner");
  assert.equal(keepFullTime(confirmed, { ...job, hash: "h2" }).fullTimeConfirmed, undefined);
  assert.equal(heldOnlyForFullTime(confirmed, now), false);
});

test("posting dates are read in the ways career pages write them", async () => {
  const { postingDates } = await import("../server/policy.mjs");
  assert.equal(postingDates("Date Opened 11/24/2026").postedDate, "2026-11-24");
  assert.equal(postingDates("Posted 22 Oct 2026").postedDate, "2026-10-22");
  assert.equal(postingDates("Posted on: 22nd October, 2026").postedDate, "2026-10-22");
  assert.equal(postingDates("Date posted: October 22, 2026").postedDate, "2026-10-22");
  assert.equal(postingDates("Last date to apply: 10 Jan 2027").closingDate, "2027-01-10");
  assert.equal(postingDates("Apply by 31-12-2026").closingDate, "2026-12-31");
  assert.equal(postingDates("Posted on 05/06/2026").postedDate, null); // day and month unclear
  assert.equal(postingDates("Posted on 31/02/2026").dateConflict, true);
});

test("a job posted more than 30 days ago is hidden even with a later deadline", () => {
  const today = new Date(now + 330 * 60000).toISOString().slice(0, 10);
  const daysAgo = (n) => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);
  const old = assess({ ...good(), postedDate: daysAgo(50), closingDate: daysAgo(-30) }, now);
  assert.equal(old.status, "review");
  assert.match(old.reason, /more than 30 days ago/);
  assert.equal(assess({ ...good(), postedDate: daysAgo(30) }, now).status, "verified");
});

test("framework and data-analyst titles map to our tracks; other stacks do not", () => {
  assert.equal(roleFor("Django Developer (Fresher)", "Django"), "Python Developer");
  assert.equal(roleFor("Java Spring Boot Developer (Fresher)", ""), "Java Developer");
  assert.equal(roleFor("Junior Analyst – Data Process & Automation", "Excel, Python automation, reports."), "Data Analyst");
  assert.equal(roleFor("Business Analyst", "requirements gathering"), null);
  assert.equal(roleFor("Associate Software Engineer", "Salesforce Apex"), null);
});

test("one opening for freshers and experienced alike is not a fresher job, however it is spelt", async () => {
  const { experienceConflict } = await import("../server/policy.mjs");
  for (const text of ["We are looking for Freshers / Expereinced candidates.", "Freshers or experienced can apply.",
    "Experienced & Freshers welcome.", "Freshers and experienced professionals"])
    assert.match(experienceConflict(text) || "", /freshers and experienced/, text);
  for (const text of ["Freshers can apply. No experience needed.", "Freshers welcome; experience with Git is a plus."])
    assert.equal(experienceConflict(text), null, text);
});

test("a 0–2 years job is shown, marked 0–2; a 0–1 years job is not marked", () => {
  const job = { ...good(), description: "Full-time Java Developer in Pune. Experience: 0-2 years. Java and SQL skills." };
  const result = assess(job, now);
  assert.equal(result.status, "verified");
  assert.equal(result.experienceBand, "0-2");
  assert.match(result.quote, /0-2 years/);
  assert.equal(assess(good(), now).experienceBand, null);
  // A 0–2 range next to a real experience demand is still held.
  assert.notEqual(assess({ ...job, description: job.description + " Minimum 2 years of experience in Java." }, now).status, "verified");
  // "0 to 2 years" and "0 to 3 years" in an alert title do not keep the lead out; "0 to 4 years" and "1-3 years" do.
  assert.equal(leadExclusionFn({ title: "Data Analyst - 0 to 2 years of experience" }), null);
  assert.equal(leadExclusionFn({ title: "Data Analyst - 0 to 3 years of experience" }), null);
  assert.ok(leadExclusionFn({ title: "Data Analyst - 0 to 4 years of experience" }));
  assert.ok(leadExclusionFn({ title: "Data Analyst (1-3 years)" }));
});

test("a 0–3 years job is shown, marked 0–3; wider ranges and a second demand are still held", () => {
  const job = { ...good(), description: "Full-time Data Analyst in Gurugram. Experience: 0-3 years. SQL, Excel and Power BI." };
  const result = assess(job, now);
  assert.equal(result.status, "verified");
  assert.equal(result.experienceBand, "0-3");
  assert.match(result.quote, /0-3 years/);
  // The widest range the text gives is the one shown.
  assert.equal(assess({ ...job, description: job.description + " Our graduate programme takes 0-2 years to complete." }, now).experienceBand, "0-3");
  assert.equal(assess({ ...job, description: "Full-time Data Analyst in Pune. Up to 3 years of experience in SQL and Excel. Freshers can apply." }, now).experienceBand, "0-3");
  for (const text of ["Experience: 0-4 years.", "Experience: 0-5 years.", "Experience: 1-3 years.", "Experience: 0-3 years. Minimum 2 years of experience in SQL.",
    "Experience: 0-3 years. Freshers need not apply."])
    assert.notEqual(assess({ ...job, description: "Full-time Data Analyst in Gurugram. " + text + " SQL and Excel." }, now).status, "verified", text);
});
