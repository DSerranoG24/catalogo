import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Tests never reach a real database (Agents.md: «las pruebas nunca deben usar producción»).
 *
 * - No test process reads a `.env*` file: Prisma Client (when generated next to one) and `dotenv/config` would load it
 *   and its DATABASE_URL. Reads are blocked before anything imports Prisma.
 * - DATABASE_URL must point to localhost, 127.0.0.1 or ::1. Unit tests get UNIT_TEST_DATABASE_URL, which never
 *   connects (port 1). The value is never printed: it may carry credentials.
 * - PostgreSQL rehearsals (`test:*-postgres`) also require ALLOW_LOCAL_DB_TESTS=1.
 */
export const UNIT_TEST_DATABASE_URL = "postgresql://unit-tests@127.0.0.1:1/no_database_for_unit_tests";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

/** API variables a test may not inherit from the shell (or, before this guard, from a .env file). */
export const API_VARIABLES = ["DATABASE_URL", "DIRECT_URL", "SHADOW_DATABASE_URL", "JWT_SECRET", "SUPABASE_URL", "SUPABASE_SECRET_KEY",
  "STORAGE_PROVIDER", "R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_PUBLIC_BUCKET", "R2_PRIVATE_BUCKET", "R2_PUBLIC_BASE_URL", "R2_TEST_ENDPOINT",
  "SERVICE_SECRET_KEYS",
  "PUBLIC_API_URL", "APP_PUBLIC_URL", "CORS_ORIGINS", "MAIL_MODE", "MAIL_FROM", "BREVO_API_KEY", "BREVO_SENDER_NAME",
  "BREVO_SENDER_EMAIL", "GOOGLE_CLIENT_ID", "PORT", "STORE_SOURCE", "DOTENV_CONFIG_PATH"] as const;
/** Harmless values for the variables the API requires at import: a fresh JWT secret and a storage URL where nothing listens. */
export function harmlessTestSecrets() {
  return { JWT_SECRET: randomBytes(48).toString("hex"), SUPABASE_URL: "http://127.0.0.1:9", SUPABASE_SECRET_KEY: "tests-not-a-key" };
}
const UNIT_GUARD = Symbol.for("catalogo.unitTestGuard");

export class LocalDatabaseGuardError extends Error {
  constructor(message: string) { super(`LOCAL_DATABASE_GUARD: ${message}`); this.name = "LocalDatabaseGuardError"; }
}

/** Throws unless the URL is a PostgreSQL URL on a loopback host. Messages never include the URL or its host. */
export function assertLocalDatabaseUrl(value: string | undefined, label = "DATABASE_URL") {
  if (!value) throw new LocalDatabaseGuardError(`${label} no está definida. Las pruebas solo usan una base PostgreSQL local y desechable.`);
  let url: URL;
  try { url = new URL(value); } catch { throw new LocalDatabaseGuardError(`${label} no es una URL válida.`); }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new LocalDatabaseGuardError(`${label} no es una URL de PostgreSQL.`);
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  // libpq and Prisma also accept the host as a query parameter: it would override the visible one.
  if (!LOCAL_HOSTS.has(host) || url.searchParams.has("host") || url.searchParams.has("hostaddr")) {
    throw new LocalDatabaseGuardError(`${label} no apunta a localhost, 127.0.0.1 ni ::1. Las pruebas nunca se conectan a otra base.`);
  }
  return url;
}

const isEnvFile = (target: unknown) => {
  if (typeof target === "number") return false;
  const file = target instanceof URL ? fileURLToPath(target) : Buffer.isBuffer(target) ? target.toString() : typeof target === "string" ? target : "";
  const base = path.basename(file);
  return base === ".env" || base.startsWith(".env.");
};
const blocked = (target: unknown) => Object.assign(new Error(`TEST_ENV_FILE_BLOCKED: las pruebas no leen ${path.basename(String(target))}`), { code: "ENOENT" });

let envFilesBlocked = false;
/** Makes every `.env*` file invisible to this process: exists = false, reads fail with ENOENT. */
export function blockEnvFiles() {
  if (envFilesBlocked) return;
  envFilesBlocked = true;
  const { existsSync, readFileSync, readFile, openSync } = fs;
  const promisesReadFile = fs.promises.readFile;
  fs.existsSync = ((target: fs.PathLike) => isEnvFile(target) ? false : existsSync(target)) as typeof fs.existsSync;
  fs.readFileSync = ((target: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (isEnvFile(target)) throw blocked(target);
    return (readFileSync as (...args: unknown[]) => unknown)(target, ...rest);
  }) as typeof fs.readFileSync;
  fs.openSync = ((target: fs.PathLike, ...rest: unknown[]) => {
    if (isEnvFile(target)) throw blocked(target);
    return (openSync as (...args: unknown[]) => number)(target, ...rest);
  }) as typeof fs.openSync;
  fs.readFile = ((target: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    const callback = rest[rest.length - 1];
    if (isEnvFile(target) && typeof callback === "function") { process.nextTick(callback as (error: Error) => void, blocked(target)); return; }
    return (readFile as (...args: unknown[]) => void)(target, ...rest);
  }) as typeof fs.readFile;
  fs.promises.readFile = ((target: fs.PathLike | fs.promises.FileHandle, ...rest: unknown[]) => {
    if (isEnvFile(target)) return Promise.reject(blocked(target));
    return (promisesReadFile as (...args: unknown[]) => Promise<unknown>)(target, ...rest);
  }) as typeof fs.promises.readFile;
  syncBuiltinESMExports();
}

/** Preload of `npm test` (scripts/test.cjs): no .env, a dummy local DATABASE_URL, abort before any test imports Prisma. */
export function installUnitTestGuard() {
  blockEnvFiles();
  assertLocalDatabaseUrl(process.env.DATABASE_URL);
  (globalThis as Record<symbol, unknown>)[UNIT_GUARD] = true;
}

/**
 * First import of every PostgreSQL rehearsal: requires ALLOW_LOCAL_DB_TESTS=1 (or the unit test preload, which only
 * spawns them to check their input validation), blocks .env and keeps the default client on a local URL until the
 * rehearsal sets its own target, which it validates again.
 */
export function installDatabaseRehearsalGuard() {
  const underUnitTests = (globalThis as Record<symbol, unknown>)[UNIT_GUARD] === true;
  if (!underUnitTests && process.env.ALLOW_LOCAL_DB_TESTS !== "1") {
    throw new LocalDatabaseGuardError("define ALLOW_LOCAL_DB_TESTS=1 para ejecutar un ensayo contra PostgreSQL local (ver docs/testing.md).");
  }
  blockEnvFiles();
  if (process.env.DATABASE_URL === undefined) process.env.DATABASE_URL = UNIT_TEST_DATABASE_URL;
  assertLocalDatabaseUrl(process.env.DATABASE_URL);
  // Never the shell's real secrets: mail, storage and sessions get test values (rehearsals override them as needed).
  for (const name of API_VARIABLES) if (name !== "DATABASE_URL") delete process.env[name];
  Object.assign(process.env, harmlessTestSecrets());
}
