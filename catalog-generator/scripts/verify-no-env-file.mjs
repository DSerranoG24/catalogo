import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { apiProcessArgs } from "./api-process.mjs";

// No suite of the panel loads a .env file of catalog-api (docs/testing.md, «Aislamiento»). Each script of package.json that names catalog-api, itself or
// through what it imports, is loaded with env-file-trap.cjs: whatever it does before starting a program must not look for that file. Then the API as the
// browser suites start it. The file is never opened. The suites of the API itself: src/testing/local-database-guard.test.ts.
const scripts = path.dirname(fileURLToPath(import.meta.url)), root = path.dirname(scripts), apiRoot = path.resolve(root, "../catalog-api"), trap = path.join(scripts, "env-file-trap.cjs");
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !["NODE_OPTIONS", "ALLOW_LOCAL_DB_TESTS", "DATABASE_URL"].includes(key)));
const run = (args, env, { until, seconds = 60 } = {}) => new Promise(resolve => {
  const child = spawn(process.execPath, ["--require", trap, ...args], { cwd: root, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }); let output = "";
  const timer = setTimeout(() => { output += "\nTIMEOUT"; child.kill(); }, seconds * 1000);
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk; if (until && output.includes(until)) child.kill(); });
  child.on("close", status => { clearTimeout(timer); resolve({ status, output }); });
});

const probe = await run(["-e", `require("node:fs").existsSync(${JSON.stringify(path.join(apiRoot, ".env"))})`], clean);
assert.equal(probe.status, 97, "the trap sees the file being looked for");
assert.equal((await run(["-e", `require("node:fs").existsSync(${JSON.stringify(path.join(apiRoot, "package.json"))})`], clean)).status, 0, "and nothing else");

const importsOf = file => [...readFileSync(file, "utf8").matchAll(/(?:from|import|import\(|require\()\s*["'](\.[^"']+)["']/g)].map(match => path.resolve(path.dirname(file), match[1])).filter(name => path.dirname(name) === scripts && existsSync(name));
const reachesApi = (file, seen = new Set()) => { if (seen.has(file)) return false; seen.add(file); return /catalog-api/.test(readFileSync(file, "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "")) || importsOf(file).some(name => reachesApi(name, seen)); };
const commands = Object.entries(JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).scripts).filter(([name]) => name.startsWith("test")).map(([, command]) => command).join(" && ");
const suites = [...new Set([...commands.matchAll(/node scripts\/([\w-]+\.mjs)/g)].map(match => match[1]))].filter(name => name !== path.basename(fileURLToPath(import.meta.url)) && reachesApi(path.join(scripts, name)));
assert.ok(suites.length >= 10 && suites.includes("verify-entry-cost-browser.mjs") && suites.includes("verify-inventory-e2e.mjs"), `the suites that use the API: ${suites}`);
const offenders = [], queue = [...suites];
await Promise.all(Array.from({ length: 6 }, async () => {
  for (let name = queue.shift(); name; name = queue.shift()) {
    const { status, output } = await run([path.join(scripts, name)], { ...clean, ENV_TRAP_LOAD_ONLY: "1" });
    if (status === 97) offenders.push(`${name}: ${output.match(/ENV_FILE_TRAP.*/)?.[0]}`);
    else assert.ok(status === 0 || /ALLOW_LOCAL_DB_TESTS/.test(output), `${name} did not load: ${output.slice(-600)}`);
  }
}));
assert.deepEqual(offenders, [], "these suites load a .env file of catalog-api: load the modules of the API after installDatabaseRehearsalGuard()");

for (const name of readdirSync(scripts).filter(name => name.endsWith(".mjs") && !["api-process.mjs", "verify-no-env-file.mjs"].includes(name))) assert.ok(!/dist\/(app|server)\.js/.test(readFileSync(path.join(scripts, name), "utf8")), `${name}: start the API with apiProcessArgs()`);
if (existsSync(path.join(apiRoot, "dist/app.js"))) {
  const env = { ...Object.fromEntries(["PATH", "SystemRoot", "TEMP", "TMP"].filter(key => process.env[key]).map(key => [key, process.env[key]])), NODE_ENV: "development", DATABASE_URL: "postgresql://unit-tests@127.0.0.1:1/no_database_for_unit_tests",
    JWT_SECRET: randomBytes(48).toString("hex"), MAIL_MODE: "log", APP_PUBLIC_URL: "http://localhost:3000", CORS_ORIGINS: "http://localhost:3000", SUPABASE_URL: "http://127.0.0.1:9", SUPABASE_SECRET_KEY: "tests-not-a-key" };
  const { status, output } = await run(apiProcessArgs(apiRoot, 0), env, { until: "API_READY" });
  assert.ok(status !== 97 && output.includes("API_READY"), `the API of the browser suites: ${output.slice(-600)}`);
  console.log(`PASS no suite of the panel looks for a .env file of catalog-api (${suites.length} suites, and the API they start)`);
} else console.log(`PASS no suite of the panel looks for a .env file of catalog-api (${suites.length} suites; the API is not compiled: its process was not checked)`);
