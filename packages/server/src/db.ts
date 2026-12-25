import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** The only DB surface the app uses. */
export interface Db {
  all<T>(sql: string, ...params: unknown[]): Promise<T[]>;
  first<T>(sql: string, ...params: unknown[]): Promise<T | null>;
  run(sql: string, ...params: unknown[]): Promise<{ id: number; changes: number }>;
}

/** node:sqlite only accepts null/number/string/blob — normalise JS values once, here. */
const bind = (params: unknown[]) =>
  params.map((v) => (typeof v === "boolean" ? +v : v === undefined ? null : v)) as never[];

/** Opens the database and applies each pending migration file exactly once. */
export function sqlite(path: string, migrationsDir: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000");
  db.exec("CREATE TABLE IF NOT EXISTS _migrations (file TEXT PRIMARY KEY)");

  const applied = new Set(
    (db.prepare("SELECT file FROM _migrations").all() as { file: string }[]).map((r) => r.file),
  );
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql"));
  for (const file of files.sort()) {
    if (applied.has(file)) continue;
    // One transaction per file: a migration that dies halfway leaves nothing behind,
    // so the next start retries it instead of tripping over its first half.
    db.exec("BEGIN");
    try {
      db.exec(readFileSync(join(migrationsDir, file), "utf8"));
      db.prepare("INSERT INTO _migrations (file) VALUES (?)").run(file);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  return {
    all: async <T>(sql: string, ...p: unknown[]) => db.prepare(sql).all(...bind(p)) as T[],
    first: async <T>(sql: string, ...p: unknown[]) =>
      (db.prepare(sql).get(...bind(p)) as T) ?? null,
    run: async (sql: string, ...p: unknown[]) => {
      const r = db.prepare(sql).run(...bind(p));
      return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
    },
  };
}
