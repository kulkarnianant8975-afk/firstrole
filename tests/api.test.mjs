import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { handleAPI, isStaff, advanceDaily } from "../server/api.mjs";
import { acceptPolicies } from "./consent-helper.mjs";
function db() {
  const sql = new DatabaseSync(":memory:");
  for (const file of readdirSync("drizzle")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    sql.exec(readFileSync("drizzle/" + file, "utf8"));
  acceptPolicies(sql);
  return {
    sql,
    prepare(q) {
      let args = [];
      const s = {
        bind(...v) {
          args = v;
          return s;
        },
        async all() {
          return { results: sql.prepare(q).all(...args) };
        },
        async first() {
          return sql.prepare(q).get(...args) || null;
        },
        async run() {
          return { meta: { changes: sql.prepare(q).run(...args).changes } };
        },
      };
      return s;
    },
  };
}
function subscribe(d, owner, paidUntil = Date.now() + 86400000) {
  d.sql.prepare("INSERT INTO subscriptions VALUES (?,?,?,?,?,?,?)")
    .run("sub_test" + owner.replace(/\W/g, ""), owner, "active", paidUntil, Date.now(), Date.now(), "{}");
}
function req(path, body, owner = "owner") {
  return new Request("https://firstrole.test/api" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(owner ? { "oai-authenticated-user-id": owner } : {}),
      origin: "https://firstrole.test",
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
test("live state requires authenticated identity", async () =>
  assert.equal(
    (await handleAPI(req("/state", undefined, null), { DB: db(), FIRSTROLE_STAFF_IDS: "owner,other,different-user" })).status,
    401,
  ));
test("fresh live workspace has no invented jobs and source statuses", async () => {
  const r = await handleAPI(req("/state"), { DB: db(), FIRSTROLE_STAFF_IDS: "owner,other,different-user" });
  const data = await r.json();
  assert.deepEqual(data.jobs, []);
  assert.equal(data.canSearch, false);
  assert.equal(data.connections[0].state, "Not connected");
});
test("search without sources fails clearly, no fake successful run", async () => {
  const d = db();
  const r = await handleAPI(req("/runs", {}), { DB: d, FIRSTROLE_STAFF_IDS: "owner,other,different-user" });
  assert.equal(r.status, 409);
  assert.equal(d.sql.prepare("SELECT COUNT(*) AS n FROM runs").get().n, 0);
});
test("CSRF origin rejected", async () => {
  const r = req("/runs", {});
  r.headers.set("origin", "https://attacker.test");
  assert.equal((await handleAPI(r, { DB: db(), FIRSTROLE_STAFF_IDS: "owner,other,different-user" })).status, 403);
});
test("search creation is resumable and prevents a repeated active run", async () => {
  const env = { FIRSTROLE_STAFF_IDS: "owner,other,different-user", DB: db(), BRAVE_SEARCH_API_KEY: "test-only" };
  const a = await (await handleAPI(req("/runs", {}), env)).json();
  const b = await (await handleAPI(req("/runs", {}), env)).json();
  assert.equal(a.id, b.id);
  assert.equal(env.DB.sql.prepare("SELECT COUNT(*) AS n FROM runs").get().n, 1);
});
test("another user cannot advance a search", async () => {
  const env = { FIRSTROLE_STAFF_IDS: "owner,other,different-user", DB: db(), BRAVE_SEARCH_API_KEY: "test-only" };
  const a = await (await handleAPI(req("/runs", {}), env)).json();
  assert.equal(
    (await handleAPI(req(`/runs/${a.id}/advance`, {}, "other"), env)).status,
    404,
  );
});
test("saved records are scoped to user and idempotent", async () => {
  const d = db();
  d.sql
    .prepare("INSERT INTO jobs VALUES (?,?,?,?)")
    .run(
      "job",
      "review",
      Date.now(),
      JSON.stringify({ id: "job", title: "Example", status: "review" }),
    );
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await handleAPI(req("/saved", { jobId: "job", saved: true }), { DB: d, FIRSTROLE_STAFF_IDS: "owner,other,different-user" }))
        .status,
      200,
    );
  const own = await (await handleAPI(req("/state"), { DB: d, FIRSTROLE_STAFF_IDS: "owner,other,different-user" })).json();
  const other = await (
    await handleAPI(req("/state", undefined, "other"), { DB: d, FIRSTROLE_STAFF_IDS: "owner,other,different-user" })
  ).json();
  assert.deepEqual(own.saved, ["job"]);
  assert.deepEqual(other.saved, []);
});
test("unapproved search-index lead cannot be published", async () => {
  const d = db();
  d.sql
    .prepare("INSERT INTO jobs VALUES (?,?,?,?)")
    .run(
      "lead",
      "review",
      Date.now(),
      JSON.stringify({
        id: "lead",
        title: "Fresher job",
        status: "review",
        official: false,
      }),
    );
  const r = await handleAPI(req("/jobs/lead/approve", { reviewed: true }), {
    FIRSTROLE_STAFF_IDS: "owner,other,different-user",
    DB: d,
  });
  assert.equal(r.status, 409);
});
test("Happenstance requires explicit request budget", async () => {
  const r = await handleAPI(req("/referrals", { jobId: "any" }), {
    FIRSTROLE_STAFF_IDS: "owner,other,different-user",
    DB: db(),
    HAPPENSTANCE_API_KEY: "test",
  });
  assert.equal(r.status, 409);
});
test("official discovery, independent recheck, staff approval and removal on source failure", async (t) => {
  const d = db(),
    c = {
      company: "Test employer",
      provider: "greenhouse",
      board: "test-employer",
      careerUrl: "https://employer.example/careers",
    };
  const env = { FIRSTROLE_STAFF_IDS: "owner,other,different-user", DB: d, COMPANY_SOURCES: JSON.stringify([c]) };
  let closed = false;
  const posting = {
    id: 123,
    title: "Java Developer",
    location: { name: "Pune, India" },
    absolute_url: "https://boards.greenhouse.io/test-employer/jobs/123",
    content:
      "Full-time. Freshers are welcome. No prior experience is required. Java SQL.",
  };
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    if (url === c.careerUrl)
      return new Response(
        '<a href="https://boards.greenhouse.io/test-employer">Careers</a><a href="mailto:careers@employer.example">Recruiting</a>',
      );
    if (closed) return new Response("Closed", { status: 404 });
    if (url.includes("/jobs/123")) return Response.json(posting);
    if (url.includes("/jobs?")) return Response.json({ jobs: [posting] });
    throw Error("Unexpected source " + url);
  });
  const run = await (await handleAPI(req("/runs", {}), env)).json();
  assert.equal(
    (await handleAPI(req(`/runs/${run.id}/advance`, {}), env)).status,
    200,
  );
  let state = await (await handleAPI(req("/state"), env)).json();
  assert.equal(state.jobs.length, 0);
  assert.equal(state.review.length, 1);
  assert.equal(state.contacts[0].email, "careers@employer.example");
  const id = encodeURIComponent(state.review[0].id);
  const first = await (
    await handleAPI(req(`/jobs/${id}/recheck`, {}), env)
  ).json();
  assert.equal(first.status, "review");
  assert.equal(first.eligibleForApproval, true);
  assert.ok(first.hash);
  const approved = await (
    await handleAPI(req(`/jobs/${id}/approve`, { reviewed: true }), env)
  ).json();
  assert.equal(approved.status, "verified");
  state = await (await handleAPI(req("/state"), env)).json();
  assert.equal(state.jobs.length, 1);
  closed = true;
  assert.equal(
    (await handleAPI(req(`/jobs/${id}/recheck`, {}), env)).status,
    409,
  );
  state = await (await handleAPI(req("/state"), env)).json();
  assert.equal(state.jobs.length, 0);
  assert.equal(state.review[0].active, false);
});
test("failed source is recorded as partial coverage, not a successful empty search", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("Rate limited", { status: 429 }),
  );
  const env = { FIRSTROLE_STAFF_IDS: "owner,other,different-user", DB: db(), BRAVE_SEARCH_API_KEY: "test" };
  const run = await (await handleAPI(req("/runs", {}), env)).json();
  // One web search task per track.
  const { TRACKS } = await import("../server/policy.mjs");
  for (let i = 0; i < TRACKS.length; i++)
    await handleAPI(req(`/runs/${run.id}/advance`, {}), env);
  const state = await (await handleAPI(req("/state"), env)).json();
  assert.equal(state.runs[0].status, "partial");
  assert.equal(state.runs[0].events.length, TRACKS.length);
  assert.ok(state.runs[0].events.every((e) => e.status === "error"));
});
test("Happenstance uses documented chat id, stays private and enforces budget", async (t) => {
  const d = db(),
    job = {
      id: "verified",
      title: "Python Developer",
      company: "Test employer",
      track: "Python Developer",
      description:
        "Full-time. Freshers are welcome. No prior experience is required.",
      employment: "Full-time",
      official: true,
      sourceLinked: true,
      independentCheck: true,
      active: true,
      checkedAt: Date.now(),
      staffReviewed: true,
      indiaEligible: true,
      status: "verified",
    };
  d.sql
    .prepare("INSERT INTO jobs VALUES (?,?,?,?)")
    .run(job.id, "verified", job.checkedAt, JSON.stringify(job));
  const env = {
    FIRSTROLE_STAFF_IDS: "owner,other,different-user",
    DB: d,
    HAPPENSTANCE_API_KEY: "test-secret",
    HAPPENSTANCE_DAILY_LIMIT: "1",
  };
  let posts = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer test-secret");
    if (String(url).endsWith("/v1/chat")) {
      posts++;
      return Response.json({
        id: "chat-123",
        turn_id: "turn-123",
        status: "queued",
        url: "https://happenstance.ai/chat",
      });
    }
    if (String(url).includes("/turns/"))
      return Response.json({ status: "completed" });
    if (String(url).endsWith("/people"))
      return Response.json({ people: [], has_more: false });
    throw Error("Unexpected provider request");
  });
  const started = await (
    await handleAPI(req("/referrals", { jobId: "verified" }), env)
  ).json();
  assert.equal(started.chatId, "chat-123");
  assert.equal(
    (
      await handleAPI(
        req(`/referrals/${started.id}`, undefined, "different-user"),
        env,
      )
    ).status,
    404,
  );
  const complete = await (
    await handleAPI(req(`/referrals/${started.id}`), env)
  ).json();
  assert.equal(complete.status, "completed");
  assert.deepEqual(complete.people, []);
  // The same company again is answered from the stored result without a paid call.
  const repeat = await (await handleAPI(req("/referrals", { jobId: "verified" }), env)).json();
  assert.equal(repeat.cached, true);
  const other = { ...job, id: "verified-2", company: "Other employer" };
  d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)").run(other.id, "verified", other.checkedAt, JSON.stringify(other));
  assert.equal((await handleAPI(req("/referrals", { jobId: "verified-2" }), env)).status, 429);
  assert.equal(posts, 1);
});

