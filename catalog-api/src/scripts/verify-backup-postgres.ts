import "./local-db-test-guard";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { inventoryTestTarget } from "./local-migrated-schema";

/**
 * B-1: the backup scripts (scripts/respaldo, docs/respaldo.md) as the owner runs them, on throwaway databases of the local PostgreSQL. One of
 * them plays production (every migration, in `public`, with data of every module). Never production.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-backup-postgres.js
 */
const checks: string[] = [], observations: Record<string, unknown> = {};
const scripts = path.resolve("../scripts/respaldo"), id = randomBytes(6).toString("hex");
const names = { production: `respaldo_prod_${id}`, restored: `vitrinaya_restauracion_${id}`, emergency: `respaldo_nueva_${id}` };
let stage = "INPUT";

async function main() {
  let input = ""; for await (const chunk of process.stdin) { input += String(chunk); assert.ok(input.length <= 8192); }
  const target = await inventoryTestTarget(input); target.search = "";
  const urlOf = (database: string) => { const url = new URL(target); url.pathname = `/${database}`; return url.toString(); };
  const admin = new PrismaClient({ datasources: { db: { url: target.toString() } }, log: [] });
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "vitrinaya-respaldo-")), copies = path.join(folder, "copias"), config = path.join(folder, "respaldo.json");
  let db: PrismaClient | undefined;
  try {
    stage = "PRODUCTION_DOUBLE";
    for (const name of [names.production, names.emergency]) await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER builtin BUILTIN_LOCALE 'C.UTF-8' LOCALE 'C'`);
    process.env.DATABASE_URL = urlOf(names.production); process.env.NODE_ENV = "test";
    fs.cpSync("prisma/schema.prisma", path.join(folder, "schema.prisma")); fs.cpSync("prisma/migrations", path.join(folder, "migrations"), { recursive: true });
    const deploy = spawnSync(process.execPath, [createRequire(__filename).resolve("prisma/build/index.js"), "migrate", "deploy", "--schema", path.join(folder, "schema.prisma")], { cwd: folder, env: process.env, encoding: "utf8", timeout: 300000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    assert.equal(deploy.status, 0, `MIGRATION_DEPLOY_FAILED ${`${deploy.stdout}${deploy.stderr}`.match(/\bP\d{4}\b/)?.[0] ?? ""}`);
    db = new PrismaClient({ datasources: { db: { url: urlOf(names.production) } }, log: [] });
    // Import after DATABASE_URL points at the double: these modules open the client of the application.
    const { markedValues, privacyServices, seedPrivacyAccount } = await import("./privacy-fixture.js");
    const services = await privacyServices(db), marked = markedValues("B", services.imeiCheckDigitValid);
    await seedPrivacyAccount(db, services, marked);
    // What Supabase may have and another server does not: RLS with a policy, and a schema of its own.
    await db.$executeRawUnsafe(`ALTER TABLE customers ENABLE ROW LEVEL SECURITY`); await db.$executeRawUnsafe(`CREATE POLICY solo_supabase ON customers FOR SELECT USING (true)`);
    await db.$executeRawUnsafe(`CREATE SCHEMA auth`); await db.$executeRawUnsafe(`CREATE TABLE auth.users (id text)`);
    checks.push("A double of production: every migration in `public`, data of every module, an RLS policy and a schema `auth` of Supabase");

    type Done = { status: number | null; output: string };
    const start = (script: string, list: string[] = [], env: Record<string, string> = {}) => {
      const child = spawn(process.execPath, [path.join(scripts, `${script}.mjs`), ...(script === "configurar" ? [] : ["--config", config]), ...list], { env: { ...process.env, ...env }, windowsHide: true });
      let output = ""; child.stdout.setEncoding("utf8").on("data", d => { output += d; }); child.stderr.setEncoding("utf8").on("data", d => { output += d; });
      return { output: () => output, done: new Promise<Done>(resolve => child.on("close", status => resolve({ status, output }))) };
    };
    const run = (script: string, list?: string[], env?: Record<string, string>) => start(script, list, env).done;
    const ok = async (result: Promise<Done>) => { const value = await result; assert.equal(value.status, 0, value.output.slice(0, 900)); return value.output; };
    const refused = async (result: Promise<Done>, code: string, message: RegExp) => { const value = await result; assert.equal(value.status, 1, value.output.slice(0, 900)); assert.ok(value.output.includes(`FALLÓ (${code})`), value.output.slice(0, 900)); assert.match(value.output, message); return value.output; };
    const dumps = () => fs.readdirSync(copies).filter(name => name.endsWith(".dump")).sort();
    const note = (name: string) => path.join(copies, name.replace(/\.dump$/, ".huella.json"));
    const port = target.port || "5432", user = decodeURIComponent(target.username);

    stage = "CONFIGURE";
    const repo = await refused(run("configurar", ["--carpeta", path.resolve("copias"), "--servidor", "127.0.0.1", "--usuario", user, "--config", config]), "CARPETA_EN_GIT", /fuera/); assert.ok(!fs.existsSync(path.resolve("copias")), repo);
    await refused(run("configurar", ["--carpeta", copies, "--servidor", "postgresql://u:secreta@h/x", "--usuario", user, "--config", config]), "ARGUMENTOS", /cambia la contraseña/);
    await refused(run("configurar", ["--carpeta", copies, "--servidor", "127.0.0.1", "--puerto", "6543", "--usuario", user, "--config", config]), "PUERTO_6543", /Session pooler/);
    const configured = await ok(run("configurar", ["--carpeta", copies, "--servidor", "127.0.0.1", "--puerto", port, "--usuario", user, "--base", names.production, "--local-puerto", port, "--local-usuario", user, "--config", config]));
    assert.ok(configured.includes(`127.0.0.1:${port}:*:${user}:CONTRASEÑA_DE_SUPABASE`), "the lines of pgpass.conf");
    const saved = JSON.parse(fs.readFileSync(config, "utf8")); fs.writeFileSync(config, JSON.stringify({ ...saved, baseRestauracion: names.restored }));
    await refused(run("verificar"), "SIN_COPIA", /respaldar primero/);
    checks.push("configurar: a folder inside git, a whole URL and port 6543 are refused; the configuration has no password and the lines of pgpass.conf are told");

    stage = "BACKUP_WHILE_SELLING";
    // A write after the snapshot: neither the copy nor its fingerprint may have it.
    const backup = start("respaldar"), owner = (await db.user.findFirstOrThrow({ select: { id: true } })).id;
    while (!backup.output().includes("Copiando")) await new Promise(resolve => setTimeout(resolve, 5));
    await db.customer.create({ data: { ownerId: owner, fullName: "Después de la foto", phone: "3009998877" } });
    const first = await ok(backup.done), [name] = dumps(); assert.ok(name && /^vitrinaya-\d{4}-\d{2}-\d{2}_\d{6}\.dump$/.test(name), String(name));
    const record = JSON.parse(fs.readFileSync(note(name), "utf8")), customers = await db.customer.count();
    assert.equal(record.huella.clientes, String(customers - 1), "the fingerprint is of the snapshot");
    const [real] = await db.$queryRaw<{ sales: bigint; total: bigint; variants: bigint; stock: bigint; orders: bigint }[]>`SELECT (SELECT count(*) FROM "Sale") AS sales, (SELECT coalesce(sum(total), 0)::bigint FROM "Sale" WHERE status IN ('DELIVERED', 'RETURNED')) AS total,
      (SELECT count(*) FROM inventory_items) AS variants, (SELECT sum(stock)::bigint FROM inventory_items) AS stock, (SELECT count(*) FROM service_orders) AS orders`;
    assert.deepEqual([record.huella.ventas, record.huella.totalVendido, record.huella.variantes, record.huella.stockTotal, record.huella.ordenesServicio].map(String), [real!.sales, real!.total, real!.variants, real!.stock, real!.orders].map(String));
    assert.ok(real!.sales > 0n && real!.orders > 0n && real!.stock > 0n, "the double has something to compare");
    // F2c-1: the fixture's purchases (privacy-fixture.ts → purchase-fixture.ts): one registered of 47.000 and one voided; 32.000 owed, less the 9.400 of the return on credit (F2c-7).
    assert.deepEqual([record.huella.compras, record.huella.totalComprado, record.huella.deudaProveedores, record.huella.devueltoProveedores, record.huella.saldoAFavorProveedores].map(String), ["2", "47000", "22600", "9400", "0"]);
    // A-1a: every account of the double has its own business, with its owner as the only member.
    const people = String(await db.user.count()); assert.deepEqual([record.huella.negocios, record.huella.miembros].map(String), [people, people]);
    assert.equal(record.huella.ultimaMigracion, fs.readdirSync("prisma/migrations").filter(entry => /^\d/.test(entry)).sort().at(-1));
    assert.ok(!Object.keys(record.huella.filas).some(table => table.startsWith("auth"))); observations.tables = Object.keys(record.huella.filas).length; observations.bytes = record.bytes;
    const written = first + fs.readFileSync(path.join(copies, "registro.txt"), "utf8") + fs.readFileSync(note(name), "utf8");
    for (const value of Object.values(marked).flatMap(v => typeof v === "string" && v.length > 5 ? [v] : [])) assert.ok(!written.includes(value), "no personal data in the screen, the record or the fingerprint");
    assert.match(fs.readFileSync(path.join(copies, "registro.txt"), "utf8"), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \| respaldar \| OK \| [\d.,]+ MB \| \d+ s\r?$/m);
    checks.push("respaldar: read only, the copy and its fingerprint are of the same instant while a customer is created; the record has the hour, the size and the result, without personal data");

    stage = "VERIFY";
    const verified = await ok(run("verificar")); assert.match(verified, /LA COPIA SIRVE/); assert.match(verified, /Políticas RLS omitidas: 1/);
    await ok(run("verificar")); // the base of the previous time is dropped and created again
    const restored = new PrismaClient({ datasources: { db: { url: urlOf(names.restored) } }, log: [] });
    try {
      assert.equal(await restored.customer.count({ where: { fullName: "Después de la foto" } }), 0);
      const objects = (client: PrismaClient) => client.$queryRaw`SELECT (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace) AS triggers,
        (SELECT count(*)::int FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype <> 'n') AS constraints, (SELECT count(*)::int FROM pg_indexes WHERE schemaname = 'public') AS indexes, (SELECT count(*)::int FROM pg_proc WHERE pronamespace = 'public'::regnamespace) AS functions`;
      assert.deepEqual(await objects(restored), await objects(db), "triggers, constraints, indexes and functions too");
      await assert.rejects(() => restored.$executeRawUnsafe(`UPDATE inventory_movements SET quantity = quantity`), "the restored rules still protect the movements");
      assert.equal((await restored.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_namespace WHERE nspname = 'auth'`)[0]?.n, 0, "only `public`");
    } finally { await restored.$disconnect(); }
    checks.push("verificar: the copy is restored in a base of its own (twice), equal in figures, rows of every table, triggers, constraints, indexes and functions; without the schema `auth` nor the policy");

    stage = "ALTERED";
    fs.writeFileSync(note(name), JSON.stringify({ ...record, huella: { ...record.huella, totalVendido: String(BigInt(record.huella.totalVendido) + 1n) } }));
    const altered = await refused(run("verificar"), "HUELLA_DISTINTA", /NO coincide/); assert.match(altered, /Total vendido: en producción \d+, en la copia \d+/); assert.doesNotMatch(altered, /LA COPIA SIRVE/);
    fs.writeFileSync(note(name), JSON.stringify(record));
    const bytes = fs.readFileSync(path.join(copies, name)), broken = Buffer.from(bytes); broken[broken.length >> 1]! ^= 0xff;
    fs.writeFileSync(path.join(copies, name), broken); await refused(run("verificar"), "COPIA_DANADA", /dañada/); fs.writeFileSync(path.join(copies, name), bytes);
    await ok(run("verificar"));
    checks.push("An altered fingerprint is told figure by figure; one changed byte of the copy is detected");

    stage = "ROTATION";
    const past = Array.from({ length: 60 }, (_, n) => `vitrinaya-${new Date(Date.now() - (n + 1) * 86_400_000).toISOString().slice(0, 10)}_120000.dump`);
    for (const old of past) { fs.writeFileSync(path.join(copies, old), "x"); fs.writeFileSync(note(old), "{}"); }
    fs.writeFileSync(path.join(copies, "catalogo-prod-20261118.dump"), "ajeno");
    const rotated = await ok(run("respaldar")); assert.match(rotated, /7 diarias y 4 semanales/);
    const left = dumps().filter(entry => entry.startsWith("vitrinaya-")); assert.equal(left.length, 11); assert.equal(fs.readdirSync(copies).filter(entry => entry.endsWith(".huella.json")).length, 11);
    assert.ok(dumps().includes("catalogo-prod-20261118.dump"), "a file that is not ours stays"); const kept = dumps();
    checks.push("Rotation after 60 days of copies: exactly 7 daily and 4 weekly, each with its fingerprint; other files stay");

    stage = "OLD_PG_DUMP";
    if (process.platform === "win32") {
      // A pg_dump.exe that says it is version 9, next to the real psql.
      const old = path.join(folder, "viejo"); fs.mkdirSync(old);
      const real = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "PostgreSQL"), bin = path.join(real, fs.readdirSync(real).filter(v => /^\d+$/.test(v)).sort((x, y) => Number(y) - Number(x))[0]!, "bin");
      for (const file of fs.readdirSync(bin).filter(entry => /\.dll$/i.test(entry) || entry === "psql.exe")) fs.copyFileSync(path.join(bin, file), path.join(old, file));
      const compiled = spawnSync("powershell.exe", ["-NoProfile", "-Command", `Add-Type -OutputType ConsoleApplication -OutputAssembly '${path.join(old, "pg_dump.exe")}' -TypeDefinition 'public class P { public static void Main() { System.Console.WriteLine("pg_dump (PostgreSQL) 9.6"); } }'`], { encoding: "utf8", windowsHide: true });
      assert.ok(fs.existsSync(path.join(old, "pg_dump.exe")), compiled.stderr.slice(0, 300));
      const current = JSON.parse(fs.readFileSync(config, "utf8")); fs.writeFileSync(config, JSON.stringify({ ...current, pgBin: old }));
      await refused(run("respaldar"), "VERSION_PG_DUMP", /versión 9 y el servidor es PostgreSQL \d+/); fs.writeFileSync(config, JSON.stringify(current));
      assert.deepEqual(dumps(), kept, "a failure deletes no copy and leaves no half-made file"); assert.ok(!fs.readdirSync(copies).some(entry => entry.endsWith(".parcial")));
      checks.push("pg_dump older than the server: it stops with a clear message, without a copy and without rotating");
    }

    stage = "CONNECTION_CUT";
    // The pooler cuts the copy halfway (23/12/2026): here, both of its sessions, the one of the snapshot and the one of pg_dump, once pg_dump is in.
    const cut = start("respaldar", [], { RESPALDO_ESPERAS: "3000,3000" });
    for (let n = 0; ; n++) {
      assert.ok(n < 3000, "pg_dump did not arrive");
      const [row] = await admin.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = ${names.production} AND application_name = 'vitrinaya-respaldo'`; if (row!.n >= 2) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await admin.$executeRaw`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ${names.production} AND application_name = 'vitrinaya-respaldo'`;
    while (!cut.output().includes("Se cortó la conexión") && !cut.output().includes("FALLÓ")) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(!fs.readdirSync(copies).some(entry => entry.endsWith(".parcial")), "the half-made file is deleted before the next attempt");
    const again = await ok(cut.done); assert.match(again, /Se cortó la conexión \(intento 1 de 3\)/); assert.match(again, /Copia lista/);
    assert.match(fs.readFileSync(path.join(copies, "registro.txt"), "utf8"), /respaldar \| OK \| [\d.,]+ MB \| intento 2 \| \d+ s/);
    await ok(run("verificar")); const afterCut = dumps(); assert.equal(afterCut.filter(entry => entry.startsWith("vitrinaya-")).length, 11);
    checks.push("The connection cut halfway: the half-made file is deleted, it tries again by itself with a snapshot of its own, and the copy serves");

    stage = "CONNECTION_FAILURES";
    await refused(run("respaldar", [], { RESPALDO_DATABASE_URL: "postgresql://nadie:muysecreta@127.0.0.1:1/x", RESPALDO_ESPERAS: "10,10" }), "SIN_CONEXION", /intento 2 de 3[\s\S]*No se pudo conectar/);
    assert.deepEqual(dumps(), afterCut); assert.ok(!fs.readFileSync(path.join(copies, "registro.txt"), "utf8").includes("muysecreta"));
    assert.match(fs.readFileSync(path.join(copies, "registro.txt"), "utf8"), /respaldar \| FALLO SIN_CONEXION/);
    checks.push("The variable RESPALDO_DATABASE_URL is used before the configuration; a server that does not answer is a failure in the record, without the password");

    stage = "EMERGENCY";
    await refused(run("restaurar"), "SIN_DESTINO", /RESTAURAR_DATABASE_URL/);
    await refused(run("restaurar", [], { RESTAURAR_DATABASE_URL: urlOf(names.production) }), "DESTINO_CON_DATOS", /No se tocó nada/);
    assert.match(await ok(run("restaurar", [], { RESTAURAR_DATABASE_URL: `${urlOf(names.emergency)}?schema=public` })), /BASE NUEVA LISTA/);
    const { readDashboardSummary } = await import("../repositories/dashboard-summary.repository.js");
    const fresh = new PrismaClient({ datasources: { db: { url: urlOf(names.emergency) } }, log: [] });
    try {
      // The application works on the new base: a summary that crosses modules, and a new customer.
      const strip = (summary: Awaited<ReturnType<typeof readDashboardSummary>>) => ({ ...summary, generatedAt: "" });
      assert.deepEqual(strip(await readDashboardSummary(owner, 30, { database: fresh })), strip(await readDashboardSummary(owner, 30, { database: db })));
      await fresh.customer.create({ data: { ownerId: owner, fullName: `Nuevo ${randomUUID()}`, phone: "3001112233" } });
    } finally { await fresh.$disconnect(); }
    const status = spawnSync(process.execPath, [createRequire(__filename).resolve("prisma/build/index.js"), "migrate", "status", "--schema", path.join(folder, "schema.prisma")], { cwd: folder, env: { ...process.env, DATABASE_URL: urlOf(names.emergency) }, encoding: "utf8", timeout: 120000, windowsHide: true });
    assert.equal(status.status, 0, "migrate status is up to date in the new base");
    checks.push("restaurar: a base with tables is never touched; in an empty one, the copy is restored and equal, `migrate status` is up to date and the application reads and writes");
  } finally {
    await db?.$disconnect();
    const { prisma } = await import("../config/prisma.js"); await prisma.$disconnect().catch(() => undefined);
    for (const name of Object.values(names)) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
    await admin.$disconnect();
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
main().then(() => console.log(JSON.stringify({ success: true, checks, observations, productionAccess: false }, null, 2)))
  .catch(error => { process.exitCode = 1; console.log(JSON.stringify({ success: false, stage, error: error instanceof Error ? error.message.slice(0, 1200) : "UNKNOWN", checks }, null, 2)); });
