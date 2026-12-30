import test from "node:test";
import assert from "node:assert/strict";
import { tenantOf, kekaJobs, kekaBoard, kekaOrganisation, zohoOrganisation, inspectKeka, coolingOff, resetSystems,
  RateLimited } from "../server/hiring-systems.mjs";
import { BlockedError } from "../server/page-reader.mjs";
import { digest } from "../server/policy.mjs";

const env = { FIRSTROLE_PAGE_PAUSE_MS: "0" };
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
const robots = "User-agent: *\nDisallow: /\nAllow: /careers\nAllow: /careers/\n";
const raw = (id, over = {}) => ({ id, title: "Java Developer",
  description: "<div>Build and maintain services in Java and Spring Boot.</div><div>Write SQL and fix bugs.</div>",
  jobLocations: [{ city: "Pune", state: "MH", countryCode: "IN", countryName: "India" }], jobType: 2,
  experience: "0-01 Years", publishedOn: daysAgo(3), ...over });

// lists: what each successive request for the company's list returns.
function keka(t, tenant, lists) {
  const calls = { list: 0, all: [] };
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    calls.all.push(url);
    if (url === `https://${tenant}.keka.com/robots.txt`) return new Response(robots);
    if (url === `https://${tenant}.keka.com/careers/api/jobs/default/active`) {
      const answer = lists[Math.min(calls.list++, lists.length - 1)];
      return typeof answer === "number" ? new Response(null, { status: answer, headers: { location: "/careers/Content/TenantNotFound.html" } })
        : Response.json(answer);
    }
    return new Response("not found", { status: 404 });
  });
  return calls;
}

test("an address on a hiring system names the company account; the system's own pages do not", () => {
  assert.deepEqual(tenantOf("https://softmason.keka.com/careers/jobdetails/12"),
    { system: "keka", tenant: "softmason", tld: "com", origin: "https://softmason.keka.com", careersUrl: "https://softmason.keka.com/careers" });
  assert.equal(tenantOf("https://nectarit.zohorecruit.in/jobs/Careers").careersUrl, "https://nectarit.zohorecruit.in/jobs/Careers");
  assert.equal(tenantOf("https://www.keka.com/pricing"), null);
  assert.equal(tenantOf("https://punesoft.example/careers"), null);
  assert.equal(tenantOf("not a url"), null);
});

test("a Keka vacancy carries the employer's own experience range, place, job type and posting day", async (t) => {
  resetSystems();
  keka(t, "acme", [[raw(101), raw(102, { title: "HR Executive", description: "<div>Payroll and hiring.</div>" })]]);
  const { gone, jobs } = await kekaJobs({ board: "acme", company: "Acme Labs" }, env);
  assert.equal(gone, false);
  const job = jobs[0];
  assert.equal(job.officialUrl, "https://acme.keka.com/careers/jobdetails/101");
  // The id of a job read from that page, so the two are one job.
  assert.equal(job.id, await digest(job.officialUrl));
  assert.deepEqual([job.company, job.track, job.location, job.employment, job.provider, job.board, job.requisitionId],
    ["Acme Labs", "Java Developer", "Pune, India", "Full-time", "keka", "acme", "101"]);
  assert.deepEqual(job.experienceRange, { min: 0, max: 1 });
  assert.equal(job.indiaEligible, true);
  assert.equal(job.postedDate, new Date(Date.now() - 3 * 86400000 + 330 * 60000).toISOString().slice(0, 10));
  assert.equal(job.independentCheck, false);
  assert.equal(jobs[1].track, null);
});

test("each Keka vacancy is judged by the fixed rules; one that passes is read a second time at once", async (t) => {
  resetSystems();
  const list = [
    raw(1),
    raw(2, { title: "Python Developer", description: "<div>Python, Django and SQL.</div>", experience: "0-4 Years" }),
    raw(3, { title: "Java Developer - Backend", experience: "3 - 6 Years" }),
    raw(4, { title: "Software Tester", description: "<div>Manual testing of web apps, test cases, Jira.</div>", experience: "Fresher", publishedOn: daysAgo(75) }),
    raw(5, { title: "React Developer", description: "<div>React and JavaScript.</div>", experience: "0-2 Years", jobType: 1 }),
    raw(6, { title: "Java Developer (US)", jobLocations: [{ city: "Denton", countryCode: "US", countryName: "United States" }] }),
    raw(7, { title: "Sales Executive", description: "<div>Sell.</div>" }),
    raw(8, { title: ".NET Developer", description: "<div>C# and ASP.NET Core.</div>", experience: "0-02 Years" }),
    raw(9, { title: "Data Analyst", description: "<div>SQL, Excel and Power BI dashboards.</div>", experience: "" }),
  ];
  const calls = keka(t, "judge", [list]);
  const board = await kekaBoard({ board: "judge", company: "Judge Soft" }, env);
  assert.equal(board.total, 9);
  const by = Object.fromEntries(board.jobs.map((job) => [job.requisitionId, job]));
  // Sales is outside our tracks and is not kept at all.
  assert.deepEqual(Object.keys(by).sort(), ["1", "2", "3", "4", "5", "6", "8", "9"]);
  assert.equal(by[1].independentCheck, true);
  assert.equal(by[1].eligibleForApproval, true);
  assert.match(by[1].quote, /0-01 Years/);
  assert.match(by[2].reason, /0–4 years; ranges wider than 0–3 years are held/);
  assert.deepEqual([by[3].status, by[3].reason], ["rejected", "The employer asks for at least 3 years of experience."]);
  assert.match(by[4].reason, /more than 30 days ago/);
  assert.equal(by[5].status, "rejected");
  assert.match(by[6].reason, /India/);
  // 0–2 years passes and is marked for the students' "0–2 yrs" section.
  assert.deepEqual([by[8].eligibleForApproval, by[8].experienceBand], [true, "0-2"]);
  // No experience field and nothing in the text: held, never guessed.
  assert.match(by[9].reason, /fresher eligibility was not found/);
  // One read of the list, and one more because two vacancies passed.
  assert.equal(calls.list, 2);
});

