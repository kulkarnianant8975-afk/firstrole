import { readFile } from "node:fs/promises";
import { env } from "./runtime-env.mjs";
import { careerContact, read, registry } from "../server/providers.mjs";
import {collectLeads} from "../server/collection.mjs";
const file = process.argv[2];
if (!file)
  throw new Error(
    "Usage: npm run jobs:ingest -- /absolute/path/to/discovered-leads.json",
  );
const leads = JSON.parse(await readFile(file, "utf8"));
if (!Array.isArray(leads) || leads.length > 100)
  throw new Error("Expected an array containing at most 100 leads.");
const companies = registry(env);
const result=await collectLeads(env.DB,companies,leads);
console.log(JSON.stringify(result.counts));
for(const row of result.results)console.log(JSON.stringify(row));
if(result.counts.errors)process.exitCode=1;

for (const company of companies.filter((c) => c.provider === "official-html")) {
  try {
    const html = await read(company.careerUrl);
    const contact = await careerContact(company, html);
    await env.DB.prepare(
      "INSERT INTO contacts (id,payload) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
    )
      .bind(contact.id, JSON.stringify(contact))
      .run();
    console.log(
      JSON.stringify({
        company: company.company,
        contact: contact.email || "Official careers page",
      }),
    );
  } catch (error) {
    console.error(
      JSON.stringify({ company: company.company, contactError: error.message }),
    );
  }
}
