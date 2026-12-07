import { DatabaseSync } from "node:sqlite";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// One copy of the live database per India day, kept next to it in backups/.
// VACUUM INTO gives a consistent copy while the app keeps writing; the copy is
// opened and checked before it replaces anything or old copies are removed.
export async function backupDaily({
  dbPath = process.env.FIRSTROLE_DB_PATH || ".local/preview.sqlite",
  keep = 14,
  now = Date.now(),
} = {}) {
  const dir = join(dirname(dbPath), "backups");
  await mkdir(dir, { recursive: true });
  const day = new Date(now + 330 * 60_000).toISOString().slice(0, 10);
  const file = join(dir, `firstrole-${day}.sqlite`);
  if (await stat(file).then(() => true, () => false)) return { skipped: true, file };
  const partial = file + ".partial";
  await rm(partial, { force: true });
  const source = new DatabaseSync(dbPath);
  try {
    source.exec(`VACUUM INTO '${partial.replace(/'/g, "''")}'`);
  } finally {
    source.close();
  }
  const copy = new DatabaseSync(partial, { readOnly: true });
  let jobs;
  try {
    const check = Object.values(copy.prepare("PRAGMA integrity_check").get())[0];
    if (check !== "ok") throw new Error("The backup failed its integrity check: " + check);
    jobs = copy.prepare("SELECT COUNT(*) AS n FROM jobs").get().n;
  } finally {
    copy.close();
  }
  await rename(partial, file);
  const old = (await readdir(dir))
    .filter((name) => /^firstrole-\d{4}-\d{2}-\d{2}\.sqlite$/.test(name))
    .sort()
    .slice(0, -keep);
  for (const name of old) await rm(join(dir, name));
  return { file, jobs, removed: old.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(JSON.stringify(await backupDaily()));
