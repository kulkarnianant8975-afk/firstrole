import test from "node:test";
import assert from "node:assert/strict";
import { parseRawEmail, pollImapAlerts } from "../server/imap-intake.mjs";

test("parseRawEmail decodes multipart MIME with quoted-printable and base64", () => {
  const htmlRaw = '<a href="https://www.naukri.com/job-listings-python-fresher-123">Python Developer</a><span>Acme</span><span>Pune</span>';
  const htmlB64 = Buffer.from(htmlRaw, "utf8").toString("base64");
  const raw = [
    "From: LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>",
    "Subject: Python Developer alerts",
    "Message-ID: <msg-1@linkedin.com>",
    'Content-Type: multipart/alternative; boundary="b123"',
    "",
    "--b123",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: quoted-printable",
    "",
    "Python Developer=0AView job: https://www.linkedin.com/jobs/view/999/",
    "--b123",
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    htmlB64,
    "--b123--",
  ].join("\r\n");

  const parsed = parseRawEmail(raw);
  assert.equal(parsed.id, "<msg-1@linkedin.com>");
  assert.equal(parsed.from, "LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>");
  assert.ok(parsed.text.includes("https://www.linkedin.com/jobs/view/999/"));
  assert.equal(parsed.html, htmlRaw);
});

test("pollImapAlerts skips cleanly when IMAP credentials are absent", async () => {
  const res = await pollImapAlerts(null, [], {});
  assert.equal(res.skipped, true);
});