test("staff access uses an explicit Site identity allowlist and fails closed", () => {
  assert.equal(isStaff(req("/state"), {}), false);
  assert.equal(isStaff(req("/state"), { FIRSTROLE_STAFF_IDS: "different" }), false);
  assert.equal(isStaff(req("/state"), { FIRSTROLE_STAFF_IDS: "owner" }), true);
  const emailRequest = req("/state", undefined, "student-id");
  emailRequest.headers.set("oai-authenticated-user-email", "Staff@Example.com");
  assert.equal(isStaff(emailRequest, { FIRSTROLE_STAFF_EMAILS: "staff@example.com" }), true);
  emailRequest.headers.delete("oai-authenticated-user-id");
  assert.equal(isStaff(emailRequest, { FIRSTROLE_STAFF_EMAILS: "staff@example.com" }), false);
});

test("a student cannot invoke external searches, reviews, or Happenstance", async () => {
  const env = { DB: db(), FIRSTROLE_STAFF_IDS: "owner", BRAVE_SEARCH_API_KEY: "test" };
  for (const path of ["/runs", "/runs/another-run/advance", "/jobs/lead/recheck", "/jobs/lead/approve", "/referrals"])
    assert.equal((await handleAPI(req(path, {}, "student"), env)).status, 403);
  assert.equal((await handleAPI(req("/referrals/id", undefined, "student"), env)).status, 403);
  assert.equal(env.DB.sql.prepare("SELECT COUNT(*) AS n FROM runs").get().n, 0);
});

