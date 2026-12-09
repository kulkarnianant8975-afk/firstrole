import test from "node:test";
import assert from "node:assert/strict";
import { canonicalJobURL, extractJobAlerts } from "../server/email-alerts.mjs";
test("email tracking and login tokens are removed before storing URLs", () => {
  assert.equal(canonicalJobURL("https://in.linkedin.com/jobs/view/java-developer-at-employer-123/?trk=example"),
    "https://www.linkedin.com/jobs/view/123/");
  assert.equal(
    canonicalJobURL(
      "https://www.linkedin.com/comm/jobs/view/123/?otpToken=secret&trackingId=private",
    ),
    "https://www.linkedin.com/jobs/view/123/",
  );
  assert.equal(
    canonicalJobURL(
      "https://www.naukri.com/jd/job-listings-java-company-pune-0-to-1-years-123?token=private",
    ),
    "https://www.naukri.com/job-listings-java-company-pune-0-to-1-years-123",
  );
  assert.equal(
    canonicalJobURL("https://linkedin.com.evil.example/jobs/view/123"),
    null,
  );
  assert.equal(
    canonicalJobURL(
      "https://www.linkedin.com/job-alert-email-unsubscribe?token=private",
    ),
    null,
  );
});
test("LinkedIn email cards extract title employer and location and deduplicate", () => {
  const text =
    "Your job alert for India\nJava Developer\nExample Corp\nPune\n\nThis company is actively hiring\nView job: https://www.linkedin.com/comm/jobs/view/123/?token=secret\n";
  const email = {
    id: "mail",
    from: "LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>",
    text,
  };
  const result = extractJobAlerts([email, email]);
  assert.equal(result.leads.length, 1);
  assert.equal(result.leads[0].company, "Example Corp");
  assert.equal(result.leads[0].location, "Pune");
  assert.equal(result.leads[0].track, "Java Developer");
  assert.equal(result.leads[0].discoveryExclusion, null);
});
test("Naukri HTML cards extract canonical links and positive experience ranges", () => {
  const html =
    '<a href="https://www.naukri.com/jd/job-listings-java-dev-example-pune-2-to-5-years-123?tracking=secret">Java Developer</a><span>Example</span><span>4.2</span><span>Pune</span>';
  const result = extractJobAlerts([
    { id: "mail", from: "Jobs <jobs@naukrimail.com>", html },
  ]);
  assert.equal(result.leads.length, 1);
  assert.equal(result.leads[0].company, "Example");
  assert.equal(result.leads[0].location, "Pune");
  assert.match(result.leads[0].discoveryExclusion, /above zero/);
});
test("unrelated senders cannot populate alert intake", () =>
  assert.equal(
    extractJobAlerts([
      {
        from: "attacker@linkedin.com.evil.example",
        text: "Java Developer\nExample\nPune\nView job: https://www.linkedin.com/jobs/view/123/",
      },
    ]).ignoredMessages,
    1,
  ));
test("Internshala, Foundit and Wellfound alerts canonicalize cleanly", () => {
  assert.equal(
    canonicalJobURL("https://internshala.com/job/detail/fresher-python-developer-job-in-pune-at-example123?utm_source=email"),
    "https://internshala.com/job/detail/fresher-python-developer-job-in-pune-at-example123",
  );
  assert.equal(
    canonicalJobURL("https://www.foundit.in/job/java-developer-pune-12345?utm_medium=alert"),
    "https://www.foundit.in/job/java-developer-pune-12345",
  );
  assert.equal(
    canonicalJobURL("https://wellfound.com/jobs/3141592-junior-data-analyst?source=email"),
    "https://wellfound.com/jobs/3141592-junior-data-analyst",
  );
  const res = extractJobAlerts([
    {
      id: "i1",
      from: "Internshala <alerts@internshala.com>",
      html: '<a href="https://internshala.com/job/detail/python-developer-123?trk=1">Python Developer</a><span>Example Labs</span><span>Pune</span>',
    },
  ]);
  assert.equal(res.leads.length, 1);
  assert.equal(res.leads[0].track, "Python Developer");
  assert.equal(res.leads[0].company, "Example Labs");
});
test("LinkedIn greeting and header lines are not read as jobs, and non-IT titles are excluded", () => {
  const text = [
    "Hi Anant,",
    "33 new jobs match your preferences.",
    "Software Engineer",
    "Example Startup",
    "Pune, Maharashtra, India",
    "View job: https://www.linkedin.com/comm/jobs/view/111/?trackingId=x",
    "----------------------------------------",
    "Mechanical Design Engineer",
    "Example Motors",
    "Chennai",
    "View job: https://www.linkedin.com/comm/jobs/view/222/",
    "----------------------------------------",
    "Expand your search",
    "Edit alert https://www.linkedin.com/jobs/jam/manage/1",
  ].join("\n");
  const { leads } = extractJobAlerts([{ id: "m1", from: "LinkedIn <jobalerts-noreply@linkedin.com>", text }]);
  assert.deepEqual(leads.map((l) => [l.title, l.company, l.location]), [
    ["Software Engineer", "Example Startup", "Pune, Maharashtra, India"],
    ["Mechanical Design Engineer", "Example Motors", "Chennai"],
  ]);
  assert.equal(leads[0].discoveryExclusion, null);
  assert.equal(leads[1].discoveryExclusion, "The title is outside our IT tracks.");
});

test("titles garbled by a wrong decoding step are repaired; LinkedIn's newer header lines are skipped", async () => {
  const { repairMojibake } = await import("../server/email-alerts.mjs");
  assert.equal(repairMojibake("Software Developer â\u0080\u0093 Fresher"), "Software Developer – Fresher");
  assert.equal(repairMojibake("ð\u009f\u0093¢ Freshers Hiring"), "📢 Freshers Hiring");
  assert.equal(repairMojibake("Café Coffee Day"), "Café Coffee Day");
  const text = [
    "‌Hi Anant,",
    "Johnson Controls is hiring for a Design Engineer role. This is based on your alert for “python developer”.",
    "Python Developer â\u0080\u0093 Fresher",
    "Example Labs",
    "Pune, Maharashtra, India",
    "View job: https://www.linkedin.com/comm/jobs/view/333/",
    "----------------------------------------",
    "You’ll receive notifications when new jobs are posted that match your search preferences.",
  ].join("\n");
  const { leads } = extractJobAlerts([{ id: "m2", from: "LinkedIn <jobalerts-noreply@linkedin.com>", text }]);
  assert.deepEqual(leads.map((l) => [l.title, l.company, l.location]),
    [["Python Developer – Fresher", "Example Labs", "Pune, Maharashtra, India"]]);
});
