import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { inspectMigrationHistory } from "./migration-history.mjs";

const databaseUrl = process.env.DATABASE_URL;
const checkBundle = process.argv.includes("--check-bundle");
const journal = JSON.parse(await readFile(new URL("./migrations/meta/_journal.json", import.meta.url), "utf8"));
const policies = JSON.parse(await readFile(new URL("./migrations/meta/deploy-policy.json", import.meta.url), "utf8"));
const entries = [];
for (const entry of journal.entries) {
  const sql = await readFile(new URL(`./migrations/${entry.tag}.sql`, import.meta.url), "utf8");
  entries.push({ ...entry, hash: createHash("sha256").update(sql).digest("hex") });
}

if (checkBundle) {
  const result = inspectMigrationHistory({ journalEntries: entries, appliedRows: [], policies, hasMigrationTable: false, hasUsersTable: false });
  console.log(`migration_bundle=ok`);
  console.log(`pending_count=${result.pending.length}`);
  console.log(`pending_tags=${result.pending.map(({ tag }) => tag).join(",")}`);
} else {
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  try {
    const { rows: [state] } = await pool.query(`
      select to_regclass('drizzle.__drizzle_migrations') as migration_table,
             to_regclass('public.users') as users_table
    `);
    const applied = state.migration_table
      ? (await pool.query('select hash, created_at from "drizzle"."__drizzle_migrations" order by created_at')).rows
      : [];
    const result = inspectMigrationHistory({ journalEntries: entries, appliedRows: applied, policies, hasMigrationTable: Boolean(state.migration_table), hasUsersTable: Boolean(state.users_table) });

    console.log(`pending_count=${result.pending.length}`);
    console.log(`pending_tags=${result.pending.map(({ tag }) => tag).join(",")}`);
    console.log(`rollback_safe=${result.rollbackSafe ? 1 : 0}`);
    console.log(`data_exists=${result.dataExists ? 1 : 0}`);
  } finally {
    await pool.end();
  }
}