test("student state exposes only verified jobs and hides operational records", async () => {
  const d = db();
  const verified = { id: "verified", title: "Python Developer", company: "Example", track: "Python Developer",
    description: "Full-time. Freshers are welcome. No prior experience is required.", employment: "Full-time",
    official: true, sourceLinked: true, independentCheck: true, active: true, checkedAt: Date.now(),
    staffReviewed: true, indiaEligible: true, status: "verified" };
  for (const job of [verified, { id: "secret-review", title: "Unverified lead", status: "review", checkedAt: Date.now() }])
    d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)").run(job.id, job.status, job.checkedAt, JSON.stringify(job));
  const env = { DB: d, FIRSTROLE_STAFF_IDS: "owner", BRAVE_SEARCH_API_KEY: "test" };
  subscribe(d, "student");
  const data = await (await handleAPI(req("/state", undefined, "student"), env)).json();
  assert.equal(data.user.role, "student");
  assert.deepEqual(data.jobs.map((job) => job.id), ["verified"]);
  for (const key of ["review", "runs", "referrals", "connections"]) assert.deepEqual(data[key], []);
  assert.equal(data.canSearch, false);
  assert.equal((await handleAPI(req("/saved", { jobId: "secret-review", saved: true }, "student"), env)).status, 409);
  assert.equal((await handleAPI(req("/saved", { jobId: "verified", saved: true }, "student"), env)).status, 200);
});

test("student profile preferences persist under the signed-in identity", async () => {
  const env = { DB: db(), FIRSTROLE_STAFF_IDS: "owner" };
  const preferences = { track: "Data Analyst", location: " Pune ", remote: true };
  const saved = await handleAPI(req("/profile", preferences, "student"), env);
  assert.equal(saved.status, 200);
  const profile = await (await handleAPI(req("/profile", undefined, "student"), env)).json();
  assert.deepEqual(profile, { ...preferences, location: "Pune", alerts: { daily: false } });
  const state = await (await handleAPI(req("/state", undefined, "student"), env)).json();
  assert.deepEqual(state.preferences, profile);
  const other = await (await handleAPI(req("/profile", undefined, "other-student"), env)).json();
  assert.deepEqual(other, { track: null, location: "", remote: false });
  assert.equal((await handleAPI(req("/preferences", { ...preferences, track: "Unknown role" }, "student"), env)).status, 400);
});

