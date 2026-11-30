// Preload of `npm test` (NODE_OPTIONS --require, set by scripts/test.cjs). Runs in every test process before any test
// file imports Prisma: blocks .env files and aborts unless DATABASE_URL is local (src/testing/local-database-guard.ts).
const { require: requireTs } = require("tsx/cjs/api");

try {
  requireTs("../src/testing/local-database-guard.ts", __filename).installUnitTestGuard();
} catch (error) {
  if (error && error.name === "LocalDatabaseGuardError") {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
