# How 1St-Role finds jobs

1St-Role shows full-time IT jobs in India that freshers can apply to, read from the
employer's own page. This note explains how the engine finds them, why it is built
this way, and what to look at when something goes wrong.

## The idea: watch companies, not job posts

Fresh fresher jobs are rare. A reading of 48 Indian IT companies on Keka
(28 December 2026) found 1,086 open jobs: 177 in our tracks, 21 of those open to
0–2 years, and 3 of those posted in the last 30 days. That is about one fresh
fresher job for every 16 companies.

So the number of live jobs depends on two things: how many companies the engine
watches, and how cheaply it can read each one. Searching the web for single job
posts does not scale: in one month 2,838 paid searches led to one live job.

## The parts

| Part | What it does | Where |
|---|---|---|
| Company list | Every employer 1St-Role knows, with its careers address and when to read it next | `companies` table |
| Hiring-system readers | Read a company's whole vacancy list as data, with no browser and no AI | `server/hiring-systems.mjs` (Keka), `server/providers.mjs` (Greenhouse, Lever, Ashby, Workable, SmartRecruiters) |
| Page reader | Reads ordinary careers pages; uses the AI reader, within its daily limit, when a page has no structured data | `server/company-finder.mjs` |
| Rules | The fixed rules every job must pass; nothing overrides them | `server/policy.mjs` (`assess`) |
| Research agent | Claude, four runs a day: judges held jobs, works entry-level LinkedIn leads, finds new companies | `agent/`, `server/agent-tools.mjs` |
| Health email | One email a day: what ran, what was found, what needs attention | `scripts/health-report.mjs` |

## Where companies come from

1. **Job-alert emails.** Every IT vacancy in India in the alerts teaches a company
   name. Each name is looked up once, free: first as an account on Keka or Zoho
   Recruit (the account must carry the same company name), then by likely website
   addresses. (`findAlertCompanies`)
2. **Fresher blogs.** A blog post gives only the employer's own apply link. That
   page is read and judged like any other job, and the employer joins the list.
   Blogs are never shown and never trusted. Blogs whose robots.txt forbids reading
   are not read. (`server/lead-feeds.mjs`, `config/lead-feeds.json`)
3. **The research agent**, which adds every employer it comes across.
4. **Company websites** that link to their hiring system.
5. **Paid web search**, when it has credit. The engine does not depend on it.

## One hourly cycle (`scripts/daily-search.mjs --worker`)

1. Read job-alert emails and the sheet.
2. Follow new fresher-blog posts to employers' pages.
3. Look up new company names.
4. Read the companies that are due:
   - on Keka: one request each, up to 400 a cycle. Read again after 6 hours while
     the company has a job freshers can apply to, 12 hours while it lists jobs in
     our tracks, a day otherwise, 3 days once it has stayed empty for a week.
   - ordinary careers pages: up to 60 a cycle, once a day.
   - the cycle stops taking new companies after 25 minutes; the rest wait an hour.
5. Remove jobs on job-board pages and hide duplicate jobs.
6. Send alerts, the health email and notifications.
7. Every 4 hours, re-read every live job.

## What keeps the list trustworthy

- **Employer's own page only.** A job is published from the employer's domain or
  its account on a hiring system, never from a job board, blog or staffing firm.
- **Job boards cannot pose as employers.** Three separate checks: a list of known
  sites, a rule on domain names (`freshersvoice`, `jobfound`), and a structural
  check (a site whose postings name two or more other organisations).
- **The hiring system's own fields decide first.** An experience field of
  `1-3 Years` rejects; `0-3 Years` is held; `0-1` and `0-2` pass; a posting day
  more than 30 days ago is held.
- **Thirty days, always.** A job with no posting date is shown for 30 days from
  the day it was first found. That day survives every re-read (`carryOver`).
- **One entry per job.** The same vacancy reached by two addresses is shown once.
- **Closed means gone.** A vacancy taken off a Keka list leaves in the next read.

## What keeps the engine running

- **Honest reading.** Every request honours robots.txt and names the bot. A site
  that answers "slow down" (HTTP 429) is left alone for an hour; the companies on
  it keep their state.
- **No silent failures.** A search service that refuses requests (credit used up,
  key revoked) is recorded once, searching pauses for six hours, leads wait
  untouched, and the health email names the problem.
- **Self-restart.** A cycle that hangs for 100 minutes ends the worker; the engine
  starts it again. The website stays up.
- **Daily numbers.** The health email reports how many of the 24 cycles ran, how
  many companies were read, where new jobs came from, and how many companies are
  waiting for their check.

## Settings (all optional)

| Setting | Default | Meaning |
|---|---|---|
| `FIRSTROLE_SYSTEM_COMPANIES_PER_RUN` | 400 | Companies on a hiring system read per cycle |
| `FIRSTROLE_COMPANIES_PER_RUN` | 60 | Ordinary careers pages read per cycle |
| `FIRSTROLE_COMPANY_NAMES_PER_RUN` | 30 | Company names looked up per cycle |
| `FIRSTROLE_LEAD_FEEDS` | on | `0` turns the fresher-blog feeds off |
| `FIRSTROLE_COMPANY_SEARCHES_PER_DAY` | 40 | Paid searches for new companies |
| `FIRSTROLE_RESEARCH_SEARCHES_PER_DAY` | 30 | Paid searches for single leads |
| `FIRSTROLE_DISCOVERY_SEARCHES_PER_DAY` | 20 | Paid searches for job posts |

## Adding another hiring system

Add its address pattern to `SYSTEMS` in `server/hiring-systems.mjs`, write a
reader that returns jobs in the same shape as `kekaJob`, and branch to it in
`readCareers`. Check the system's robots.txt first, and that its list is a
public page or public data, not something behind a login.
