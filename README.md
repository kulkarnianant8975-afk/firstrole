# FirstRole

A React website for the Parbhani institute’s fresher placement workflow, covering Java Developer, Python Developer, Data Science and Data Analyst roles.

## Current local delivery — 15 November 2026

Implemented: responsive dashboard, role/skill/location filtering, evidence drawer, saved jobs, CSV export, staff review, company-contact sources, search progress, server persistence, source adapters and a Happenstance API integration. Demo records are fictional and never enter the live database. No real candidates, employers or introductions have been fabricated.

The latest build has a real-data student feed, saved role/city/remote preferences and server-enforced staff permissions. Staff-only source configuration and search actions stay out of the student view. The Hostinger deployment is served over HTTPS at `https://firstrole.pioneersdma.in` through the existing VPS proxy. It does not yet provide individual student accounts; student preferences are shared in this preview.

A browser-free runner uses the shared database and checkpoints every four hours in India time. The Codex app has an active local automation named **FirstRole daily job checks**, scheduled at **00:00, 04:00, 08:00, 12:00, 16:00 and 20:00 Asia/Kolkata**. Local execution requires this computer and Codex's local execution environment to be available. Hosted unattended scheduling is pending publication and verification of the staff MCP tool. The hosted updater is implemented at `/mcp` but has not been deployed or exercised through a hosted connection.

Two employer sources are configured in `config/company-sources.json`: Razorpay and Instawork. On 15 November, both official feeds were fetched successfully. Razorpay returned zero relevant leads. Instawork returned one experienced lead, Senior Software Engineer - E3, which was excluded. The verified student feed contains zero openings. LinkedIn/Naukri alert imports, broad automatic employer resolution and Happenstance access are still pending.

## Run locally

For the website and continuous employer worker together, run `npm run local:preview-engine`
and open http://127.0.0.1:8791. Keep that process and computer running. Both
processes use the same `.local/preview.sqlite` database. Ctrl+C stops both;
an unexpected process exit stops the pair instead of leaving a misleading partial service.
Run `npm run build` first if the frontend build is missing or has changed.
This starts direct employer collection. LinkedIn/Naukri mailbox and indexed-web
discovery still require the connected Codex automation; they are not standalone
background integrations in this application. Hosting and an always-on supervisor
are still needed for operation independent of this computer.

Node.js 24 or newer is required (the local database adapter uses built-in `node:sqlite`).

```sh
npm ci
npm run build
npm test
npm run preview
```

Open the Local URL printed by the server, normally http://127.0.0.1:8790. `npm run preview` sets `FIRSTROLE_ALLOW_LOCAL_PREVIEW=1`, which signs you in as local staff without Google. Without that flag, or with `NODE_ENV=production`, there is no keyless identity. Use `npm run local:preview-engine` for the same with the background worker. The generated Worker uses Sites authentication headers and requires signed-in identity for API access.

Run the background worker with `npm run jobs:run`. It resumes an interrupted search, then starts the current four-hour window if it has not run yet. Repeated calls in the same window reuse its result. The local preview and runner use public employer sources from `config/company-sources.json` when COMPANY_SOURCES is absent.

For frontend editing, keep `npm run preview` running on port 8790 and run `npm run dev` in another terminal. Vite proxies `/api` to the preview server. Production and local databases are separate. Local records live in ignored `.local/preview.sqlite`.

To configure local server secrets, create an untracked `.env` from `.env.example`, then start `node --env-file=.env scripts/preview.mjs`. In hosted environments use native server secret settings. Never use `VITE_` variables for credentials.

## Student experience

Students get their own app (`src/student/`): Jobs (search, role chips, city,
remote, freshness and "my role and city" filters, best-match ranking from the
profile), a job panel showing exactly what was checked, a Tracker (Saved →
Applied → Interview → Offer / Not selected, with notes and history, kept after a
job closes), and a Profile (role, city, education, skills, projects, a PDF resume
up to 2 MB stored in the database and downloadable only by its owner, and daily
alerts). Signed-out visitors see the sign-in page with live counts from
`/api/public-stats` (counts only).

`FIRSTROLE_FREE_TRIAL=1` gives every signed-in student full access without a
subscription.

Daily alerts need `RESEND_API_KEY` and `FIRSTROLE_ALERT_FROM` (a verified Resend
sender). After 8:00 India time the worker emails each student who turned alerts on
the new jobs matching their role and city, at most once a day, to their signed-in
Google address only, with a signed one-click unsubscribe link.

