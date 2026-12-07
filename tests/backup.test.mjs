import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backupDaily } from "../scripts/backup.mjs";

test("one checked backup per day, keeping the newest copies", async () => {
  const dir = await mkdtemp(join(tmpdir(), "firstrole-backup-"));
  try {
    const dbPath = join(dir, "firstrole.sqlite");
    const live = new DatabaseSync(dbPath);
    live.exec("CREATE TABLE jobs (id TEXT PRIMARY KEY); INSERT INTO jobs VALUES ('a'),('b');");
    live.close();
    const day = 24 * 60 * 60 * 1000;
    const start = Date.parse("2026-12-01T06:00:00Z");
    const first = await backupDaily({ dbPath, keep: 3, now: start });
    assert.equal(first.jobs, 2);
    assert.equal((await backupDaily({ dbPath, keep: 3, now: start + 1000 })).skipped, true);
    for (let i = 1; i < 5; i++) await backupDaily({ dbPath, keep: 3, now: start + i * day });
    const names = (await readdir(join(dir, "backups"))).sort();
    assert.deepEqual(names, ["firstrole-2026-12-03.sqlite", "firstrole-2026-12-04.sqlite", "firstrole-2026-12-05.sqlite"]);
    const copy = new DatabaseSync(join(dir, "backups", names[2]), { readOnly: true });
    assert.equal(copy.prepare("SELECT COUNT(*) AS n FROM jobs").get().n, 2);
    copy.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
