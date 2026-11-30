import { DatabaseSync } from "node:sqlite";
import { readFile, readdir, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
const databasePath = process.env.FIRSTROLE_DB_PATH || ".local/preview.sqlite";
await mkdir(dirname(databasePath), { recursive: true });
const sqlite = new DatabaseSync(databasePath);
sqlite.exec("PRAGMA busy_timeout = 5000");
sqlite.exec("PRAGMA journal_mode = WAL");
sqlite.exec(
  "CREATE TABLE IF NOT EXISTS __preview_migrations (name TEXT PRIMARY KEY)",
);
for (const f of (await readdir("drizzle"))
  .filter((f) => f.endsWith(".sql"))
  .sort()) {
  const migration = await readFile(`drizzle/${f}`, "utf8");
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    if (!sqlite.prepare("SELECT name FROM __preview_migrations WHERE name=?").get(f)) {
      sqlite.exec(migration);
      sqlite.prepare("INSERT INTO __preview_migrations (name) VALUES (?)").run(f);
    }
    sqlite.exec("COMMIT");
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  }
}
const adapter = {
  prepare(sql) {
    let args = [];
    const s = {
      bind(...v) {
        args = v;
        return s;
      },
      async all() {
        return { results: sqlite.prepare(sql).all(...args) };
      },
      async first() {
        return sqlite.prepare(sql).get(...args) || null;
      },
      async run() {
        const r = sqlite.prepare(sql).run(...args);
        return { meta: { changes: r.changes } };
      },
    };
    return s;
  },
};
export { adapter };
