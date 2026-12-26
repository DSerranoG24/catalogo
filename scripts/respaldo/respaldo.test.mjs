import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { args, checkDumpVersion, compareFingerprints, connectionFromUrl, copyDate, copyName, dumpMajor, explain, pgEnv, readConfig, RespaldoError, rotate, withRetries } from "./comun.mjs";

const day = (start, n) => { const d = new Date(`${start}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const copy = (date, time = "210000") => `vitrinaya-${date}_${time}.dump`;
const code = expected => error => error.code === expected;

test("nombre: fecha y hora de Bogotá, y su vuelta", () => {
  assert.equal(copyName(new Date("2026-12-22T04:59:59Z")), "vitrinaya-2026-12-21_235959.dump");
  assert.equal(copyName(new Date("2027-01-01T05:00:00Z")), "vitrinaya-2027-01-01_000000.dump");
  assert.equal(copyDate("vitrinaya-2026-12-21_235959.dump").toISOString(), "2026-12-22T04:59:59.000Z");
});

test("rotación día a día: exactamente 7 diarias y 4 semanales, y siempre los domingos de las semanas completas", () => {
  let kept = [];
  for (let i = 0; i < 120; i++) { // desde el jueves 2026-10-01
    kept = [...kept, copy(day("2026-10-01", i))];
    const { daily, weekly, remove } = rotate(kept);
    assert.deepEqual(daily, Array.from({ length: Math.min(7, i + 1) }, (_, n) => copy(day("2026-10-01", i - n))), "los 7 últimos días");
    kept = kept.filter(name => !remove.includes(name));
    assert.equal(kept.length, daily.length + weekly.length);
    if (i >= 38) {
      assert.deepEqual([daily.length, weekly.length], [7, 4], `día ${i}`);
      for (const name of weekly.slice(1)) assert.equal(copyDate(name).getUTCDay(), 1, "domingo a las 21:00 de Bogotá: ya es lunes en UTC");
    }
  }
});

test("rotación: varias copias en un día, huecos y archivos ajenos", () => {
  const twice = rotate([copy("2026-12-21", "080000"), copy("2026-12-21", "210000"), copy("2026-12-20")]);
  assert.deepEqual([twice.daily, twice.remove], [[copy("2026-12-21", "210000"), copy("2026-12-20")], [copy("2026-12-21", "080000")]], "del mismo día queda la última");
  const old = Array.from({ length: 7 }, (_, n) => copy(day("2026-06-01", n * 5)));
  assert.deepEqual(rotate(old).remove, [], "con el equipo apagado semanas, los 7 días con copia se quedan");
  const others = ["catalogo-prod-20261118-1200.dump", "registro.txt", "vitrinaya-2026-12-21_210000.huella.json", "vitrinaya-mia.dump", "vitrinaya-2026-12-21_210000.dump.parcial"];
  assert.deepEqual(rotate(others), { daily: [], weekly: [], remove: [] }, "nunca se borra un archivo con otro nombre");
});

test("versión: pg_dump menor que el servidor se detiene; igual o mayor sigue", () => {
  assert.equal(dumpMajor("pg_dump (PostgreSQL) 15.4"), 15); assert.equal(dumpMajor("pg_dump (PostgreSQL) 18beta1"), 18); assert.ok(Number.isNaN(dumpMajor("otra cosa 17")));
  assert.throws(() => checkDumpVersion(16, 17), error => error.code === "VERSION_PG_DUMP" && /versión 16 .*PostgreSQL 17.*No se hizo ninguna copia/.test(error.message));
  checkDumpVersion(17, 17); checkDumpVersion(18, 17);
});

test("huella: cualquier diferencia se nombra; los números grandes no pierden precisión", () => {
  const base = { ventas: "3", totalVendido: "9007199254740993001", variantes: "5", stockTotal: "40", clientes: "2", ordenesServicio: "1", ultimaMigracion: "20261219100000_x", filas: { Sale: "3", users: "1" } };
  assert.deepEqual(compareFingerprints(base, structuredClone(base)), []);
  assert.deepEqual(compareFingerprints(base, { ...base, totalVendido: "9007199254740993000" }), [{ label: "Total vendido", expected: "9007199254740993001", found: "9007199254740993000" }]);
  assert.deepEqual(compareFingerprints(base, { ...base, filas: { Sale: "3", extra: "0" } }).map(d => [d.label, d.expected, d.found]), [["Filas de la tabla extra", "(no existe)", "0"], ["Filas de la tabla users", "1", "(no existe)"]]);
  assert.equal(compareFingerprints({}, base).length, 9, "una huella vacía nunca pasa por buena");
});

test("huella de Compras (F2c-1): una copia anterior sin esas cifras sigue sirviendo; si las tiene, se comparan", () => {
  const before = { ventas: "3", totalVendido: "10", variantes: "5", stockTotal: "40", clientes: "2", ordenesServicio: "1", ultimaMigracion: "20261219100000_x", filas: { Sale: "3" } };
  const now = { ...before, compras: "2", totalComprado: "9007199254740993001", deudaProveedores: "0" };
  assert.deepEqual(compareFingerprints(before, now), [], "huella guardada antes de F2c-1");
  assert.deepEqual(compareFingerprints({ ...before, compras: null, totalComprado: null, deudaProveedores: null }, { ...before, compras: null, totalComprado: null, deudaProveedores: null }), [],
    "base sin la migración: las tres son null en las dos");
  assert.deepEqual(compareFingerprints(now, structuredClone(now)), []);
  assert.deepEqual(compareFingerprints(now, { ...now, totalComprado: "9007199254740993000" }), [{ label: "Total comprado", expected: "9007199254740993001", found: "9007199254740993000" }]);
  assert.deepEqual(compareFingerprints(now, before).map(d => [d.label, d.found]), [["Compras", "(falta)"], ["Total comprado", "(falta)"], ["Deuda con proveedores", "(falta)"]],
    "si la huella guardada las tiene, la copia también debe tenerlas");
  assert.deepEqual(compareFingerprints({ ...now, compras: null }, now).map(d => d.label), ["Compras"], "null antes de migrar y una cifra después no son la misma base");
  const later = { ...now, devueltoProveedores: "9400", saldoAFavorProveedores: "0" };
  assert.deepEqual(compareFingerprints(now, later), [], "huella guardada antes de F2c-7");
  assert.deepEqual(compareFingerprints(later, { ...later, saldoAFavorProveedores: "1" }).map(d => d.label), ["Saldo a favor con proveedores"]);
  const owned = { ...later, negocios: "3", miembros: "3" };
  assert.deepEqual(compareFingerprints(later, owned), [], "huella guardada antes de A-1a");
  assert.deepEqual(compareFingerprints(owned, { ...owned, miembros: "2" }).map(d => d.label), ["Miembros de negocios"]);
  assert.deepEqual(compareFingerprints(owned, later).map(d => [d.label, d.found]), [["Negocios", "(falta)"], ["Miembros de negocios", "(falta)"]]);
});

test("conexión: URL sin parámetros de Prisma, puerto 6543 rechazado y contraseña fuera de los mensajes", () => {
  assert.deepEqual(connectionFromUrl("postgresql://postgres.ref:cl%40ve@aws-0.pooler.supabase.com:5432/postgres?schema=public&connection_limit=5", "X"),
    { host: "aws-0.pooler.supabase.com", port: 5432, user: "postgres.ref", password: "cl@ve", database: "postgres" });
  assert.throws(() => connectionFromUrl("postgresql://u:secreta@h:6543/postgres", "X"), error => error.code === "PUERTO_6543" && !error.message.includes("secreta"));
  for (const bad of ["secreta", "https://u:secreta@h/x", "postgresql://u:%E0secreta@h/x"]) assert.throws(() => connectionFromUrl(bad, "X"), error => error.code === "URL_NO_VALIDA" && !error.message.includes("secreta"), bad);
  process.env.PGHOST = "otro"; process.env.PGPASSWORD = "heredada"; process.env.DATABASE_URL_X = "queda"; process.env.RESPALDO_DATABASE_URL = "no pasa";
  const env = pgEnv({ host: "h", port: 5432, user: "u", database: "d" });
  assert.deepEqual([env.PGHOST, env.PGPASSWORD, env.PGSSLMODE, env.RESPALDO_DATABASE_URL], ["h", undefined, "require", undefined], "nada heredado cambia la conexión");
  for (const name of ["PGHOST", "PGPASSWORD", "DATABASE_URL_X", "RESPALDO_DATABASE_URL"]) delete process.env[name];
});

test("mensajes: nunca muestran filas ni líneas DETAIL o CONTEXT", () => {
  const conn = { host: "h", port: 5432 };
  assert.equal(explain("psql: error: fe_sendauth: no password supplied", conn, "CONSULTA").code, "SIN_CONTRASENA");
  assert.equal(explain('connection to server at "h", port 5432 failed: FATAL:  password authentication failed for user "u"', conn, "CONSULTA").code, "CONTRASENA_RECHAZADA");
  assert.equal(explain('could not translate host name "h" to address', conn, "CONSULTA").code, "SIN_CONEXION");
  const failure = explain('pg_restore: error: COPY failed for table "customers": ERROR:  duplicate key\nDETAIL:  Key (phone)=(3001234567) error\nCONTEXT:  COPY customers, line 1: "Ana error"', conn, "RESTAURACION");
  assert.equal(explain("pg_restore: error: falla\nDETALLE:  Failing row contains (Ana, error)\nCONTEXTO:  COPY customers: «Ana error»", conn, "RESTAURACION").message, "Falló la restauración. pg_restore: error: falla");
  assert.match(failure.message, /duplicate key/); assert.doesNotMatch(failure.message, /3001234567|Ana/);
});

test("configuración: fuera de git, sin contraseñas y con una sola base que se puede borrar", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "respaldo-")), file = path.join(folder, "c.json"), save = value => fs.writeFileSync(file, JSON.stringify(value));
  try {
    save({ carpeta: folder }); assert.equal(readConfig(file).restoreDb, "vitrinaya_restauracion");
    save({ carpeta: folder, baseRestauracion: "postgres" }); assert.throws(() => readConfig(file), code("CONFIGURACION"));
    save({ carpeta: folder, produccion: { password: "x" } }); assert.throws(() => readConfig(file), /no debe tener contraseñas/);
    save({ carpeta: "relativa" }); assert.throws(() => readConfig(file), code("CONFIGURACION"));
    fs.mkdirSync(path.join(folder, ".git")); save({ carpeta: path.join(folder, "a", "b") }); assert.throws(() => readConfig(file), code("CARPETA_EN_GIT"));
    assert.throws(() => readConfig(path.join(folder, "no.json")), code("CONFIGURACION"));
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
  assert.throws(() => args(["--clave", "secreta"], ["config"]), error => error.code === "ARGUMENTOS" && !error.message.includes("secreta"));
});

test("cortes de conexión: hasta 3 intentos con espera; otro error no se repite", async () => {
  const conn = { host: "db.example.invalid", port: 5432 };
  for (const text of ["pg_dump: error: query failed: server closed the connection unexpectedly", "SSL connection has been closed unexpectedly", "SSL SYSCALL error: EOF detected", "FATAL:  terminating connection due to administrator command", "could not receive data from server: Connection reset by peer", "pg_dump: error: query failed: ERROR:  invalid snapshot identifier: \"00000003-1\"", "pg_dump: error: query failed: ERROR:  could not import the requested snapshot"])
    assert.equal(explain(text, conn, "PG_DUMP").code, "SIN_CONEXION", text);
  assert.equal(explain("ERROR:  permission denied for table users", conn, "PG_DUMP").code, "PG_DUMP");
  const run = async failures => {
    const waits = [], tries = [];
    const work = async attempt => { tries.push(attempt); const error = failures[attempt - 1]; if (error) throw new RespaldoError(error, "x"); return "lista"; };
    const outcome = await withRetries(work, { sleep: async ms => { waits.push(ms); } }).catch(error => error.code);
    return { outcome, tries: tries.length, waits };
  };
  assert.deepEqual(await run([]), { outcome: "lista", tries: 1, waits: [] });
  assert.deepEqual(await run(["SIN_CONEXION", "SIN_CONEXION"]), { outcome: "lista", tries: 3, waits: [30_000, 120_000] });
  assert.deepEqual(await run(["SIN_CONEXION", "SIN_CONEXION", "SIN_CONEXION", "SIN_CONEXION"]), { outcome: "SIN_CONEXION", tries: 3, waits: [30_000, 120_000] });
  for (const code of ["CONTRASENA_RECHAZADA", "VERSION_PG_DUMP", "SIN_ESPACIO", "PG_DUMP", "COPIA_ILEGIBLE"]) assert.deepEqual(await run([code]), { outcome: code, tries: 1, waits: [] });
  await assert.rejects(withRetries(async () => { throw new TypeError("otro"); }, { sleep: async () => undefined }), TypeError);
});
