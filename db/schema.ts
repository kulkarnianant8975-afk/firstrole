import { sql } from "drizzle-orm";
import {
  sqliteTable,
  text,
  integer,
  index,
  uniqueIndex,
  blob,
} from "drizzle-orm/sqlite-core";
export const runs = sqliteTable(
  "runs",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    status: text("status").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    leaseUntil: integer("lease_until").notNull().default(0),
    step: integer("step").notNull().default(0),
    payload: text("payload").notNull(),
  },
  (table) => [
    uniqueIndex("one_active_run_per_owner")
      .on(table.owner)
      .where(sql`${table.status} = 'running'`),
    index("runs_owner_created").on(table.owner, table.createdAt),
  ],
);
export const jobs = sqliteTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    status: text("status").notNull(),
    checkedAt: integer("checked_at").notNull(),
    payload: text("payload").notNull(),
  },
  (table) => [index("jobs_status_checked").on(table.status, table.checkedAt)],
);
export const jobSources = sqliteTable("job_sources", {
  id: text("id").primaryKey(),
  jobId: text("job_id").notNull(),
  sourceUrl: text("source_url").notNull(),
  sourceKind: text("source_kind").notNull(),
  firstSeenAt: integer("first_seen_at").notNull(),
  lastSeenAt: integer("last_seen_at").notNull(),
}, (table) => [index("job_sources_job").on(table.jobId)]);
export const jobDecisions = sqliteTable("job_decisions", {
  id: integer("id").primaryKey(),
  jobId: text("job_id").notNull(),
  status: text("status").notNull(),
  evidenceHash: text("evidence_hash"),
  reason: text("reason"),
  reviewer: text("reviewer"),
  checkedAt: integer("checked_at").notNull(),
}, (table) => [index("job_decisions_job_checked").on(table.jobId, table.checkedAt)]);
export const saved = sqliteTable(
  "saved",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    jobId: text("job_id").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("saved_owner").on(table.owner)],
);
export const referrals = sqliteTable("referrals", {
  id: text("id").primaryKey(),
  owner: text("owner").notNull(),
  createdAt: integer("created_at").notNull(),
  payload: text("payload").notNull(),
});
export const contacts = sqliteTable("contacts", {
  id: text("id").primaryKey(),
  payload: text("payload").notNull(),
});
export const preferences = sqliteTable("preferences", {
  owner: text("owner").primaryKey(),
  payload: text("payload").notNull(),
  updatedAt: integer("updated_at").notNull(),
});
export const subscriptions = sqliteTable(
  "subscriptions",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    status: text("status").notNull(),
    paidUntil: integer("paid_until").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    payload: text("payload").notNull(),
  },
  (table) => [index("subscriptions_owner").on(table.owner, table.paidUntil)],
);
export const searchLog = sqliteTable(
  "search_log",
  {
    id: integer("id").primaryKey(),
    queryKey: text("query_key").notNull(),
    kind: text("kind").notNull(),
    query: text("query").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("search_log_kind_created").on(table.kind, table.createdAt),
    index("search_log_query_created").on(table.queryKey, table.createdAt),
  ],
);
export const companies = sqliteTable(
  "companies",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    website: text("website").notNull(),
    careersUrl: text("careers_url"),
    source: text("source").notNull(),
    status: text("status").notNull(),
    checkedAt: integer("checked_at").notNull().default(0),
    nextCheckAt: integer("next_check_at").notNull().default(0),
    payload: text("payload").notNull(),
  },
  (table) => [index("companies_next_check").on(table.nextCheckAt)],
);
export const applications = sqliteTable(
  "applications",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    jobId: text("job_id").notNull(),
    stage: text("stage").notNull(),
    updatedAt: integer("updated_at").notNull(),
    payload: text("payload").notNull(),
  },
  (table) => [index("applications_owner").on(table.owner, table.updatedAt)],
);
export const resumes = sqliteTable("resumes", {
  owner: text("owner").primaryKey(),
  fileName: text("file_name").notNull(),
  size: integer("size").notNull(),
  uploadedAt: integer("uploaded_at").notNull(),
  data: blob("data").notNull(),
});
export const students = sqliteTable(
  "students",
  {
    owner: text("owner").primaryKey(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    firstSeen: integer("first_seen").notNull(),
    lastSeen: integer("last_seen").notNull(),
    visits: integer("visits").notNull().default(1),
    notifiedAt: integer("notified_at"),
    acceptedVersion: text("accepted_version"),
    acceptedAt: integer("accepted_at"),
    notify: text("notify"),
  },
  (table) => [index("students_first_seen").on(table.firstSeen)],
);
export const notifications = sqliteTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    link: text("link"),
    createdAt: integer("created_at").notNull(),
    readAt: integer("read_at"),
    pushedAt: integer("pushed_at"),
  },
  (table) => [
    index("notifications_owner_created").on(table.owner, table.createdAt),
    index("notifications_unpushed").on(table.pushedAt, table.createdAt),
  ],
);
export const pushSubscriptions = sqliteTable(
  "push_subscriptions",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: integer("created_at").notNull(),
    lastSentAt: integer("last_sent_at"),
  },
  (table) => [index("push_subscriptions_owner").on(table.owner)],
);
export const notices = sqliteTable("notices", {
  id: text("id").primaryKey(),
  createdAt: integer("created_at").notNull(),
  author: text("author").notNull(),
  track: text("track"),
  title: text("title").notNull(),
  body: text("body").notNull(),
  link: text("link"),
  recipients: integer("recipients").notNull(),
});
// One row per step of each worker cycle (email intake, research, careers pages…),
// so staff can see what the agent did without reading server logs.
export const agentLog = sqliteTable(
  "agent_log",
  {
    id: integer("id").primaryKey(),
    createdAt: integer("created_at").notNull(),
    // Start time of the hourly cycle this step belongs to.
    cycle: integer("cycle").notNull(),
    step: text("step").notNull(),
    payload: text("payload").notNull(),
  },
  (table) => [index("agent_log_created").on(table.createdAt)],
);
// Company names seen in job alerts. The agent looks for each one's own website
// once (free, by trying likely addresses) and adds the ones it finds to
// `companies`, whose careers pages it then reads every day.
export const companyNames = sqliteTable(
  "company_names",
  {
    key: text("key").primaryKey(),
    name: text("name").notNull(),
    firstSeenAt: integer("first_seen_at").notNull(),
    lastSeenAt: integer("last_seen_at").notNull(),
    // new | found | not-found
    status: text("status").notNull(),
    website: text("website"),
    triedAt: integer("tried_at").notNull().default(0),
  },
  (table) => [index("company_names_status").on(table.status, table.lastSeenAt)],
);
// Posts on fresher-job blogs that 1St-Role has already looked at. A blog post is
// never shown: it only gives the employer's own apply page, which is then read and
// judged like any other job.
export const feedPosts = sqliteTable(
  "feed_posts",
  {
    url: text("url").primaryKey(),
    feed: text("feed").notNull(),
    seenAt: integer("seen_at").notNull(),
    // What came of it: no-link | blocked | not-a-job | held | published | company-added | error
    result: text("result").notNull(),
  },
  (table) => [index("feed_posts_feed_seen").on(table.feed, table.seenAt)],
);
