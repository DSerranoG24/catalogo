// First import of every `test:*-postgres` rehearsal: aborts unless ALLOW_LOCAL_DB_TESTS=1 and DATABASE_URL (when set)
// is local, and blocks .env files before anything imports Prisma (src/testing/local-database-guard.ts).
import { installDatabaseRehearsalGuard, LocalDatabaseGuardError } from "../testing/local-database-guard";

try {
  installDatabaseRehearsalGuard();
} catch (error) {
  if (!(error instanceof LocalDatabaseGuardError)) throw error;
  console.error(error.message);
  process.exit(1);
}
