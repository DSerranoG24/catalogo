// First import of every `test:*-postgres` rehearsal: aborts unless ALLOW_LOCAL_DB_TESTS=1 and DATABASE_URL (when set)
// is local, and blocks .env files before anything imports Prisma (src/testing/local-database-guard.ts).
import { installDatabaseRehearsalGuard, LocalDatabaseGuardError } from "../testing/local-database-guard";

try {
  installDatabaseRehearsalGuard();
  // T-3: `migrate deploy` waits up to 10 s for a lock of the whole database, and fails (P1002) with many suites at once. Each one migrates its
  // own schema, so they do not need it. Only here: production keeps the lock.
  process.env.PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK = "1";
} catch (error) {
  if (!(error instanceof LocalDatabaseGuardError)) throw error;
  console.error(error.message);
  process.exit(1);
}