test("background search is idempotent within a window and scans again four hours later", async (t) => {
  const d = db();
  const env = { DB: d, FIRSTROLE_STAFF_IDS: "owner", COMPANY_SOURCES: JSON.stringify([{ company: "Example",
    provider: "greenhouse", board: "example", careerUrl: "https://employer.example/careers" }]) };
  let reads = 0;
  let now = Date.parse("2026-11-15T02:29:59Z"); // 07:59:59 in India.
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url) => {
    reads++;
    return String(url).includes("/careers")
      ? new Response('<a href="https://boards.greenhouse.io/example">Jobs</a>')
      : Response.json({ jobs: [] });
  });
  const result = await (await advanceDaily(env)).json();
  assert.equal(result.status, "completed");
  assert.equal(result.id, "daily:2026-11-15T04");
  assert.equal(result.day, "2026-11-15");
  const repeated = await (await advanceDaily(env)).json();
  assert.equal(repeated.id, result.id);
  assert.equal(repeated.status, "completed");
  assert.equal(reads, 2);
  assert.equal(d.sql.prepare("SELECT COUNT(*) AS n FROM runs").get().n, 1);
  const state = await (await handleAPI(req("/state"), env)).json();
  assert.equal(state.runs[0].id, result.id);
  now += 1000;
  const next = await (await advanceDaily(env)).json();
  assert.equal(next.status, "completed");
  assert.equal(next.id, "daily:2026-11-15T08");
  assert.equal(reads, 4);
});

test("daily search respects an existing task lease", async () => {
  const d = db(), now = Date.now();
  const id = "daily:" + new Date(now + 330 * 60000).toISOString().slice(0, 10);
  d.sql.prepare("INSERT INTO runs VALUES (?,?,?,?,?,?,?,?)").run(id, "__firstrole_daily__", "running", now, now,
    now + 90000, 0, JSON.stringify({ id, tasks: [{ type: "company", company: {} }], events: [], total: 1 }));
  const result = await (await advanceDaily({ DB: d })).json();
  assert.equal(result.busy, true);
  assert.equal(d.sql.prepare("SELECT step FROM runs WHERE id=?").get(id).step, 0);
});

test("scheduled rate limit persists a delayed retry and resumes without duplicating a run", async (t) => {
  const d = db();
  let now = Date.parse("2026-11-15T02:40:00Z");
  t.mock.method(Date, "now", () => now);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    calls++;
    if (calls === 1) return new Response("Limited", {status: 429, headers: {"Retry-After": "15"}});
    return String(url).includes("/careers")
      ? new Response('<a href="https://boards.greenhouse.io/example">Jobs</a>')
      : Response.json({ jobs: [] });
  });
  const env = { DB: d, COMPANY_SOURCES: JSON.stringify([{ company: "Example",
    provider: "greenhouse", board: "example", careerUrl: "https://employer.example/careers" }]) };
  const failed = await (await advanceDaily(env)).json();
  assert.equal(failed.event.status, "retrying");
  const deferred = await (await advanceDaily(env)).json();
  assert.equal(deferred.nextAttemptAt, now + 15_000);
  assert.equal(calls, 1);
  now += 15_001;
  const recovered = await (await advanceDaily(env)).json();
  assert.equal(recovered.status, "completed");
  assert.equal(recovered.id, failed.id);
  assert.equal(calls, 3);
});

test("two portal leads map to one exact official vacancy and preserve both sources", async (t) => {
  const d = db();
  const company = {
    company: "Example Employer",
    provider: "official-html",
    postingPath: "/careers/",
    careerUrl: "https://employer.example/careers",
  };
  const detail = "https://employer.example/careers/data-analyst";
  const posting = {
    "@type": "JobPosting", title: "Data Analyst", hiringOrganization: { name: company.company },
    description: "Freshers are welcome.", employmentType: "FULL_TIME",
    jobLocation: { address: { addressCountry: "IN", addressLocality: "Pune" } },
  };
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === company.careerUrl) return new Response(`<a href="${detail}">Apply</a>`);
    assert.equal(url, detail);
    return new Response(`<script type="application/ld+json">${JSON.stringify(posting)}</script>`);
  });
  const env = { DB: d, FIRSTROLE_STAFF_IDS: "owner", COMPANY_SOURCES: JSON.stringify([company]) };
  const lead = { company: company.company, title: posting.title, location: "Pune, India" };
  const response = await handleAPI(req("/leads/import", { leads: [
    { ...lead, url: "https://www.linkedin.com/jobs/view/123/?utm_source=test" },
    { ...lead, url: "https://www.naukri.com/job-listings-example-123" },
  ] }), env);
  assert.equal(response.status, 200);
  const { results } = await response.json();
  assert.equal(results.length, 2);
  assert.equal(results[0].id, results[1].id);
  assert.equal(d.sql.prepare("SELECT COUNT(*) AS n FROM jobs").get().n, 1);
  assert.equal(d.sql.prepare("SELECT COUNT(*) AS n FROM job_sources").get().n, 3);
  assert.equal(d.sql.prepare("SELECT COUNT(*) AS n FROM job_decisions").get().n, 1);
  assert.equal(d.sql.prepare("SELECT COUNT(*) AS n FROM job_sources WHERE source_url LIKE '%utm_%'").get().n, 0);
});

