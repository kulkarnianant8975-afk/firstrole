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

test("UTF-8 text in quoted-printable and 8-bit parts keeps its characters", () => {
  // The IMAP reader holds raw bytes as latin1 characters, as here.
  const bytes = (text) => Buffer.from(text, "utf8").toString("latin1");
  const raw = [
    "From: LinkedIn <jobalerts-noreply@linkedin.com>",
    "Subject: Jobs",
    'Content-Type: multipart/alternative; boundary="b"',
    "",
    "--b",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: quoted-printable",
    "",
    "Software Developer =E2=80=93 Fresher",
    "--b",
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    bytes("<p>You’ll love it – 📢</p>"),
    "--b--",
  ].join("\r\n");
  const parsed = parseRawEmail(raw);
  assert.equal(parsed.text.trim(), "Software Developer – Fresher");
  assert.equal(parsed.html.trim(), "<p>You’ll love it – 📢</p>");
});

test("a nested part whose boundary has capital letters is still split (Naukri's emails)", () => {
  const raw = [
    "From: Naukri <info@naukri.com>",
    "Subject: Jobs for you",
    'Content-Type: multipart/mixed; boundary="----=_Part_11_22.33"',
    "",
    "------=_Part_11_22.33",
    'Content-Type: multipart/alternative; boundary="----=_Part_44_55.66"',
    "",
    "------=_Part_44_55.66",
    "Content-Type: text/x-amp-html; charset=UTF-8",
    "",
    "<html amp4email>amp version</html>",
    "------=_Part_44_55.66",
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: quoted-printable",
    "",
    '<a href=3D"https://www.naukri.com/job-listings-python-developer-pune-0-to-1-years-101">Python Developer</a>',
    "------=_Part_44_55.66--",
    "------=_Part_11_22.33--",
  ].join("\r\n");
  const parsed = parseRawEmail(raw);
  assert.match(parsed.html, /job-listings-python-developer/);
  assert.doesNotMatch(parsed.html, /amp version/);
  assert.equal(parsed.text, "");
});
