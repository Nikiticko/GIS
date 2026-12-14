import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");

const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
try {
  const journal = JSON.parse(await readFile(new URL("./migrations/meta/_journal.json", import.meta.url), "utf8"));
  const policies = JSON.parse(await readFile(new URL("./migrations/meta/deploy-policy.json", import.meta.url), "utf8"));
  const { rows: [state] } = await pool.query(`
    select to_regclass('drizzle.__drizzle_migrations') as migration_table,
           to_regclass('public.users') as users_table
  `);
  if (state.users_table && !state.migration_table) throw new Error("Existing database has no Drizzle migration history");
  const applied = state.migration_table
    ? (await pool.query('select hash, created_at from "drizzle"."__drizzle_migrations" order by created_at')).rows
    : [];
  const byTime = new Map(applied.map((row) => [new Date(row.created_at).getTime(), row.hash]));
  const lastApplied = applied.reduce((max, row) => Math.max(max, new Date(row.created_at).getTime()), 0);
  const pending = [];

  for (const row of applied) {
    const when = new Date(row.created_at).getTime();
    if (!journal.entries.some((entry) => entry.when === when)) throw new Error("Database contains an unknown migration timestamp");
  }

  for (const entry of journal.entries) {
    const sql = await readFile(new URL(`./migrations/${entry.tag}.sql`, import.meta.url), "utf8");
    const hash = createHash("sha256").update(sql).digest("hex");
    const recordedHash = byTime.get(entry.when);
    if (recordedHash && recordedHash !== hash) throw new Error(`Applied migration changed: ${entry.tag}`);
    if (entry.when <= lastApplied && !recordedHash) throw new Error(`Migration history has a gap before ${entry.tag}`);
    if (entry.when > lastApplied) pending.push({ tag: entry.tag, rollbackSafe: policies[entry.tag] === "additive" });
  }

  if (lastApplied > Math.max(...journal.entries.map((entry) => entry.when))) {
    throw new Error("Database contains migrations absent from this image");
  }

  console.log(`pending_count=${pending.length}`);
  console.log(`pending_tags=${pending.map(({ tag }) => tag).join(",")}`);
  console.log(`rollback_safe=${pending.every(({ rollbackSafe }) => rollbackSafe) || (!state.migration_table && !state.users_table) ? 1 : 0}`);
  console.log(`data_exists=${state.users_table ? 1 : 0}`);
} finally {
  await pool.end();
}
