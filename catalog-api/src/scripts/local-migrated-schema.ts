import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

// No application module here: config/prisma would open its client before DATABASE_URL points at the new schema.
export async function inventoryTestTarget(value: string) {
  const target = new URL(value.trim());
  const host = target.hostname.replace(/^\[|\]$/g, "");
  assert.ok(["postgres:", "postgresql:"].includes(target.protocol));
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(host));
  assert.equal(target.pathname, "/catalogo_test"); assert.equal(target.hash, "");
  assert.ok([...target.searchParams.keys()].every(key => key === "schema"));
  const addresses = await lookup(host, { all: true });
  assert.ok(addresses.length && addresses.every(value => value.address === "127.0.0.1" || value.address === "::1"));
  return target;
}

/**
 * For rehearsals of the HTTP API that only need the current schema: reads the loopback catalogo_test URL from stdin,
 * creates a schema of its own with every migration and points DATABASE_URL at it. Import the application afterwards.
 * `close` drops exactly that schema.
 */
export async function createMigratedSchema(prefix: string) {
  let input = "";
  for await (const chunk of process.stdin) { input += String(chunk); assert.ok(input.length <= 8192); }
  const target = await inventoryTestTarget(input); input = "";
  const schema = `${prefix}_${randomBytes(16).toString("hex")}`;
  assert.match(schema, /^[a-z_]+_[a-f0-9]{32}$/);
  target.search = ""; target.searchParams.set("schema", schema); target.searchParams.set("connect_timeout", "5");
  process.env.DATABASE_URL = target.toString(); process.env.NODE_ENV = "test";
  const db = new PrismaClient({ datasources: { db: { url: target.toString() } }, log: [] });
  let folder: string | undefined, created = false;
  const close = async () => {
    if (created) await db.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await db.$disconnect();
    if (folder) await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  try {
    const [identity] = await db.$queryRaw<{ database: string; address: string }[]>`SELECT current_database() AS database, host(inet_server_addr()) AS address`;
    assert.ok(identity?.database === "catalogo_test" && ["127.0.0.1", "::1"].includes(identity.address), "LOCAL_DATABASE_IDENTITY");
    await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`); created = true;
    // A folder without prisma.config.ts, so the CLI uses exactly this copy of the migrations.
    folder = await mkdtemp(path.join(tmpdir(), "local-migrated-schema-"));
    await cp("prisma/schema.prisma", path.join(folder, "schema.prisma"));
    await cp("prisma/migrations", path.join(folder, "migrations"), { recursive: true });
    const result = spawnSync(process.execPath, [createRequire(__filename).resolve("prisma/build/index.js"), "migrate", "deploy", "--schema", path.join(folder, "schema.prisma")],
      { cwd: folder, env: process.env, encoding: "utf8", timeout: 300000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    // Prisma's output may carry connection details: only its code is reported.
    assert.equal(result.status, 0, `MIGRATION_DEPLOY_FAILED ${`${result.stdout}${result.stderr}`.match(/\bP\d{4}\b/)?.[0] ?? ""}`);
  } catch (error) { await close().catch(() => undefined); throw error; }
  return { db, close };
}
