import test from "node:test";
import assert from "node:assert/strict";
import { parseSheetRows, verifySheetCompany, syncSheetSources } from "../server/sheet-intake.mjs";

test("parseSheetRows parses quoted multi-line company names and multiple HR emails", () => {
  const csv = [
    "SR NO,Call Date,Source,Company Name,HR Phone,Column 1,Call Outcome,Location,HR Email,Email Outcome",
    '1,01-Dec-2026,Naukri,"Nova Technologies\n",919876543210,https://www.novatechnologies.com,Interested,Pune,HR@novatechnologies.com,Mailed',
    '2,01-Dec-2026,Naukri,Clininfotech,83744 57387,https://clininfotech.com/,call back,Pune,"hr@clininfotech.com \n careers@clininfotech.com",Mail not Delivered',
  ].join("\r\n");

  const rows = parseSheetRows(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].company, "Nova Technologies");
  assert.deepEqual(rows[0].hrEmails, ["hr@novatechnologies.com"]);
  assert.deepEqual(rows[1].hrEmails, ["hr@clininfotech.com", "careers@clininfotech.com"]);
  assert.equal(rows[1].emailOutcome, "Mail not Delivered");
});

test("verifySheetCompany accepts matching website + ATS and holds mismatches/closed/bounced", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).startsWith("https://www.novatechnologies.com")) {
      return new Response('<a href="https://boards.greenhouse.io/novatech">Careers</a>', {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    if (String(url).startsWith("https://www.syntrex.ca")) {
      return new Response("<html><body>Syntrex</body></html>", { status: 200 });
    }
    throw new Error("Unexpected " + url);
  });

  const ok = await verifySheetCompany({
    company: "Nova Technologies",
    website: "https://www.novatechnologies.com",
    hrPhone: "919876543210",
    hrEmails: ["hr@novatechnologies.com"],
    location: "Pune",
    callOutcome: "Interested",
    emailOutcome: "Mailed",
  });
  assert.equal(ok.verified, true);
  assert.equal(ok.sourceConfig?.provider, "greenhouse");
  assert.equal(ok.sourceConfig?.board, "novatech");
  assert.equal(ok.email, "hr@novatechnologies.com");

  const mismatch = await verifySheetCompany({
    company: "Syntrex Technology",
    website: "https://www.syntrex.ca/",
    hrPhone: "",
    hrEmails: ["hr@synerax.in"],
    location: "Pune",
    callOutcome: "",
    emailOutcome: "Mailed",
  });
  assert.equal(mismatch.verified, false);
  assert.match(mismatch.reason, /does not match/i);

  const closed = await verifySheetCompany({
    company: "Primohunt",
    website: "https://primohunt.com/",
    hrPhone: "917559333066",
    hrEmails: ["hr@primohunt.com"],
    location: "Noida",
    callOutcome: "IT Requirement closed",
    emailOutcome: "Mailed",
  });
  assert.equal(closed.verified, false);
  assert.match(closed.reason, /closed/i);
});

test("syncSheetSources skips cleanly when FIRSTROLE_SHEET_CSV_URL is absent", async () => {
  const res = await syncSheetSources(null, {});
  assert.equal(res.skipped, true);
});
