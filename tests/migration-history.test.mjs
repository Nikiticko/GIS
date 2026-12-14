import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { inspectMigrationHistory, normalizeMigrationTimestamp } from "../server/migration-history.mjs";

const journal = JSON.parse(await readFile(new URL("../server/migrations/meta/_journal.json", import.meta.url), "utf8"));
const policies = JSON.parse(await readFile(new URL("../server/migrations/meta/deploy-policy.json", import.meta.url), "utf8"));
const oldProductionRows = journal.entries.slice(0, -1).map((entry, index) => ({
  hash: `migration-hash-${index}`,
  created_at: String(entry.when),
}));

test("accepts the existing Drizzle bigint history returned by PostgreSQL as strings", () => {
  const result = inspectMigrationHistory({
    journalEntries: journal.entries.map((entry, index) => ({ ...entry, hash: `migration-hash-${index}` })),
    appliedRows: oldProductionRows,
    policies,
    hasMigrationTable: true,
    hasUsersTable: true,
  });

  assert.deepEqual(result.pending, [{ tag: "0014_browser_auth_tokens", rollbackSafe: true }]);
  assert.equal(result.rollbackSafe, true);
  assert.equal(result.dataExists, true);
});

test("normalizes Drizzle millisecond timestamps without parsing bigint strings as dates", () => {
  const when = journal.entries[0].when;
  assert.equal(normalizeMigrationTimestamp(when), when);
  assert.equal(normalizeMigrationTimestamp(String(when)), when);
  assert.equal(normalizeMigrationTimestamp(new Date(when)), when);
});

test("rejects genuinely unknown timestamps and retains migration hash checks", () => {
  const entry = journal.entries[0];
  const journalEntry = [{ ...entry, hash: "expected-hash" }];
  const options = { journalEntries: journalEntry, policies, hasMigrationTable: true, hasUsersTable: true };

  assert.throws(() => inspectMigrationHistory({ ...options, appliedRows: [{ hash: "expected-hash", created_at: String(entry.when + 1) }] }), /unknown migration timestamp/);
  assert.throws(() => inspectMigrationHistory({ ...options, appliedRows: [{ hash: "changed-hash", created_at: String(entry.when) }] }), /Applied migration changed/);
});

test("identifies a missing migration record instead of treating later history as current", () => {
  const entries = journal.entries.slice(0, 3).map((entry, index) => ({ ...entry, hash: `hash-${index}` }));
  const rows = [entries[0], entries[2]].map((entry) => ({ hash: entry.hash, created_at: String(entry.when) }));

  assert.throws(() => inspectMigrationHistory({ journalEntries: entries, appliedRows: rows, policies, hasMigrationTable: true, hasUsersTable: true }), /history has a gap/);
});