test("daily recheck preserves unchanged approval and quarantines a changed posting", async (t) => {
  const d = db();
  const company = { company: "Example", provider: "greenhouse", board: "example", careerUrl: "https://employer.example/careers" };
  const env = { DB: d, FIRSTROLE_STAFF_IDS: "owner", COMPANY_SOURCES: JSON.stringify([company]) };
  let description = "Full-time. Freshers are welcome. No prior experience is required. Java SQL.";
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    if (url.includes("/careers")) return new Response('<a href="https://boards.greenhouse.io/example">Jobs</a>');
    const posting = { id: 123, title: "Java Developer", content: description, location: { name: "Pune, India" },
      absolute_url: "https://boards.greenhouse.io/example/jobs/123" };
    return Response.json(url.includes("/jobs/123") ? posting : { jobs: [posting] });
  });
  const run = await (await handleAPI(req("/runs", {}), env)).json();
  await handleAPI(req(`/runs/${run.id}/advance`, {}), env);
  const state = await (await handleAPI(req("/state"), env)).json();
  const jobId = state.review[0].id;
  await handleAPI(req(`/jobs/${encodeURIComponent(jobId)}/recheck`, {}), env);
  assert.equal((await (await handleAPI(req(`/jobs/${encodeURIComponent(jobId)}/approve`, { reviewed: true }), env)).json()).status, "verified");
  const refreshed = await (await advanceDaily(env)).json();
  assert.equal(refreshed.event.status, "complete");
  assert.equal(JSON.parse(d.sql.prepare("SELECT payload FROM jobs WHERE id=?").get(jobId).payload).status, "verified");
  await advanceDaily(env); // Finish discovery for this day.
  d.sql.prepare("DELETE FROM runs WHERE owner=?").run("__firstrole_daily__"); // Start a fresh test run after source changes.
  description += " Must have 2 years of professional experience.";
  const changed = await (await advanceDaily(env)).json();
  assert.equal(changed.event.status, "complete");
  const stored = JSON.parse(d.sql.prepare("SELECT payload FROM jobs WHERE id=?").get(jobId).payload);
  assert.equal(stored.status, "review");
  assert.equal(stored.staffReviewed, false);
});

test("staff confirm full-time for an official fresher job whose page never says it", async (t) => {
  const d = db();
  const company = { company: "Example", provider: "greenhouse", board: "example", careerUrl: "https://employer.example/careers" };
  const env = { DB: d, FIRSTROLE_STAFF_IDS: "owner", COMPANY_SOURCES: JSON.stringify([company]) };
  let description = "Freshers are welcome. No prior experience is required. Java SQL.";
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    if (url.includes("/careers")) return new Response('<a href="https://boards.greenhouse.io/example">Jobs</a>');
    const posting = { id: 123, title: "Java Developer", content: description, location: { name: "Pune, India" },
      absolute_url: "https://boards.greenhouse.io/example/jobs/123" };
    return Response.json(url.includes("/jobs/123") ? posting : { jobs: [posting] });
  });
  const run = await (await handleAPI(req("/runs", {}), env)).json();
  await handleAPI(req(`/runs/${run.id}/advance`, {}), env);
  const jobId = (await (await handleAPI(req("/state"), env)).json()).review[0].id;
  const path = (action) => `/jobs/${encodeURIComponent(jobId)}/${action}`;
  const held = await (await handleAPI(req(path("recheck"), {}), env)).json();
  assert.equal(held.reason, "Full-time employment is not explicit in the source.");
  let state = await (await handleAPI(req("/state"), env)).json();
  assert.equal(state.review[0].fullTimeOnly, true);
  // Approving without the confirmation leaves it held.
  assert.equal((await (await handleAPI(req(path("approve"), { reviewed: true }), env)).json()).status, "review");
  const approved = await (await handleAPI(req(path("approve"), { reviewed: true, fullTimeConfirmed: true }), env)).json();
  assert.equal(approved.status, "verified");
  assert.equal(approved.fullTimeConfirmed.by, "owner");
  assert.match(approved.reason, /staff confirmed it is full-time/);
  state = await (await handleAPI(req("/state"), env)).json();
  assert.equal(state.jobs.length, 1);
  // An unchanged page keeps it live on the daily recheck.
  await advanceDaily(env);
  assert.equal(JSON.parse(d.sql.prepare("SELECT payload FROM jobs WHERE id=?").get(jobId).payload).status, "verified");
  await advanceDaily(env);
  d.sql.prepare("DELETE FROM runs WHERE owner=?").run("__firstrole_daily__");
  // A changed page cancels the confirmation.
  description += " Work from our Pune office.";
  await advanceDaily(env);
  const stored = JSON.parse(d.sql.prepare("SELECT payload FROM jobs WHERE id=?").get(jobId).payload);
  assert.equal(stored.status, "review");
  assert.equal(stored.fullTimeConfirmed, undefined);
  // The confirmation cannot publish a job held for another reason.
  description = "Java SQL. Must have 2 years of professional experience.";
  await handleAPI(req(path("recheck"), {}), env);
  assert.equal((await handleAPI(req(path("approve"), { reviewed: true, fullTimeConfirmed: true }), env)).status, 409);
});

