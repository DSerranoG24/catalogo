import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { assertLocalDatabaseUrl, UNIT_TEST_DATABASE_URL } from "./local-database-guard";

const root = path.resolve(__dirname, "../..");
const tsxCli = require.resolve("tsx/cli");
// A host that does not exist: the guard must refuse it without ever resolving or connecting.
const REMOTE = "postgresql://CANARY_USER:CANARY_SECRET@db.invented-host.invalid:5432/catalogo";

/** Runs node with a clean environment: no unit preload unless asked, never the caller's DATABASE_URL. */
function run(args: string[], env: Record<string, string | undefined>) {
  const base = { ...process.env };
  for (const name of ["NODE_OPTIONS", "DATABASE_URL", "ALLOW_LOCAL_DB_TESTS"]) delete base[name];
  return spawnSync(process.execPath, ["--require", path.join(root, "scripts/test.cjs"), ...args], {
    cwd: root, env: { ...base, ...env }, encoding: "utf8", timeout: 60000, windowsHide: true,
  });
}

test("only PostgreSQL URLs on localhost, 127.0.0.1 or ::1 pass; messages never echo the URL", () => {
  for (const url of [UNIT_TEST_DATABASE_URL, "postgresql://u:p@localhost:5432/catalogo_test", "postgres://u@[::1]:55498/catalogo_test?schema=x"]) {
    assert.doesNotThrow(() => assertLocalDatabaseUrl(url), url);
  }
  for (const url of [REMOTE, "postgresql://CANARY_SECRET@127.0.0.1/catalogo_test?host=db.invented-host.invalid",
    "postgresql://CANARY_SECRET@127.0.0.1/catalogo_test?hostaddr=10.0.0.1", "mysql://CANARY_SECRET@127.0.0.1/catalogo_test", "CANARY_SECRET", undefined, ""]) {
    assert.throws(() => assertLocalDatabaseUrl(url), (error: Error) => {
      assert.match(error.message, /^LOCAL_DATABASE_GUARD: /);
      assert.doesNotMatch(error.message, /CANARY|invented-host|10\.0\.0\.1|postgres(ql)?:\/\//);
      return true;
    });
  }
});

test("npm test: this process runs with the dummy local URL and cannot see .env files", async () => {
  assert.equal(process.env.DATABASE_URL, UNIT_TEST_DATABASE_URL, "scripts/test.cjs replaces DATABASE_URL");
  const folder = await mkdtemp(path.join(tmpdir(), "env-guard-"));
  try {
    const envFile = path.join(folder, ".env");
    await writeFile(envFile, `DATABASE_URL=${REMOTE}\nCANARY_FROM_ENV_FILE=1\n`);
    assert.equal(fs.existsSync(envFile), false);
    assert.throws(() => fs.readFileSync(envFile, "utf8"), /TEST_ENV_FILE_BLOCKED/);
    await assert.rejects(fs.promises.readFile(envFile, "utf8"), /TEST_ENV_FILE_BLOCKED/);
    // dotenv (used by src/server.ts) loads nothing.
    require("dotenv").config({ path: envFile, quiet: true });
    assert.equal(process.env.CANARY_FROM_ENV_FILE, undefined);
    assert.equal(process.env.DATABASE_URL, UNIT_TEST_DATABASE_URL);
    assert.ok(fs.existsSync(path.join(root, "package.json")), "other files stay visible");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("prisma.config.ts takes DATABASE_URL only from the shell: it loads no file and no .env library", () => {
  const config = fs.readFileSync(path.join(root, "prisma.config.ts"), "utf8");
  assert.deepEqual([...config.matchAll(/(?:from|import|require\()\s*["']([^"']+)["']/g)].map(match => match[1]), ["prisma/config"]);
  assert.doesNotMatch(config, /loadEnvFile|readFile/);
});

test("the unit test preload aborts before Prisma is imported when DATABASE_URL is not local", () => {
  const probe = "require('@prisma/client'); console.log('PRISMA_IMPORTED')";
  const remote = run(["--require", path.join(root, "scripts/unit-test-guard.cjs"), "-e", probe], { DATABASE_URL: REMOTE });
  assert.equal(remote.status, 1);
  assert.match(remote.stderr, /LOCAL_DATABASE_GUARD: DATABASE_URL no apunta a localhost/);
  assert.doesNotMatch(remote.stdout + remote.stderr, /PRISMA_IMPORTED|CANARY|invented-host/);
  const local = run(["--require", path.join(root, "scripts/unit-test-guard.cjs"), "-e", probe], { DATABASE_URL: UNIT_TEST_DATABASE_URL });
  assert.equal(local.status, 0, local.stderr);
  assert.match(local.stdout, /PRISMA_IMPORTED/);
});

test("PostgreSQL rehearsals require ALLOW_LOCAL_DB_TESTS=1 and a local DATABASE_URL", () => {
  const guard = [tsxCli, path.join(root, "src/scripts/local-db-test-guard.ts")];
  const missing = run(guard, {});
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /ALLOW_LOCAL_DB_TESTS=1/);
  const remote = run(guard, { ALLOW_LOCAL_DB_TESTS: "1", DATABASE_URL: REMOTE });
  assert.equal(remote.status, 1);
  assert.match(remote.stderr, /no apunta a localhost/);
  assert.doesNotMatch(remote.stdout + remote.stderr, /CANARY|invented-host/);
  assert.equal(run(guard, { ALLOW_LOCAL_DB_TESTS: "1" }).status, 0, "without DATABASE_URL it falls back to the dummy local one");
  assert.equal(run(guard, { ALLOW_LOCAL_DB_TESTS: "1", DATABASE_URL: "postgresql://u@127.0.0.1:55498/catalogo_test" }).status, 0);
});

test("every PostgreSQL rehearsal imports the guard first", () => {
  const scripts = fs.readdirSync(path.join(root, "src/scripts")).filter(name => /^verify-.*-postgres\.ts$/.test(name));
  assert.ok(scripts.length >= 13);
  for (const name of scripts) {
    const firstImport = fs.readFileSync(path.join(root, "src/scripts", name), "utf8").split(/\r?\n/).find(line => line.startsWith("import "));
    assert.equal(firstImport, 'import "./local-db-test-guard";', name);
  }
});

test("no database double hands a call it does not intercept to the real Prisma client", () => {
  const files = fs.readdirSync(path.join(root, "src"), { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".test.ts"));
  const offenders: string[] = [];
  for (const name of files) {
    const source = fs.readFileSync(path.join(root, "src", name), "utf8");
    if (!source.includes("new Proxy(prisma")) continue;
    if (/Reflect\.(get|apply)\(\s*_?target|_?target\s*\[\s*(key|operation|property)/.test(source)) offenders.push(name);
  }
  assert.deepEqual(offenders, []);
});
