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
| Hiring-system readers | Read a company's whole vacancy list as data, with no browser and no AI | `server/hiring-systems.mjs` (Keka), `server/oracle-hcm.mjs` (Oracle Recruiting Cloud: EXL, eClerx), `server/providers.mjs` (Greenhouse, Lever, Ashby, Workable, SmartRecruiters) |
| Page reader | Reads ordinary careers pages; uses the AI reader, within its daily limit, when a page has no structured data. A Zoho Recruit list gives titles but no descriptions, so each vacancy in our tracks is read on its own page (`/jobs/Careers/<id>/<title>`), once | `server/company-finder.mjs` |
| Rules | The fixed rules every job must pass; nothing overrides them | `server/policy.mjs` (`assess`) |
| Research agent | Claude, four runs a day: confirms newly found companies, judges held jobs, works entry-level LinkedIn leads, finds new companies | `agent/`, `server/agent-tools.mjs` |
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

A company that a program found by itself (routes 1, 2 and 5) is read and judged
like any other, but nothing from it is shown until it has been confirmed once as
an employer (see "What keeps the list trustworthy"). A company on the owner's
sheet, one the research agent added, and one that holds its own account on a
hiring system need no confirmation.

## Priority tracks: Data Science and Data Analyst

Fresher jobs in data science and data analytics are the owner's main priority,
so these two tracks come first (`PRIORITY_TRACKS` in `server/policy.mjs`). The
rules a job must pass are the same for every track; the priority decides what
the engine looks at first.

- **Titles are read widely** (`roleFor`): Data Analytics Trainee, Analytics
  Associate, Reporting or Product Analyst, Power BI, Looker and MSBI Developer,
  SQL and Database Developer; Decision Scientist, AI Analyst, Prompt Engineer,
  ETL, Spark, Databricks and Snowflake Developer. A plain "Analyst" or "MIS
  Executive" counts when its page names two data tools (SQL, Excel, Power BI,
  dashboards, reports...).
- **A starter list** of data and analytics employers (`config/data-employers.json`)
  is looked up like alert names: each site is read and must name the company, and
  the company is confirmed once like any other a program found.
- **Their company names are always looked up.** While 150 or more newly found
  companies wait for their first read, names from other tracks are not looked up
  (they would only join the line); names from these two tracks still are.
- **A company seen hiring in these tracks is marked** (`dataEmployer` on the
  company: a data role in a job alert, on its careers page, or the starter list).
  Marked companies are looked up first, read first within each group (known
  employers, then newly found), and listed first for the research agent.
- **The research agent** gets their leads first, including ordinary titles
  ("Data Analyst") at smaller companies, and makes at least half its searches for
  these two tracks.
- **The daily email** has a line for them and warns when none of their jobs is live.
- **Students** see the two tracks first among the role filters.

To change the priority, edit `PRIORITY_TRACKS`, the PRIORITY paragraph and search
ideas in `agent/research-prompt.md`, the starter list, and the order of `TRACKS`
in `src/student/shared.js`.

## One hourly cycle (`scripts/daily-search.mjs --worker`)

1. Read job-alert emails and the sheet.
2. Follow new fresher-blog posts to employers' pages.
3. Look up new company names.
4. Read the companies that are due:
   - on Keka: one request each, up to 400 a cycle. Read again after 6 hours while
     the company has a job freshers can apply to, 12 hours while it lists jobs in
     our tracks, a day otherwise, 3 days once it has stayed empty for a week.
   - ordinary careers pages: up to 60 a cycle, once a day, known employers first.
   - AI page reads are one daily allowance (`FIRSTROLE_AI_PAGES_PER_DAY`, 150).
     A third of it is kept for known employers until the last three hours of the
     India day. Newly found companies use the rest; once it is used, the ones not
     read yet wait in line without being fetched (`queued`) and are read on a
     later day. This allowance sets how fast newly found companies are read.
   - the cycle stops taking new companies after 25 minutes; the rest wait an hour.
5. Remove jobs on job-board pages and hide duplicate jobs.
6. Send alerts, the health email and notifications.
7. Every 4 hours, re-read every live job.

## What keeps the list trustworthy

- **Employer's own page only.** A job is published from the employer's domain or
  its account on a hiring system, never from a job board, blog or staffing firm.