test("a company with nothing for freshers costs one request; a company that left Keka is reported gone", async (t) => {
  resetSystems();
  const calls = keka(t, "quiet", [[raw(1, { experience: "5+ Years" })]]);
  const board = await kekaBoard({ board: "quiet", company: "Quiet Co" }, env);
  assert.deepEqual([board.jobs.length, board.jobs[0].status, calls.list], [1, "rejected", 1]);
  t.mock.restoreAll();
  keka(t, "left", [302]);
  assert.deepEqual(await kekaBoard({ board: "left", company: "Left Co" }, env), { gone: true, jobs: [], total: 0 });
});

test("when Keka says slow down, its companies wait: nothing more is requested for a while", async (t) => {
  resetSystems();
  const calls = keka(t, "busy", [429]);
  await assert.rejects(kekaJobs({ board: "busy", company: "Busy" }, env), RateLimited);
  assert.equal(coolingOff("keka"), true);
  const before = calls.all.length;
  await assert.rejects(kekaJobs({ board: "busy", company: "Busy" }, env), RateLimited);
  assert.equal(calls.all.length, before);
  // Another system is not affected.
  assert.equal(coolingOff("zoho"), false);
  resetSystems();
  assert.equal(coolingOff("keka"), false);
});

test("robots.txt is honoured for hiring systems too", async (t) => {
  resetSystems();
  t.mock.method(globalThis, "fetch", async (input) => String(input).endsWith("/robots.txt")
    ? new Response("User-agent: *\nDisallow: /\n") : Response.json([raw(1)]));
  await assert.rejects(kekaJobs({ board: "closeddoor", company: "Closed" }, env), BlockedError);
});

test("the recheck of a Keka job: unchanged needs one read, changed needs two that agree, absent fails", async (t) => {
  resetSystems();
  const first = raw(7);
  let calls = keka(t, "recheck", [[first]]);
  const stored = (await kekaJobs({ board: "recheck", company: "Recheck" }, env)).jobs[0];
  resetSystems();
  calls.list = 0;
  const same = await inspectKeka("recheck", "7", "Recheck", stored.careerUrl, env, stored.hash);
  assert.deepEqual([same.independentCheck, same.hash === stored.hash, calls.list], [true, true, 1]);
  // The employer edited the vacancy: two fresh reads must agree with each other.
  t.mock.restoreAll();
  resetSystems();
  calls = keka(t, "recheck", [[{ ...first, experience: "2-4 Years" }]]);
  const edited = await inspectKeka("recheck", "7", "Recheck", stored.careerUrl, env, stored.hash);
  assert.deepEqual([edited.independentCheck, edited.hash === stored.hash, edited.experienceRange.min, calls.list], [true, false, 2, 2]);
  t.mock.restoreAll();
  resetSystems();
  keka(t, "recheck", [[]]);
  await assert.rejects(inspectKeka("recheck", "7", "Recheck", stored.careerUrl, env, stored.hash), /absent from the employer/);
});

test("the company name behind an account: Keka's own name, Zoho Recruit's site name, or none", async (t) => {
  resetSystems();
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    if (url === "https://softmason.keka.com/careers/api/organization/default/careerportalinfo")
      return Response.json({ name: "Softmason Technologies Inc", companyWebsite: "" });
    if (url.includes(".keka.com/careers/api/organization"))
      return new Response(null, { status: 302, headers: { location: "/careers/Content/TenantNotFound.html" } });
    if (url === "https://metizsoft.zohorecruit.com/jobs/Careers")
      return new Response('<html><head><title>Jobs at Metizsoft Solutions Private Limited</title><meta property="og:site_name" content="Metizsoft Solutions Private Limited"></head></html>');
    if (url.includes(".zohorecruit.")) return new Response("<html><head><title>Page does not exist</title></head></html>");
    return new Response("not found", { status: 404 });
  });
  assert.deepEqual(await kekaOrganisation("softmason", env), { exists: true, name: "Softmason Technologies Inc", website: "" });
  assert.deepEqual(await kekaOrganisation("nosuchcompany", env), { exists: false });
  assert.deepEqual(await zohoOrganisation("metizsoft", "com", env),
    { exists: true, name: "Metizsoft Solutions Private Limited", careersUrl: "https://metizsoft.zohorecruit.com/jobs/Careers" });
  assert.deepEqual(await zohoOrganisation("nosuchcompany", "in", env), { exists: false });
});
