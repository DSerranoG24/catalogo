// Ensayo «API publicada + migración nueva» (S-3; reutilizable en cada fase con migración). Solo local, nunca producción.
//
// Extrae la API de un commit (por ejemplo `main`) a una carpeta temporal con `git archive`, enlaza sus dependencias a las de esta
// carpeta (sin copiar), copia el paquete @prisma/client y genera ALLÍ su cliente de Prisma desde SU schema.prisma, así que el código
// y el cliente son exactamente los publicados. Añade las migraciones de esta rama que ese commit no tiene, compila y ejecuta sus
// suites `test:*-postgres` contra el clúster local: cada suite crea su esquema con todas las migraciones, la nueva incluida.
// Después de generar el cliente, el archivo schema.prisma del commit se sustituye por el de esta rama: solo lo usan las
// comprobaciones de deriva de las suites (`migrate diff`), que así comparan con la base que ya lleva las migraciones nuevas. El
// cliente con el que corre el código sigue siendo el del commit. También se extraen `docs/`, de donde las suites leen sus consultas,
// y `scripts/respaldo/` si el commit lo tiene: varias suites comparan la huella de la copia.
//
// Uso (desde catalog-api, con la URL de la base local de pruebas por la entrada estándar, como las suites):
//   echo "postgresql://inventory_test@127.0.0.1:55439/catalogo_test" | ALLOW_LOCAL_DB_TESTS=1 node scripts/rehearse-previous-api.mjs 5feee74 [carpeta]
// REHEARSE_PARALLEL=5 ejecuta cinco suites a la vez (cada una crea su propio esquema); sin ella, de una en una.
// No lee .env ni toca el cliente de Prisma de esta carpeta. Imprime una línea por suite y un resumen JSON. Para borrar la carpeta del
// ensayo, quita antes los enlaces de su node_modules (`rmdir` de cada uno en Windows): un borrado recursivo no debe seguirlos.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const [sha, given] = process.argv.slice(2);
if (!sha || !/^[0-9a-f]{7,40}$/i.test(sha)) { console.error("Uso: node scripts/rehearse-previous-api.mjs <sha> [carpeta]"); process.exit(2); }
if (process.env.ALLOW_LOCAL_DB_TESTS !== "1") { console.error("Falta ALLOW_LOCAL_DB_TESTS=1"); process.exit(2); }
let url = ""; for await (const chunk of process.stdin) { url += String(chunk); if (url.length > 8192) process.exit(2); }
url = url.trim();
const host = (() => { try { return new URL(url).hostname; } catch { return ""; } })();
if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(host)) { console.error("Solo una base local de pruebas (127.0.0.1, localhost o ::1)."); process.exit(2); }

const here = process.cwd(), repo = path.resolve(here, "..");
const run = (cmd, args, options = {}) => spawnSync(cmd, args, { encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...options });
const root = given ? path.resolve(given) : mkdtempSync(path.join(tmpdir(), "previous-api-"));
const api = path.join(root, "catalog-api");
// Never deletes a previous run: its node_modules holds links to ours, and a recursive delete must not follow them.
if (existsSync(api) || existsSync(path.join(root, "docs"))) { console.error("La carpeta ya tiene un ensayo: elige otra o quita sus enlaces de node_modules con «rmdir» antes de borrarla."); process.exit(2); }
mkdirSync(root, { recursive: true });

// 1. The code of the commit.
const has = folder => run("git", ["-C", repo, "cat-file", "-e", `${sha}:${folder}`]).status === 0;
const archive = run("git", ["-C", repo, "archive", "--format=tar", sha, "catalog-api", "docs", ...["scripts/respaldo"].filter(has)], { encoding: "buffer" });
if (archive.status !== 0) { console.error("git archive falló"); process.exit(1); }
writeFileSync(path.join(root, "api.tar"), archive.stdout);
if (run("tar", ["-xf", "api.tar"], { cwd: root }).status !== 0) { console.error("tar falló"); process.exit(1); }
rmSync(path.join(root, "api.tar"));
// git archive only carries tracked files (no .env); only the examples could be there, and they are not read.

