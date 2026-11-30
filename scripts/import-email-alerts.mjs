import { readFile, writeFile } from "node:fs/promises";
import { extractJobAlerts } from "../server/email-alerts.mjs";
const input = process.argv[2],
  output = process.argv[3] || ".local/email-leads.json";
if (!input) throw new Error("Provide the sanitized Gmail alert export path.");
const messages = JSON.parse(await readFile(input, "utf8"));
if (!Array.isArray(messages) || messages.length > 100)
  throw new Error("Expected at most 100 alert messages.");
const result = extractJobAlerts(messages);
await writeFile(output, JSON.stringify(result.leads, null, 2) + "\n", {
  mode: 0o600,
});
console.log(
  JSON.stringify({
    messages: messages.length,
    uniqueJobLinks: result.leads.length,
    excluded: result.leads.filter((l) => l.discoveryExclusion).length,
    heldForVerification: result.leads.filter((l) => !l.discoveryExclusion)
      .length,
    ignoredMessages: result.ignoredMessages,
    output,
  }),
);