test("finishing yesterday's interrupted run still requests today's search", async (t) => {
  const d = db(), now = Date.now();
  const day = new Date(now + 330 * 60000 - 86400000).toISOString().slice(0, 10);
  const source = { company: "Example", provider: "greenhouse", board: "example", careerUrl: "https://employer.example/careers" };
  const id = "daily:" + day;
  d.sql.prepare("INSERT INTO runs VALUES (?,?,?,?,?,?,?,?)").run(id, "__firstrole_daily__", "running", now - 86400000,
    now - 86400000, 0, 0, JSON.stringify({ id, tasks: [{ type: "company", company: source, label: "Example" }], events: [], total: 1 }));
  t.mock.method(globalThis, "fetch", async (url) => String(url).includes("/careers")
    ? new Response('<a href="https://boards.greenhouse.io/example">Jobs</a>')
    : Response.json({ jobs: [] }));
  const env = { DB: d, COMPANY_SOURCES: JSON.stringify([source]) };
  const resumed = await (await advanceDaily(env)).json();
  assert.equal(resumed.status, "running");
  assert.equal(resumed.resumeToday, true);
  const today = await (await advanceDaily(env)).json();
  assert.equal(today.status, "completed");
  assert.notEqual(today.id, id);
});

test("FIRSTROLE_AUTO_APPROVE_OFFICIAL=1 auto-publishes eligible official jobs while still holding ineligible ones", async (t) => {
  const d = db();
  const company = { company: "Example", provider: "greenhouse", board: "example", careerUrl: "https://employer.example/careers" };
  const env = { DB: d, FIRSTROLE_STAFF_IDS: "owner", FIRSTROLE_AUTO_APPROVE_OFFICIAL: "1", COMPANY_SOURCES: JSON.stringify([company]) };
  const good = {
    id: 101,
    title: "Python Developer",
    content: "Full-time. Freshers are welcome. No prior experience is required.",
    location: { name: "Pune, India" },
    absolute_url: "https://boards.greenhouse.io/example/jobs/101",
  };
  const experienced = {
    id: 102,
    title: "Java Developer",
    content: "Full-time. Freshers are welcome. Minimum 2 years of experience required.",
    location: { name: "Pune, India" },
    absolute_url: "https://boards.greenhouse.io/example/jobs/102",
  };
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    if (url.includes("/careers")) return new Response('<a href="https://boards.greenhouse.io/example">Jobs</a>');
    if (url.includes("/jobs/101")) return Response.json(good);
    if (url.includes("/jobs/102")) return Response.json(experienced);
    return Response.json({ jobs: [good, experienced] });
  });
  let res;
  do {
    res = await (await advanceDaily(env)).json();
  } while (res.status === "running");
  assert.equal(res.status, "completed");
  subscribe(d, "student-1");
  const studentState = await (await handleAPI(req("/state", undefined, "student-1"), env)).json();
  assert.equal(studentState.jobs.length, 1);
  assert.equal(studentState.jobs[0].title, "Python Developer");
});

test("staff can publish a checked LinkedIn lead with its own label and withdraw it", async () => {
  const d = db();
  const lead = { id: "lead-1", title: "Software Engineer", company: "Example Startup", track: null,
    description: "Software Engineer Example Startup Pune", discoveryUrl: "https://www.linkedin.com/jobs/view/123/",
    source: "www.linkedin.com", location: "Pune", official: false, active: false, status: "review",
    checkedAt: Date.now() - 1000, reason: "Employer identity and its official careers URL need confirmation." };
  d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)").run(lead.id, lead.status, lead.checkedAt, JSON.stringify(lead));
  const env = { DB: d, FIRSTROLE_STAFF_IDS: "owner" };
  subscribe(d, "student");
  const checks = { linkOpen: true, companyReal: true, fresher: true, india: true };

  const staffState = await (await handleAPI(req("/state"), env)).json();
  assert.equal(staffState.review.find((j) => j.id === "lead-1").leadReady, true);
  assert.equal((await handleAPI(req("/jobs/lead-1/approve-lead", { track: "Java Developer", checks }, "student"), env)).status, 403);
  assert.equal((await handleAPI(req("/jobs/lead-1/approve-lead", { track: "Cooking", checks }), env)).status, 400);

  // Students apply on the company's own page: a job-site link or no link is refused.
  const companyApplyUrl = "https://examplestartup.in/careers/software-engineer";
  assert.equal((await handleAPI(req("/jobs/lead-1/approve-lead", { track: "Java Developer", checks }), env)).status, 400);
  assert.equal((await handleAPI(req("/jobs/lead-1/approve-lead",
    { track: "Java Developer", checks, companyApplyUrl: lead.discoveryUrl }), env)).status, 400);

  const partial = await (await handleAPI(req("/jobs/lead-1/approve-lead",
    { track: "Java Developer", checks: { ...checks, india: false }, companyApplyUrl }), env)).json();
  assert.equal(partial.status, "review");
  assert.equal((await (await handleAPI(req("/state", undefined, "student"), env)).json()).jobs.length, 0);

  const approved = await (await handleAPI(req("/jobs/lead-1/approve-lead", { track: "Java Developer", checks, companyApplyUrl }), env)).json();
  assert.equal(approved.status, "verified");
  assert.equal(approved.reviewTier, "staff-checked");
  assert.equal(approved.reviewedBy, "owner");
  assert.equal(approved.companyApplyUrl, companyApplyUrl);
  const student = await (await handleAPI(req("/state", undefined, "student"), env)).json();
  assert.deepEqual(student.jobs.map((j) => [j.id, j.reviewTier, j.track]), [["lead-1", "staff-checked", "Java Developer"]]);
  const page = await (await handleAPI(req("/jobs?track=Java%20Developer", undefined, "student"), env)).json();
  assert.equal(page.jobs.length, 1);

  // A later alert for the same job does not undo the staff check.
  const { collectLeads } = await import("../server/collection.mjs");
  await collectLeads(d, [], [{ url: lead.discoveryUrl, title: lead.title, company: lead.company, location: "Pune" }]);
  assert.equal((await (await handleAPI(req("/state", undefined, "student"), env)).json()).jobs.length, 1);

  const withdrawn = await (await handleAPI(req("/jobs/lead-1/withdraw", { note: "Position closed." }), env)).json();
  assert.equal(withdrawn.status, "review");
  assert.match(withdrawn.reason, /Withdrawn by staff\. Position closed\./);
  assert.equal((await (await handleAPI(req("/state", undefined, "student"), env)).json()).jobs.length, 0);
});