Every student sign-in is recorded (Google name and email, first and last visit).
Staff see the list under Students, with a CSV download. With the same Resend
settings the worker emails `FIRSTROLE_ADMIN_EMAILS` (or `FIRSTROLE_STAFF_EMAILS`)
once an hour with the students who joined since the last email.

Students must accept the current Terms of Use and Privacy Policy (and confirm they
are 18 or older) before anything else works; the API answers 428 until they do.
Raising `POLICY_VERSION` in server/legal.mjs asks everyone again. From Profile a
student can download all their data as JSON or delete their account, which removes
every row they own at once and cancels a renewing subscription first. The backup
job deletes pre-deploy database copies after 30 days, so deleted data leaves
backups within the time the Privacy Policy states. Policy pages: /privacy, /terms,
/refunds, /contact; operator details come from the `FIRSTROLE_OPERATOR_*` settings.

Students get notifications for only four things: new matching jobs (one note a
day), a saved job that left the feed, placement-team notices (staff send them
from Students, at most three a day) and payment problems. They show under the
bell in the app and are deleted after 30 days. With `VAPID_*` keys set, a student
can turn on browser notifications per device: Web Push, encrypted end to end,
sent only to known push services, never 21:00–08:00 India time, at most three a
day, carrying a title, one line and an in-app link. Signing out or deleting the
account removes the device.

## Student subscription (Razorpay)

Students need an active ₹99/month subscription to see jobs, saved jobs and company
contacts. Unpaid students see only the subscribe screen. Staff are never charged.

1. In Razorpay (live mode, KYC complete), create a plan under Subscriptions → Plans:
   ₹99, every 1 month. Copy its `plan_…` ID.
2. Create API keys under Account & Settings → API Keys.
3. Add a webhook to `https://firstrole.pioneersdma.in/billing/razorpay-webhook` with a
   strong secret and these events: `subscription.activated`, `subscription.charged`,
   `subscription.pending`, `subscription.halted`, `subscription.cancelled`,
   `subscription.completed`, `subscription.paused`, `subscription.resumed`.
4. Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_PLAN_ID` and
   `RAZORPAY_WEBHOOK_SECRET` in the server `.env`, then restart.

Access is granted only from Razorpay-signed data: the checkout signature for the
first month, then signed `subscription.charged` webhooks for each renewal. Paid time
never shrinks. Cancelling stops future charges and keeps the month already paid.
Refunds are not automated; a refunded student keeps access until their paid date.
Use test-mode keys and a test plan to try the flow before going live.

## Connect discovery

- `BRAVE_SEARCH_API_KEY`: administrator-owned backend credential for indexed discovery across the four tracks. Students never provide or configure this credential. Without it, the collector records web discovery as an unavailable source and marks coverage partial instead of implying an India-wide search ran. Search results are leads, not verified vacancies; this provider does not authenticate to LinkedIn or Naukri and cannot guarantee complete index coverage.
- `COMPANY_SOURCES`: administrator-approved JSON registry, with up to 100 configured sources. Current adapters include Greenhouse, Lever, Workable and employer career pages with structured `JobPosting` data.

```json
[
  {
    "company": "Actual employer name",
    "careerUrl": "https://actual-employer-domain/careers",
    "provider": "greenhouse",
    "board": "actual-board-id"
  }
]
```

Use a real employer-controlled careers URL and its exact linked ATS board. The server rejects sources without the matching link. URLs are restricted to administrator configuration; redirects are not followed. Employers using scripts to generate career links or unsupported ATS systems need a maintained adapter. Lever currently checks the first 100 public postings, so its board coverage is partial.

Each indexed-search request asks for up to 20 results. Portal searches rotate through result pages across four-hour collection windows, while role and region queries rotate to spread coverage. Search indexes are incomplete, and portal pages blocked by their owners remain unavailable; the collector must report those gaps rather than treating a low result count as proof that no jobs exist.

Search-index leads require an approved employer mapping and a subsequent official-board search; the initial release does not automatically resolve every company from a web snippet. Where a result title clearly names an employer and location, those fields are extracted to make review actionable, but they remain unverified labels. Official jobs are deduplicated by provider, board and requisition ID.

## Research agent

Job alerts and search results usually carry only a title, a company and a city.
Every hour the worker researches waiting leads, four at a time. It first reads the
lead's own page, which costs nothing, and searches the web (one Brave query) only
when that page does not settle it. Leads for the same job at the same company
share one search, and leads older than two weeks are skipped. It reads the
structured JobPosting data on the pages it finds; LinkedIn, Naukri and similar
portals are never read.

Paid searches are recorded in `search_log` and capped per India day:
`FIRSTROLE_DISCOVERY_SEARCHES_PER_DAY` (default 80) and
`FIRSTROLE_RESEARCH_SEARCHES_PER_DAY` (default 60). A discovery query already
sent in the last 20 hours is skipped. Leads left over when the research budget
runs out wait for the next day. Today's usage is shown under Connections.

- Any matching description that asks for more than 0–1 years, or a senior title,
  rejects the lead, with the page and sentence kept as evidence.
- A matching posting on the employer's own domain or its own hiring-system
  account (Workday subdomain, Greenhouse/Lever/Ashby/Workable board) becomes an
  official job, read twice, and goes through the normal rules. With
  `FIRSTROLE_AUTO_APPROVE_OFFICIAL=1` it publishes without staff.
- Otherwise the lead stays in Leads to check with whatever the agent found.
  Leads are looked up again after 7 days.

## Only recent openings

The agent collects only openings posted in the last `FIRSTROLE_NEW_JOB_DAYS`
(default 4) days. A job whose employer page gives an older posted date is not
added; a lead from an alert or web search is checked, and listed under "Leads to
check", only while it arrived within that window. Jobs found earlier stay and are
rechecked as before until they close.

## Company finder

Small companies often post fresher jobs only on their own careers page. The worker
keeps a list of companies in the `companies` table, filled from the Google Sheet
contacts and from up to `FIRSTROLE_COMPANY_SEARCHES_PER_DAY` (default 10) web
searches a day for IT companies in Indian cities. Each hour it reads up to
`FIRSTROLE_COMPANIES_PER_RUN` (default 15) careers pages that are due, then waits a
week before reading that company again (a month when it has no careers page or
refuses automated reading).

On each careers page it uses, in order: a linked Greenhouse/Lever/Ashby/Workable/
SmartRecruiters board (its free feed), JobPosting data on the page or the job pages
it links to, and AI reading. Jobs on the employer's own pages go through the same
rules as every other official job; ones asking for experience are blocked.

Large employers listed in `config/sitemap-employers.json` (Citi for now) publish
every vacancy in a public sitemap. For those, the worker reads the sitemap, keeps
job pages whose address names an India city and an IT title that is not senior,
and opens up to `FIRSTROLE_SITEMAP_PAGES_PER_RUN` (default 30) new ones an hour,
remembering which it has read. No paid search is used. Add an employer only after
checking that its robots.txt allows the sitemap and the job pages, and that the
job pages carry JobPosting data.

## How pages are read

- `robots.txt` is honoured for every page and every redirect, under the name
  `FirstRoleBot`, and the bot says who it is. A page that refuses (401/403/429) is
  left alone, never retried in disguise.
- A page that is an empty JavaScript shell is opened in headless Chromium
  (`FIRSTROLE_BROWSER_PATH`, installed in the Docker image), at most two pages at
  once, without images, fonts or media. The container is limited to 1.5 GB.
- AI reading is used only for pages without structured data, up to
  `FIRSTROLE_AI_PAGES_PER_DAY` (default 30). Gemini (`GEMINI_API_KEY`,
  `FIRSTROLE_GEMINI_MODEL`, default `gemini-3.5-flash-lite`) is tried first; when it
  answers that its quota is used up, Claude (`ANTHROPIC_API_KEY`,
  `FIRSTROLE_AI_MODEL`, default `claude-haiku-5-5`) is used until midnight India
  time; when both are out, pages wait for the next day. One key per provider. Page text is passed as data, cut at
  24,000 characters. Claude only copies text: every excerpt and experience quote
  must appear word for word on the page or the job is dropped, and the normal
  fresher rules then decide on that text.

## Backups

The worker writes one checked copy of the database per India day to `backups/`
next to the database file (`/data/backups` in Docker) and keeps
`FIRSTROLE_BACKUP_DAYS` (default 14). Run `npm run db:backup` for an immediate
copy. These copies are on the same server; an off-server copy needs a storage
bucket.

## Review and publication

1. Run a live search. Each source task saves progress and reports success or error.
2. Open Verification review and inspect the complete official requirements.
3. Recheck the official source. The server verifies employer-to-board ownership, fetches the exact requisition twice and hashes its title, description, location, employment and application URL.
4. Confirm staff review and request publication. The source is fetched again. Changed or ambiguous evidence stays in review; approving never overrides the strict rules.
5. Only active, explicitly fresher, full-time roles eligible in India can appear in the live feed. Evidence older than 24 hours is suppressed server-side. Recheck to republish.

Mixed ranges such as 0–1 and 0–2 years, positive experience requirements, unclear geography, unknown full-time status, senior titles and internships do not publish. Regex checks are conservative safeguards and are not a substitute for the required human review. A vacancy can close after verification.

## Happenstance

Set `HAPPENSTANCE_API_KEY` and `HAPPENSTANCE_DAILY_LIMIT` (0 disables paid calls; maximum 20 requests per rolling 24 hours). The limit counts requests, not credits or currency; provider turns have variable cost. Budget slots are reserved atomically before requesting a chat. Uncertain paid calls are not automatically retried. Use a verified job’s Find a referral button, then refresh its research status.

The API uses POST `/v1/chat`, GET `/v1/chat/{chat_id}/turns/{turn_id}` and GET `/v1/chat/{chat_id}/people`. The create response uses `id` for the chat ID. Results are scoped to the requesting workspace identity. Displayed profiles, direct-connection status and possible introduction paths come from provider evidence; no messages or applications are sent. The first result page is shown with a notice if more results exist.

Public recruiting emails are saved only from explicit mailto links on the configured official careers page. The app does not guess addresses or promise email deliverability. Company leads do not imply a current vacancy.

## System design

React/Vite handles the interface. A small Worker API returns stored state without waiting for external discovery. D1 persists runs, leases, checkpoints, jobs, contacts, saved jobs and referral searches. Jobs, saved records and active runs have deterministic or unique database keys. Source calls have bounded timeouts and response sizes; credentialed calls reject redirects. Mutations check identity and same-origin requests. The private Site is the staff access boundary.

A manual search creates a durable run and returns immediately. The browser advances one source task per request. Leases prevent simultaneous execution, and failed sources leave a visible partial result. The daily runner advances tasks without a browser. Local scheduled execution is configured in the Codex app. Hosted MCP execution is prepared but still requires deployment and a connected staff account. Failed sources record partial coverage. Automatic retry/backoff and more ATS adapters remain subsequent work.

Job evidence and contact enrichment are separate: a referral failure never changes job eligibility. No confidence percentages, salaries, qualifications or relationship paths are invented.

## Build and deployment

### Hostinger VPS deployment

The repository includes a Docker Compose deployment for a Hostinger VPS. It binds the service to the VPS loopback interface at port 8790 and stores SQLite data in the persistent `firstrole-data` volume. The existing Caddy proxy serves it over HTTPS. The preview uses a shared identity, not individual student accounts; saved preferences are therefore shared.

On the VPS, from `/opt/firstrole`, start it with:

```sh
docker compose up -d --build
docker compose ps
```

To view it privately from your computer, open an SSH tunnel:

```sh
ssh -L 8790:127.0.0.1:8790 root@YOUR_VPS_IP
```

Then visit `http://127.0.0.1:8790`. Keep the SSH session open while using the preview. `docker compose logs -f firstrole` shows service logs; `docker compose down` stops the service while preserving its named data volume.

