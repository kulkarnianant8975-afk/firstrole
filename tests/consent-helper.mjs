import { POLICY_VERSION } from "../server/legal.mjs";

// Students in these tests have already accepted the current Terms and Privacy Policy.
export const ACCEPTED_OWNERS = ["student", "owner", "other", "different-user", "someone-else", "other-student",
  "student-1", "student-id", "staff", "google:101", "google:202", "google:303"];

export function acceptPolicies(sql, owners = ACCEPTED_OWNERS) {
  const insert = sql.prepare(`INSERT OR IGNORE INTO students (owner, email, name, first_seen, last_seen, visits, accepted_version, accepted_at)
    VALUES (?, '', 'Test student', 0, 0, 0, ?, 0)`);
  for (const owner of owners) insert.run(owner, POLICY_VERSION);
}
