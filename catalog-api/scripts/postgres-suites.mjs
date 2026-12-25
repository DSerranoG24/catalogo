// Todas las suites `test:*-postgres`, varias a la vez, contra una base LOCAL de pruebas (T-3). Cada suite crea su propio esquema o base.
//
// Uso (desde catalog-api, después de `npm run build`, con la URL por la entrada estándar, como cada suite):
//   echo "postgresql://inventory_test@127.0.0.1:55439/catalogo_test" | ALLOW_LOCAL_DB_TESTS=1 npm run test:postgres [suite…]
// SUITES_PARALLEL=6 suites a la vez (por defecto 4, máximo 8). Con nombres («sales», «test:sales-postgres»), solo esas.
// Imprime una línea por suite y un resumen JSON; la salida de cada una queda en una carpeta temporal, para no perder un fallo al repetirla.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Miden un tiempo con un tope que depende del equipo (y la importación, el tope de 30 s de su transacción): van solas, al final. */
export const MEASURED = ["test:inventory-import-postgres", "test:simple-compatibilities-postgres", "test:platform-metrics-postgres"];

export const suitesOf = folder => Object.keys(JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8")).scripts).filter(name => /^test:.+-postgres$/.test(name));

/** La URL que llega por la entrada estándar, solo si es de esta máquina. */
export async function localUrl() {
  if (process.env.ALLOW_LOCAL_DB_TESTS !== "1") { console.error("Falta ALLOW_LOCAL_DB_TESTS=1"); process.exit(2); }
  let url = ""; for await (const chunk of process.stdin) { url += String(chunk); if (url.length > 8192) process.exit(2); }
  url = url.trim();
  const host = (() => { try { return new URL(url).hostname; } catch { return ""; } })();
  if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(host)) { console.error("Solo una base local de pruebas (127.0.0.1, localhost o ::1)."); process.exit(2); }
  return url;
}

export async function runSuites(folder, suites, url, parallel) {
  const logs = mkdtempSync(path.join(tmpdir(), "suites-postgres-")), results = [];
  // Each suite migrates its own schema: the lock of Prisma is of the whole database, and with several at once it gives up (P1002). An API of before
  // T-3 does not turn it off by itself.
  const one = async suite => {
    const started = Date.now(), { status, stdout, stderr } = await new Promise(resolve => {
      const [cmd, args] = process.platform === "win32" ? ["cmd.exe", ["/d", "/s", "/c", `npm.cmd run -s ${suite}`]] : ["npm", ["run", "-s", suite]];
      const child = spawn(cmd, args, { cwd: folder, env: { ...process.env, ALLOW_LOCAL_DB_TESTS: "1", PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK: "1" }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      let stdout = "", stderr = ""; child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; }); child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
      child.on("error", () => resolve({ status: 1, stdout, stderr })); child.on("close", status => resolve({ status, stdout, stderr }));
      child.stdin.on("error", () => {}); child.stdin.end(url);
    });
    const ok = status === 0, text = `${stdout}\n${stderr}`;
    writeFileSync(path.join(logs, `${suite.replace(/^test:|-postgres$/g, "")}.log`), text.replace(/postgres(?:ql)?:\/\/\S+/g, "[url]"));
    const stage = ok ? "" : (text.match(/"(?:stage|failedStage)":\s*"([A-Z0-9_]+)"/)?.[1] ?? text.match(/^FAIL [^\n]{0,120}/m)?.[0] ?? "");
    results.push({ suite, ok, seconds: Math.round((Date.now() - started) / 1000), ...(stage ? { stage } : {}) });
    console.log(`${ok ? "PASS" : "FAIL"} ${suite}${stage ? ` (${stage})` : ""}`);
  };
  const together = suites.filter(suite => !MEASURED.includes(suite));
  await Promise.all(Array.from({ length: Math.min(8, Math.max(1, parallel)) }, async () => { for (let suite; (suite = together.shift());) await one(suite); }));
  for (const suite of suites.filter(suite => MEASURED.includes(suite))) await one(suite);
  return { logs, results };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = await localUrl(), all = suitesOf(process.cwd()), asked = process.argv.slice(2).map(name => name.startsWith("test:") ? name : `test:${name}-postgres`);
  const unknown = asked.filter(name => !all.includes(name)); if (unknown.length) { console.error(`No existe: ${unknown.join(", ")}`); process.exit(2); }
  const { logs, results } = await runSuites(process.cwd(), asked.length ? asked : all, url, Number(process.env.SUITES_PARALLEL) || 4);
  console.log(JSON.stringify({ passed: results.filter(row => row.ok).length, failed: results.filter(row => !row.ok), slowest: [...results].sort((a, b) => b.seconds - a.seconds).slice(0, 5), logs }, null, 2));
  if (results.some(row => !row.ok)) process.exitCode = 1;
}
