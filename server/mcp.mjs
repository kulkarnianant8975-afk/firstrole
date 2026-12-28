// The 1St-Role MCP server (Streamable HTTP, stateless JSON responses).
// Claude connects with the agent key, either as "Authorization: Bearer <key>" or
// in the address: https://<site>/mcp/<key>. Signed-in staff may also call it.
import { advanceDaily, isStaff } from "./api.mjs";
import { digest } from "./policy.mjs";
import { getBrief, submitJob, readPage, listJobs, removeJob, confirmFullTime, confirmEmployerSite, addCompanies, reportLead, publishLinkedInJob, ToolError } from "./agent-tools.mjs";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const INSTRUCTIONS = `1St-Role publishes verified full-time IT jobs for freshers in India.
You are its research agent. Work like this:
1. Call get_brief for today's rules, live jobs, held jobs, waiting leads and what was already submitted.
2. Work through leads_to_find_on_company_sites: find each on the company's own site and submit it, publish a fresher-titled LinkedIn-only lead with publish_linkedin_job, or close it with report_lead. Then search the web city by city and track by track (see tracks in get_brief) for openings that freshers (0, 0–1 or 0–2 years) can apply to, on employers' own careers pages or hiring systems. Use job sites only as hints.
3. Open each employer page with read_page and submit vacancies with submit_job, copying passages exactly from read_page's text. 1St-Role re-reads the page and applies fixed rules; read the outcome and reason it returns.
4. Use list_jobs(status "live") and remove_job for jobs that have closed, became old, or turn out to charge a fee or need experience.
5. Use confirm_full_time for held jobs whose page shows a regular full-time role without saying "full-time".
6. Use confirm_employer for every company in companies_to_confirm: open its website and say whether it is the hiring company's own site or a job site, staffing firm or training seller.
7. Add employers worth watching every day with add_companies.
Data Science and Data Analyst are the priority tracks: get_brief lists their leads and companies first, and most of your searching should be for them.
Never submit internships, contracts, part-time roles, or jobs that ask for a fee.`;

const str = (description) => ({ type: "string", description });
const tools = [
  {
    name: "get_brief",
    description: "Today's rules, the jobs students can see now, jobs held and why, job-site leads to find on company websites, and addresses already submitted in the last 14 days. Call this first.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: (db, env) => getBrief(db, env),
  },
  {
    name: "submit_job",
    description: "Hand in one vacancy from an employer's own website or hiring system. 1St-Role reads the page twice, checks the copied passages and date are on it, applies the fresher, India, full-time, 30-day and no-fee rules, and publishes it if everything passes. Returns published, held or rejected with the reason.",
    inputSchema: {
      type: "object",
      properties: {
        url: str("The job's own page on the employer's website or hiring system (not LinkedIn, Naukri or another job site)."),
        company: str("The employer's name."),
        title: str("The job title as written on the page."),
        location: str("City and state in India, or 'Remote – India', as on the page."),
        description_excerpt: str("At least 150 characters copied word for word from the job description: one continuous passage."),
        experience_quote: str("The exact sentence on the page that says freshers, 0–1 years or 0–2 years can apply."),
        posted_date: str("YYYY-MM-DD, only if the page shows the date it was posted."),
        employment_type: str("As written on the page, e.g. 'Full-time' or 'Permanent'."),
        full_time_reason: str("Only when the page never says full-time: what on the page shows it is a regular full-time job."),
        careers_url: str("The employer's careers page, so 1St-Role watches it every day."),
      },
      required: ["url", "company", "title", "location", "description_excerpt", "experience_quote"],
      additionalProperties: false,
    },
    run: (db, env, args) => submitJob(db, env, args),
  },
  {
    name: "read_page",
    description: "Read an employer's page exactly as 1St-Role reads it (JavaScript pages are rendered). Returns the text that submit_job checks passages against, every date on the page, structured job postings, and links (careers and job links first). Always copy description_excerpt and experience_quote from this text, not from WebFetch, which summarises.",
    inputSchema: {
      type: "object",
      properties: { url: str("The employer's page (https)."), offset: { type: "integer", minimum: 0, description: "For long pages: next_offset from the previous call." } },
      required: ["url"], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: (db, env, args) => readPage(db, env, args),
  },
  {
    name: "list_jobs",
    description: "Jobs by status: live (students see them), held (official jobs that failed a rule; the reason says which) or rejected.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["live", "held", "rejected"] },
        query: str("Optional words to filter by company, title, place or reason."),
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: (db, env, args) => listJobs(db, args),
  },
  {
    name: "remove_job",
    description: "Take a job down: it closed, the page now asks for experience or a fee, it is not really the employer's, or it is too old.",
    inputSchema: {
      type: "object",
      properties: { job_id: str("job_id from get_brief or list_jobs."), reason: str("What you saw, in one sentence.") },
      required: ["job_id", "reason"], additionalProperties: false,
    },
    annotations: { destructiveHint: true },
    run: (db, env, args) => removeJob(db, args),
  },
  {
    name: "confirm_full_time",
    description: "For a held job whose only problem is that its page never says 'full-time': confirm it is a regular full-time role. 1St-Role re-reads the page and publishes it if nothing changed.",
    inputSchema: {
      type: "object",
      properties: { job_id: str("job_id from get_brief (held_only_for_full_time)."), reason: str("What on the page shows it is full-time.") },
      required: ["job_id", "reason"], additionalProperties: false,
    },
    run: (db, env, args) => confirmFullTime(db, env, args),
  },
  {
    name: "confirm_employer",
    description: "For a company in get_brief's companies_to_confirm: say whether its website is the hiring company's own site. 1St-Role found these sites by itself (from a name in a job alert, a search or a blog link) and keeps their jobs hidden until this one check. employer true: its waiting jobs are read again and published if every rule still passes. employer false (a job board or aggregator listing other companies' jobs, a staffing or recruitment firm hiring for clients, a training institute, or a site that sends applicants to another job site): the site is dropped for good and its jobs removed.",
    inputSchema: {
      type: "object",
      properties: {
        company_id: str("company_id from companies_to_confirm."),
        employer: { type: "boolean", description: "true only when the site is the website of the company that itself hires for these jobs." },
        reason: str("What on the site shows it, in one sentence."),
      },
      required: ["company_id", "employer", "reason"], additionalProperties: false,
    },
    run: (db, env, args) => confirmEmployerSite(db, env, args),
  },
  {
    name: "add_companies",
    description: "Add IT employers in India for 1St-Role to watch: it reads their careers pages every day.",
    inputSchema: {
      type: "object",
      properties: {
        companies: {
          type: "array", maxItems: 50,
          items: {
            type: "object",
            properties: { name: str("Company name."), website: str("Home page, https."), careers_url: str("Careers page, if known.") },
            required: ["name", "website"], additionalProperties: false,
          },
        },
      },
      required: ["companies"], additionalProperties: false,
    },
    run: (db, env, args) => addCompanies(db, args),
  },
  {
    name: "report_lead",
    description: "Close or park a lead from get_brief after looking for it. not_on_company_site parks it for 7 days; the other outcomes remove it from the queue.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: str("job_id of the lead from get_brief."),
        outcome: { type: "string", enum: ["not_on_company_site", "not_fresher", "closed", "not_a_real_vacancy", "outside_tracks_or_india"] },
        note: str("What you found, in one sentence."),
      },
      required: ["job_id", "outcome", "note"], additionalProperties: false,
    },
    run: (db, env, args) => reportLead(db, args),
  },
  {
    name: "publish_linkedin_job",
    description: "Publish a LinkedIn lead (linkedin_job and fresher_in_title in get_brief) whose company has no job page of its own. 1St-Role reads the company's website and publishes for 7 days, applying on LinkedIn, only if the site names the company and links to its LinkedIn. Use only after you could not find the job on the company's own site.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: str("job_id of the lead from get_brief."),
        company_website: str("The company's own website (home or careers page) that links to its LinkedIn."),
        note: str("Why you are confident the company is real and hiring freshers."),
      },
      required: ["job_id", "company_website", "note"], additionalProperties: false,
    },
    run: (db, env, args) => publishLinkedInJob(db, env, args),
  },
  {
    name: "advance_daily_search",
    description: "Run the next step of 1St-Role's own scheduled search. Repeat until completed or partial.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async (db, env) => {
      const outcome = await advanceDaily(env);
      return outcome instanceof Response ? outcome.json() : outcome;
    },
  },
];