test("official vacancies cannot be published through the checked-lead shortcut", async () => {
  const d = db();
  const job = { id: "official-1", title: "Java Developer", company: "Example", official: true,
    discoveryUrl: "https://boards.greenhouse.io/example/jobs/1", status: "review", checkedAt: Date.now() };
  d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)").run(job.id, job.status, job.checkedAt, JSON.stringify(job));
  const env = { DB: d, FIRSTROLE_STAFF_IDS: "owner" };
  const response = await handleAPI(req("/jobs/official-1/approve-lead",
    { track: "Java Developer", checks: { linkOpen: true, companyReal: true, fresher: true, india: true } }), env);
  assert.equal(response.status, 409);
});

test("every lead reaches staff even when hundreds of newer rejected rows exist", async () => {
  const d = db();
  const insert = d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)");
  const old = Date.now() - 86400000;
  insert.run("lead-old", "review", old, JSON.stringify({ id: "lead-old", title: "Java Developer", official: false,
    discoveryUrl: "https://www.linkedin.com/jobs/view/9/", status: "review", checkedAt: old }));
  for (let i = 0; i < 600; i++)
    insert.run("rejected-" + i, "rejected", Date.now(), JSON.stringify({ id: "rejected-" + i, title: "Senior Engineer",
      official: false, status: "rejected", checkedAt: Date.now() }));
  const state = await (await handleAPI(req("/state"), { DB: d, FIRSTROLE_STAFF_IDS: "owner" })).json();
  assert.equal(state.review.filter((j) => j.leadReady).map((j) => j.id).join(), "lead-old");
  assert.equal(new Set(state.review.map((j) => j.id)).size, state.review.length);
});

test("paid students can look up people at one company a day and never see contact or network data", async (t) => {
  const d = db();
  const job = { id: "v1", title: "Python Developer", company: "People Co", track: "Python Developer",
    description: "Full-time. Freshers are welcome. No prior experience is required.", employment: "Full-time",
    official: true, sourceLinked: true, independentCheck: true, active: true, checkedAt: Date.now(),
    staffReviewed: true, indiaEligible: true, status: "verified" };
  d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)").run(job.id, "verified", job.checkedAt, JSON.stringify(job));
  const env = { DB: d, FIRSTROLE_STAFF_IDS: "owner", HAPPENSTANCE_API_KEY: "k", HAPPENSTANCE_DAILY_LIMIT: "5" };
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).endsWith("/v1/chat")) return Response.json({ id: "c1", turn_id: "t1" });
    if (String(url).includes("/turns/")) return Response.json({ status: "completed" });
    return Response.json({ people: [{ person_id: "p1", name: "A. Person", headline: "Data Engineer at People Co",
      linkedin_url: "https://www.linkedin.com/in/a", email: "a@people.example", phone: "+91",
      happenstance_url: "https://happenstance.ai/p1", mutuals: [{ name: "Friend" }] }], has_more: false });
  });
  assert.equal((await handleAPI(req("/referrals", { jobId: "v1" }, "student"), env)).status, 403);
  subscribe(d, "student");
  const started = await (await handleAPI(req("/referrals", { jobId: "v1" }, "student"), env)).json();
  const done = await (await handleAPI(req(`/referrals/${started.id}`, undefined, "student"), env)).json();
  assert.equal(done.status, "completed");
  const allowed = ["current_company", "current_title", "headline", "linkedin_url", "name", "person_id"];
  assert.ok(Object.keys(done.people[0]).every((key) => allowed.includes(key)));
  assert.equal(done.people[0].linkedin_url, "https://www.linkedin.com/in/a");
  assert.equal(JSON.stringify(done).includes("a@people.example"), false);
  assert.equal((await handleAPI(req("/referrals", { jobId: "v1" }, "student"), env)).status, 429);
  const state = await (await handleAPI(req("/state", undefined, "student"), env)).json();
  assert.equal(state.referrals[0].people[0].name, "A. Person");
  assert.equal(JSON.stringify(state.referrals).includes("mutuals"), false);
  assert.equal(typeof state.trust.blockedThisWeek, "number");
});

