import { prisma, readWithRetry } from "../config/prisma";

/** T-4: what each of the two attempts of /api/health waits for. The second one uses new connections. */
export const HEALTH_DEADLINE_MS = 2000;

export async function checkDatabaseConnection() {
  await readWithRetry("health", () => prisma.$queryRaw`SELECT 1`, HEALTH_DEADLINE_MS);

  return true;
}