async function sameSecret(given, expected) {
  return Boolean(given && expected && expected.length >= 32) && (await digest(given)) === (await digest(expected));
}

export async function authorised(request, env) {
  const header = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const inPath = new URL(request.url).pathname.match(/^\/mcp\/([^/]+)$/)?.[1];
  return (await sameSecret(header || inPath, env.FIRSTROLE_MCP_TOKEN)) || isStaff(request, env);
}

async function answer(message, request, env) {
  const { id = null, method, params } = message ?? {};
  const reply = (payload) => ({ jsonrpc: "2.0", id, ...payload });
  switch (method) {
    case "initialize":
      return reply({ result: {
        protocolVersion: VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "1st-role", title: "1St-Role jobs", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      } });
    case "ping":
      return reply({ result: {} });
    case "tools/list":
      return reply({ result: { tools: tools.map(({ run, ...tool }) => tool) } });
    case "tools/call": {
      const tool = tools.find((item) => item.name === params?.name);
      if (!tool) return reply({ error: { code: -32602, message: "Unknown tool" } });
      try {
        if (!env.DB) throw new ToolError("Storage is not available.");
        const result = await tool.run(env.DB, env, params?.arguments || {});
        return reply({ result: { content: [{ type: "text", text: JSON.stringify(result) }], isError: false } });
      } catch (error) {
        if (!(error instanceof ToolError)) console.error("MCP tool", tool.name, error);
        return reply({ result: { content: [{ type: "text", text: error instanceof ToolError ? error.message : "1St-Role failed: " + error.message }], isError: true } });
      }
    }
    default:
      return method?.startsWith("notifications/") ? null : reply({ error: { code: -32601, message: "Unknown method" } });
  }
}

export async function handleMCP(request, env) {
  const headers = { "Cache-Control": "no-store" };
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { ...headers, Allow: "POST" } });
  if (!(await authorised(request, env)))
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "1St-Role agent key required." } },
      { status: 401, headers });
  let message;
  try {
    message = JSON.parse(await request.text());
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON" } }, { status: 400, headers });
  }
  const replies = (await Promise.all([message].flat().map((item) => answer(item, request, env)))).filter(Boolean);
  if (!replies.length) return new Response(null, { status: 202, headers });
  return Response.json(Array.isArray(message) ? replies : replies[0], { headers });
}