- **Job boards cannot pose as employers.** Four separate checks: a list of known
  sites; a rule on domain names (`freshersvoice`, `jobfound`); a structural check
  (a site whose postings name two or more other organisations); and what the
  site's own pages say (`jobSiteSigns`: it invites employers to post jobs, has a
  directory of companies, has pages of jobs by city or role, or describes itself
  as a job site; any two of these). A site dropped by any check never returns,
  and every job read from it is removed in the same cycle.
- **A new company is confirmed once before anything from it is shown.** The
  checks above cannot catch every job site, so a company found by a program is
  not trusted on the rules alone. Its jobs are read and judged, and held with the
  reason "New company". The research agent gets the company in its brief
  (`companies_to_confirm`), opens the site and answers with `confirm_employer`:
  yes publishes the waiting jobs after a fresh read, no drops the site. A member
  of staff approving one of its jobs in the admin confirms the company too. From
  then on its jobs publish by themselves. The daily email counts the companies
  waiting and warns when one has waited more than 36 hours.
- **The hiring system's own fields decide first.** An experience field of
  `1-3 Years` rejects; `0-4 Years` is held; `0-1`, `0-2` and `0-3` pass (the
  owner widened the limit from 0-2 to 0-3 on 30 Dec 2026, for every track); a posting day
  more than 30 days ago is held.
- **An upper limit with no lower one takes freshers.** "Up to 2 years of
  experience", "less than 1 year of relevant experience" and "fresh graduates ...
  are encouraged to apply" count like 0-2 or 0-1 years; "up to 3 years of experience" counts like 0-3. The word experience must
  follow the limit ("probation of up to 1 year" is not one), and a second clause
  asking for more still holds the job.
- **Thirty days, always.** A vacancy a hiring system dates (Keka, Oracle,
  Greenhouse, Lever, SmartRecruiters) is taken while the employer's posting day
  is inside the 30 days. A job with no posting date is shown for 30 days from
  the day it was first found. That day survives every re-read (`carryOver`). A
  page that gives the age only in words ("Posted 1mo ago") is read as a date
  (`relativePosted`; a month counts as more than 30 days), and such a job also
  counts from the day it was first found, because a page can go on saying
  "2 days ago".
- **One entry per job.** The same vacancy reached by two addresses is shown once.
- **Closed means gone.** A vacancy taken off a Keka list leaves in the next read.
- **Full-time must be said, or judged.** A job that passes everything except that
  its page never says full-time is kept and put to the research agent (or staff),
  who reads it and confirms a regular full-time job. Oracle careers sites rarely
  say full-time, so their jobs take this step.

## What keeps the engine running

- **Honest reading.** Every request honours robots.txt and names the bot. A site
  that answers "slow down" (HTTP 429) is left alone for an hour; the companies on
  it keep their state.
- **No silent failures.** A search service that refuses requests (credit used up,
  key revoked) is recorded once, searching pauses for six hours, leads wait
  untouched, and the health email names the problem.
- **Self-restart.** A cycle that hangs for 100 minutes ends the worker; the engine
  starts it again. The website stays up.
- **One company cannot take the cycle.** A page that lists hundreds of vacancies
  is read twice in a run (the read and its check), not once more for every
  vacancy; vacancies it places in another country are noted and not stored.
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

## Oracle Recruiting Cloud (`server/oracle-hcm.mjs`)

Large employers (EXL, eClerx) run their careers site on Oracle. The page itself
is filled in by JavaScript from a public list, so the list is read directly: one
request per 100 vacancies, newest first, back 30 days. Vacancies in India whose
title could be in our tracks are opened one by one (40 per run; a long list is
finished over the next hours). EXL fills in an "Experience (In Years)" field
(`0-3`, `3-6`, ...), which decides before any text does. A vacancy opened and
found to be outside our tracks or turned down is not opened again for a week.
A company is read this way when its own careers page links to its Oracle site,
or when its careers address is the Oracle site.

Hiring systems checked on 30 Dec 2026 and left alone: Workday answers this bot
with HTTP 429 and Darwinbox sits behind a bot check, so neither is read.

## Adding another hiring system

Add its address pattern to `SYSTEMS` in `server/hiring-systems.mjs`, write a
reader that returns jobs in the same shape as `kekaJob`, and branch to it in
`readCareers`. Check the system's robots.txt first, and that its list is a
public page or public data, not something behind a login.
