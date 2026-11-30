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