`npm run build` emits React assets in `dist/client` and a standalone Worker ESM at `dist/server/index.js`. Assets and locally installed fonts are served by the Worker. `drizzle/` contains generated, schema-only migrations. Generate subsequent migrations with `npm run db:generate`; do not modify applied migrations.

For VPS use, configure `FIRSTROLE_STAFF_IDS` or `FIRSTROLE_STAFF_EMAILS` through the server's private environment file only if staff features are required. Never commit provider keys or server secrets. All other identities receive student access. The current public preview uses one shared identity and shared preferences; do not enter private student information. Add per-student authentication before collecting student profiles or application data.

## Validation and limits

The automated suite covers the strict gate, freshness, account isolation, CSRF checks, idempotent active runs and saves, discovery/recheck/approval, removing a job after source failure, partial coverage, Happenstance contracts/request budgets and every built Worker asset. Provider tests use mocked fixtures; no live paid API calls have been made. Browser interaction and mobile visual QA could not be performed because local browser use is disabled in Work settings.

Before student use, connect actual sources, audit a human-labelled sample spanning all four tracks, verify hosted identity/storage behavior, test the interface in a browser and measure false inclusions. There is no claim of perfect accuracy or all-platform coverage.

Provider documentation: [Brave](https://api-dashboard.search.brave.com/app/documentation/web-search/get-started), [Greenhouse](https://developers.greenhouse.io/job-board.html), [Lever](https://github.com/lever/postings-api), [Happenstance](https://developer.happenstance.ai/openapi.json).

## Latest checks

52 automated tests passed after the local changes, including staff/student authorization, preference isolation, India-day idempotency, leases, changed-source quarantine, source proof, email hints, dates and MCP denial for nonstaff callers. Production build passed. Live data was read back through the local API. Visual/browser QA remains unavailable because local browser use is disabled in Work settings.

## Indexed job leads and official matching

The local daily automation now searches the four roles on publicly indexed LinkedIn/Naukri content and employer pages using its available web-search tool, then submits discovered leads to `npm run jobs:ingest -- .local/discovered-leads.json`. No student provides a key or launches external searches. A discovered lead includes company, title, source URL, location, snippet and an exact officialUrl when found. The importer independently checks approved ATS mappings or employer-owned JobPosting structured data and rechecks the exact source. Unmatched employers, missing official jobs and source failures stay in review. Generic employer sources are approved in config/company-sources.json using provider official-html. Approved employer career indexes with a `postingPath` are also scanned directly for same-origin role links and employer-matched JobPosting data during each scheduled run. Listings removed from the official index fail their recheck. Sources without a configured job path still use indexed discovery and exact-vacancy rechecks. Public recruiting mailto links are saved as company contacts even when no exact job can be verified.

This local automation uses Codex's web-search execution and requires the computer/app and eligible model usage to be available. Standalone hosted broad discovery still requires supported server search or alert access. Naukri direct access was blocked during the latest live test. No completeness claim is made for indexed search coverage.

## Gmail alert intake tested on 15 November

The Gmail connector was confirmed for the intended personal account. Five real alert messages were read and sanitized locally, producing 44 unique links (13 LinkedIn and 31 Naukri). The email importer stored 35 excluded candidates and nine held leads. Zero were verified for student publication. Email query tokens, unsubscribe links and tracking pixels were stripped before the local intake file was written. Raw mailbox content and .local files are excluded from source packages.

`npm run jobs:email-import -- .local/job-alerts.json` parses sanitized `{id,from,subject,text,html}` alert records into `.local/email-leads.json`. `npm run jobs:ingest -- .local/email-leads.json` stores and verifies those leads. The local Codex daily automation now reads the authorized Gmail alert messages and invokes these steps. The application server itself still has no standalone Gmail OAuth polling integration. This currently depends on connected Codex tools and local execution. The latest suite has 60 passing tests. Hosted publication remains pending.

## Blueprint pilot

- Run `npm run jobs:worker` under a process supervisor on an always-on machine for the standalone employer worker. It checks for due work hourly in India time, reuses the persistent four-hour checkpoint, and wakes when a transient source retry becomes due. Set `FIRSTROLE_DB_PATH` to a persistent SQLite volume for that runner. Use the Sites MCP writer for a hosted Sites database instead of pointing a separate SQLite process at it.
- Run `npm run jobs:benchmark` to recheck the live acceptance cases for Java, Python, Data Science and Data Analyst. A failure can mean the employer updated or removed the listing. Review the evidence and update the benchmark only after confirming the new state.
- For LinkedIn and Naukri, use permitted alert intake, partner feeds where available, or licensed index search with a backend credential. No student configuration is required. If `BRAVE_SEARCH_API_KEY` is present, scheduled runs rotate targeted portal and regional queries across all four tracks. Fresh alert intake requires a connected authorized provider. The local JSON importer also accepts authorized exports.
- Agent activity shows counts by track. Every review outcome is tracked in `job_decisions`. Source URLs are associated with their canonical vacancy in `job_sources`. A changed listing needs fresh evidence and approval. Rate limits and transient source failures trigger bounded scheduled retries, while old evidence expires after 24 hours.
- Approved employers can appear in Company contacts even without a verified vacancy. For connected Happenstance deployments, staff can start referral research from the company profile or a verified job. The site does not contact anyone.
