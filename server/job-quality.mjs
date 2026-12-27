// Keeps the students' list clean: one entry for each job. The same vacancy often
// reaches 1St-Role by two addresses (a company's www and non-www site, a list page
// and the job's own page, LinkedIn and the employer's page). The first one found
// stays, with the employer's own page preferred; the others are held as copies and
// come back by themselves if the one shown closes.
import { visible, sameJob, judged, validHTTPS } from "./policy.mjs";
import { notAnEmployerSite, droppedSitePages } from "./company-finder.mjs";

const firstFound = (job) => job.firstFoundAt || job.staffCheckedAt || job.checkedAt || 0;

export async function hideDuplicateJobs(db, now = Date.now()) {
  const rows = (await db.prepare(`SELECT id,status,payload FROM jobs WHERE status='verified'
    OR (status='review' AND json_extract(payload,'$.duplicateOf') IS NOT NULL)`).all()).results;
  const entries = rows.map((row) => ({ row, job: { ...JSON.parse(row.payload), status: row.status } }));
  const write = async (row, job) => (await db.prepare("UPDATE jobs SET status=?,payload=? WHERE id=? AND payload=?")
    .bind(job.status, JSON.stringify(job), row.id, row.payload).run()).meta.changes;
  const shown = [];
  let hidden = 0, restored = 0;
  const live = entries.filter(({ job }) => visible(job, now))
    .sort((a, b) => (b.job.official ? 1 : 0) - (a.job.official ? 1 : 0) || firstFound(a.job) - firstFound(b.job) ||
      String(a.job.id).localeCompare(String(b.job.id)));
  for (const { row, job } of live) {
    const original = shown.find((other) => sameJob(other, job));
    if (!original) {
      shown.push(job);
      continue;
    }
    if (await write(row, judged({ ...job, duplicateOf: original.id }, now))) hidden++;
  }
  // A held copy whose original is no longer shown takes its place.
  for (const { row, job } of entries.filter(({ job }) => job.duplicateOf && !shown.some((other) => other.id === job.duplicateOf))) {
    const { duplicateOf, ...rest } = job;
    const original = shown.find((other) => sameJob(other, rest));
    const next = original ? judged({ ...rest, duplicateOf: original.id }, now) : judged(rest, now);
    if (!(await write(row, next))) continue;
    if (!original && visible(next, now)) {
      shown.push(next);
      restored++;
    }
  }
  return { hidden, restored };
}

// A job whose page is on a job board or blog is not the employer's own posting,
// however it got in. It is taken off the list for good.
export async function dropBoardJobs(db, now = Date.now()) {
  const rows = (await db.prepare(`SELECT id,payload FROM jobs WHERE status IN ('verified','review')
    AND json_extract(payload,'$.official')=1`).all()).results;
  // Also the sites found to be job sites by what their own pages say, by the
  // research agent or by staff: a job board can carry any name.
  const onDroppedSite = await droppedSitePages(db);
  let dropped = 0;
  for (const row of rows) {
    const job = JSON.parse(row.payload);
    if (!validHTTPS(job.officialUrl) || !(notAnEmployerSite(job.officialUrl) || onDroppedSite(job.officialUrl))) continue;
    const next = { ...job, status: "rejected", active: false, checkedAt: now,
      reason: "This page is on a job board or blog, not the employer's own site." };
    delete next.eligibleForApproval;
    const done = await db.prepare("UPDATE jobs SET status='rejected',checked_at=?,payload=? WHERE id=? AND payload=?")
      .bind(now, JSON.stringify(next), row.id, row.payload).run();
    if (done.meta.changes) dropped++;
  }
  return dropped;
}