// 2. Dependencies: links to ours, except the generated client and its package (copied, then generated from the commit's schema).
const modules = path.join(here, "node_modules"), target = path.join(api, "node_modules");
mkdirSync(path.join(target, "@prisma"), { recursive: true });
for (const entry of readdirSync(modules, { withFileTypes: true })) {
  if (!entry.isDirectory() || entry.name === ".prisma" || entry.name === "@prisma") continue;
  symlinkSync(path.join(modules, entry.name), path.join(target, entry.name), "junction");
}
for (const entry of readdirSync(path.join(modules, "@prisma"), { withFileTypes: true })) {
  if (entry.name === "client") cpSync(path.join(modules, "@prisma", "client"), path.join(target, "@prisma", "client"), { recursive: true });
  else symlinkSync(path.join(modules, "@prisma", entry.name), path.join(target, "@prisma", entry.name), "junction");
}
const generate = run(process.execPath, [path.join(target, "prisma", "build", "index.js"), "generate"], { cwd: api, env: { ...process.env, DATABASE_URL: "" } });
if (generate.status !== 0) { console.error("prisma generate falló"); process.exit(1); }
cpSync(path.join(here, "prisma", "schema.prisma"), path.join(api, "prisma", "schema.prisma"));

// 3. The migrations of this branch that the commit does not have.
const ours = readdirSync(path.join(here, "prisma", "migrations")), theirs = new Set(readdirSync(path.join(api, "prisma", "migrations")));
const added = ours.filter(name => !theirs.has(name));
for (const name of added) cpSync(path.join(here, "prisma", "migrations", name), path.join(api, "prisma", "migrations", name), { recursive: true });

// 4. Build and run every rehearsal of the commit.
const tsc = run(process.execPath, [path.join(target, "typescript", "bin", "tsc")], { cwd: api });
if (tsc.status !== 0) { console.error("La compilación del commit falló"); process.exit(1); }
const suites = Object.keys(JSON.parse(readFileSync(path.join(api, "package.json"), "utf8")).scripts).filter(name => /^test:.*-postgres$/.test(name));
const results = [];
const runSuite = suite => new Promise(resolve => {
  const [cmd, args] = process.platform === "win32" ? ["cmd.exe", ["/d", "/s", "/c", `npm.cmd run -s ${suite}`]] : ["npm", ["run", "-s", suite]];
  const child = spawn(cmd, args, { cwd: api, env: { ...process.env, ALLOW_LOCAL_DB_TESTS: "1" }, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  let stdout = ""; child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.on("error", () => resolve({ status: 1, stdout })); child.on("close", status => resolve({ status, stdout }));
  child.stdin.on("error", () => {}); child.stdin.end(url);
});
const pending = [...suites], parallel = Math.min(8, Math.max(1, Number(process.env.REHEARSE_PARALLEL) || 1));
await Promise.all(Array.from({ length: parallel }, async () => {
  for (let suite; (suite = pending.shift());) {
    const started = Date.now(), result = await runSuite(suite), ok = result.status === 0;
    const stage = ok ? "" : (result.stdout.match(/"stage":\s*"([A-Z0-9_]+)"/)?.[1] ?? result.stdout.match(/^FAIL [^\n]{0,120}/m)?.[0] ?? "");
    results.push({ suite, ok, seconds: Math.round((Date.now() - started) / 1000), ...(stage ? { stage } : {}) });
    console.log(`${ok ? "PASS" : "FAIL"} ${suite}${stage ? ` (${stage})` : ""}`);
  }
}));
console.log(JSON.stringify({ commit: sha, addedMigrations: added, folder: api, passed: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok) }, null, 2));
if (results.some(r => !r.ok)) process.exitCode = 1;
