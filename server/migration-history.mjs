export function normalizeMigrationTimestamp(value) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === "string") {
    if (/^\d+$/.test(value)) {
      const numeric = Number(value);
      if (Number.isSafeInteger(numeric) && numeric > 0) return numeric;
    } else if (/^\d{4}-\d{2}-\d{2}T/.test(value)) {
      const parsed = Date.parse(value);
      if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
    }
  }
  if (value instanceof Date) {
    const parsed = value.getTime();
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  throw new Error(`Invalid migration timestamp value: ${String(value)}`);
}

export function inspectMigrationHistory({ journalEntries, appliedRows, policies, hasMigrationTable, hasUsersTable }) {
  if (hasUsersTable && !hasMigrationTable) throw new Error("Existing database has no Drizzle migration history");

  const journalByTime = new Map();
  for (const entry of journalEntries) {
    const when = normalizeMigrationTimestamp(entry.when);
    if (journalByTime.has(when)) throw new Error(`Duplicate migration timestamp in journal: ${when}`);
    journalByTime.set(when, entry);
  }

  const appliedByTime = new Map();
  for (const row of appliedRows) {
    const when = normalizeMigrationTimestamp(row.created_at);
    const entry = journalByTime.get(when);
    if (!entry) throw new Error(`Database contains an unknown migration timestamp: ${when}`);
    if (appliedByTime.has(when)) throw new Error(`Duplicate migration timestamp in database: ${when}`);
    appliedByTime.set(when, row.hash);
  }

  const lastApplied = appliedByTime.size ? Math.max(...appliedByTime.keys()) : 0;
  const pending = [];
  for (const [when, entry] of journalByTime) {
    const recordedHash = appliedByTime.get(when);
    if (recordedHash && recordedHash !== entry.hash) throw new Error(`Applied migration changed: ${entry.tag}`);
    if (when <= lastApplied && !recordedHash) throw new Error(`Migration history has a gap before ${entry.tag}`);
    if (when > lastApplied) pending.push({ tag: entry.tag, rollbackSafe: policies[entry.tag] === "additive" });
  }

  if (lastApplied > Math.max(...journalByTime.keys())) throw new Error("Database contains migrations absent from this image");
  return {
    pending,
    rollbackSafe: pending.every(({ rollbackSafe }) => rollbackSafe) || (!hasMigrationTable && !hasUsersTable),
    dataExists: hasUsersTable,
  };
}
