// Preload of verify-no-env-file.mjs (docs/testing.md, «Aislamiento»). The process ends with code 97 the moment anything looks for a .env file of
// catalog-api: Prisma Client does it by itself when it loads. It ends before the file is opened, so its content is never read. With
// ENV_TRAP_LOAD_ONLY=1 it also ends, with code 0, when the script finishes loading and starts another program or a server.
/* eslint-disable @typescript-eslint/no-require-imports -- a preload of node --require is CommonJS */
const fs = require("node:fs"), path = require("node:path"), childProcess = require("node:child_process"), net = require("node:net"), { fileURLToPath } = require("node:url"), { syncBuiltinESMExports } = require("node:module");
const apiRoot = path.resolve(__dirname, "../../catalog-api").toLowerCase();
const check = target => {
  if (typeof target === "number" || target === undefined || target === null) return;
  let file; try { file = target instanceof URL ? fileURLToPath(target) : String(target); } catch { return; }
  const base = path.basename(file);
  if ((base === ".env" || base.startsWith(".env.")) && path.dirname(path.resolve(file)).toLowerCase() === apiRoot) { fs.writeSync(2, `ENV_FILE_TRAP: ${base} de catalog-api\n`); process.exit(97); }
};
const watch = (owner, name) => { const original = owner[name]; owner[name] = function (target, ...rest) { check(target); return original.call(this, target, ...rest); }; };
for (const name of ["existsSync", "readFileSync", "openSync", "statSync", "accessSync", "readFile", "open", "createReadStream"]) watch(fs, name);
for (const name of ["readFile", "open", "access", "stat"]) watch(fs.promises, name);
if (process.env.ENV_TRAP_LOAD_ONLY === "1") {
  const loaded = () => process.exit(0);
  for (const name of ["spawn", "spawnSync", "fork", "exec", "execFile", "execSync", "execFileSync"]) childProcess[name] = loaded;
  net.Server.prototype.listen = loaded;
}
syncBuiltinESMExports();