test("a LinkedIn lead gets the LinkedIn link only when the company's own careers page sends applicants there", async (t) => {
  const d = db();
  const lead = { id: "lead-2", title: "Junior Software Developer", company: "Example Startup", track: null,
    description: "Junior Software Developer Example Startup Pune", discoveryUrl: "https://www.linkedin.com/jobs/view/456/",
    source: "www.linkedin.com", location: "Pune", official: false, active: false, status: "review", checkedAt: Date.now() - 1000 };
  const naukri = { ...lead, id: "lead-3", discoveryUrl: "https://www.naukri.com/job-listings-junior-software-developer-1" };
  for (const job of [lead, naukri]) d.sql.prepare("INSERT INTO jobs VALUES (?,?,?,?)").run(job.id, job.status, job.checkedAt, JSON.stringify(job));
  const env = { DB: d, FIRSTROLE_STAFF_IDS: "owner" };
  subscribe(d, "student");
  const pages = {
    "https://examplestartup.in/careers": '<h1>Careers</h1><a href="https://www.linkedin.com/company/examplestartup/jobs/">Open positions</a>',
    "https://examplestartup.in/about": '<h1>About</h1><a href="https://www.linkedin.com/company/examplestartup/">Follow us</a>',
  };
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
    if (pages[url] !== undefined) return new Response(pages[url], { headers: { "content-type": "text/html" } });
    return new Response("refused", { status: 403 });
  });
  const checks = { linkOpen: true, companyReal: true, fresher: true, india: true };
  const ask = (id, body) => handleAPI(req(`/jobs/${id}/approve-lead`, { track: "Software Engineer", checks, route: "linkedin", ...body }), env);
  // Only a LinkedIn job can take this route.
  assert.equal((await ask("lead-3", { companyCareersUrl: "https://examplestartup.in/careers", linkedinConfirmed: true })).status, 409);
  // The proof must be the company's own page, and it must link to LinkedIn jobs or applying.
  assert.equal((await ask("lead-2", { companyCareersUrl: "https://www.linkedin.com/company/examplestartup/jobs/", linkedinConfirmed: true })).status, 400);
  assert.equal((await ask("lead-2", { companyCareersUrl: "https://examplestartup.in/about", linkedinConfirmed: true })).status, 409);
  // A page that refuses to be read needs the staff member's word.
  assert.equal((await ask("lead-2", { companyCareersUrl: "https://blocked.example/careers" })).status, 409);
  const byStaff = await (await ask("lead-2", { companyCareersUrl: "https://blocked.example/careers", linkedinConfirmed: true })).json();
  assert.equal(byStaff.linkedinRouteCheck.by, "owner");

  const approved = await (await ask("lead-2", { companyCareersUrl: "https://examplestartup.in/careers", linkedinConfirmed: true })).json();
  assert.equal(approved.status, "verified");
  assert.equal(approved.applyRoute, "linkedin");
  assert.equal(approved.companyCareersUrl, "https://examplestartup.in/careers");
  assert.deepEqual([approved.linkedinRouteCheck.by, approved.linkedinRouteCheck.link], ["agent", "https://www.linkedin.com/company/examplestartup/jobs/"]);
  const student = await (await handleAPI(req("/state", undefined, "student"), env)).json();
  assert.deepEqual(student.jobs.map((j) => [j.id, j.applyRoute]), [["lead-2", "linkedin"]]);

  // Switching back to the company route clears the LinkedIn route.
  const company = await (await handleAPI(req("/jobs/lead-2/approve-lead", { track: "Software Engineer", checks,
    route: "company", companyApplyUrl: "https://examplestartup.in/careers/junior-software-developer" }), env)).json();
  assert.deepEqual([company.applyRoute, company.companyCareersUrl, company.status], ["company", undefined, "verified"]);
});

test("students' apply links follow one rule on the server and in the app", async () => {
  const { studentApplyUrl } = await import("../server/policy.mjs");
  const { applyLink } = await import("../src/student/shared.js");
  const base = { reviewTier: "staff-checked", discoveryUrl: "https://www.linkedin.com/jobs/view/9/" };
  for (const job of [
    { officialUrl: "https://kizora.example/careers#python-developer" },
    { ...base, companyApplyUrl: "https://kizora.example/careers/python" },
    { ...base, applyRoute: "linkedin", companyCareersUrl: "https://kizora.example/careers" },
    { ...base, applyRoute: "linkedin", discoveryUrl: "https://www.naukri.com/job-listings-x-1" },
    { ...base },
    { discoveryUrl: "https://www.linkedin.com/jobs/view/9/" },
  ])
    assert.equal(applyLink(job), studentApplyUrl(job), JSON.stringify(job));
});
