// B-1: piezas comunes de la copia de seguridad (docs/respaldo.md). Node sin dependencias.
// Ninguna contraseña pasa por la línea de comandos, por el registro ni por los mensajes: psql, pg_dump y pg_restore la leen
// de pgpass.conf (este código no lo abre) o de la variable de entorno del proceso.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Fallo previsto: `code` va al registro (sin datos) y `message`, a la pantalla. */
export class RespaldoError extends Error { constructor(code, message) { super(message); this.code = code; } }
export const fail = (code, message) => { throw new RespaldoError(code, message); };

export const DAILY = 7, WEEKLY = 4;
const RESTORE_DB = /^vitrinaya_restauracion(_[a-z0-9]{1,32})?$/;
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
export const isLocal = host => LOOPBACK.has(host);

// ---------- Nombres y rotación ----------
const NAME = /^vitrinaya-(\d{4}-\d{2}-\d{2})_(\d{6})\.dump$/;
const bogota = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
export function bogotaParts(date) {
  const p = Object.fromEntries(bogota.formatToParts(date).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}${p.minute}${p.second}` };
}
export const copyName = date => { const { day, time } = bogotaParts(date); return `vitrinaya-${day}_${time}.dump`; };
export const fingerprintName = name => name.replace(/\.dump$/, ".huella.json");
export const copyDate = name => { const [, day, time] = NAME.exec(name); return new Date(`${day}T${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4)}-05:00`); };
/** Lunes de la semana de un día. */
const week = day => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
/**
 * Qué copias se conservan: la última de cada uno de los 7 días más recientes con copia y, de los días anteriores, la última de cada una de las
 * 4 semanas más recientes (lunes a domingo). Los archivos con otro nombre no se tocan nunca.
 */
export function rotate(names) {
  const newest = names.filter(name => NAME.test(name)).sort().reverse(), byDay = new Map(), byWeek = new Map();
  for (const name of newest) { const day = NAME.exec(name)[1]; if (!byDay.has(day)) byDay.set(day, name); }
  const days = [...byDay];
  for (const [day, name] of days.slice(DAILY)) if (!byWeek.has(week(day))) byWeek.set(week(day), name);
  const daily = days.slice(0, DAILY).map(([, name]) => name), weekly = [...byWeek.values()].slice(0, WEEKLY), keep = new Set([...daily, ...weekly]);
  return { daily, weekly, remove: newest.filter(name => !keep.has(name)) };
}
/** Copias terminadas (con su huella al lado), de la más nueva a la más vieja. */
export function listCopies(folder) {
  const files = new Set(fs.readdirSync(folder));
  return [...files].filter(name => NAME.test(name) && files.has(fingerprintName(name))).sort().reverse();
}

// ---------- Configuración ----------
export const defaultConfigPath = () => path.join(process.env.APPDATA ?? path.join(os.homedir(), ".config"), "vitrinaya", "respaldo.json");
export function args(list, known) {
  const values = {};
  for (let i = 0; i < list.length; i += 2) {
    const name = list[i].replace(/^--/, "");
    if (!list[i].startsWith("--") || !known.includes(name) || list[i + 1] === undefined) fail("ARGUMENTOS", `Opción no válida o sin valor. Opciones: ${known.map(k => `--${k} <valor>`).join(", ")}.`);
    values[name] = list[i + 1];
  }
  return values;
}
export function insideRepository(folder) {
  for (let at = path.resolve(folder); ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, ".git"))) return true;
    if (at === path.dirname(at)) return false;
  }
}
export function checkConnection(conn, label) {
  if (!conn?.host || !conn.user || !conn.database || !Number.isInteger(conn.port)) fail("CONFIGURACION", `Faltan datos de la conexión de ${label}. Ejecuta configurar.mjs (docs/respaldo.md, paso 2).`);
  if (conn.port === 6543) fail("PUERTO_6543", `El puerto 6543 de ${label} es el Transaction pooler y no sirve para copias. Usa el Session pooler o la conexión directa, puerto 5432.`);
  return conn;
}
/** URL en una variable de entorno. Solo se usan servidor, puerto, usuario, contraseña y base; los parámetros de Prisma se ignoran. */
export function connectionFromUrl(value, variable) {
  const wrong = why => fail("URL_NO_VALIDA", `${variable} ${why}.`);
  let url, user, password, database;
  try { url = new URL(value.trim()); } catch { wrong("no es una URL válida"); }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) wrong("no es una URL de PostgreSQL");
  try { user = decodeURIComponent(url.username); password = decodeURIComponent(url.password); database = decodeURIComponent(url.pathname.slice(1)); }
  catch { wrong("tiene caracteres mal escritos en el usuario o la contraseña"); }
  return checkConnection({ host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || 5432), user, password: password || undefined, database: database || "postgres" }, variable);
}
export function readConfig(file = defaultConfigPath()) {
  if (!fs.existsSync(file)) fail("CONFIGURACION", `No existe la configuración ${file}. Ejecuta primero configurar.mjs (docs/respaldo.md, paso 2).`);
  let config; try { config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); } catch { fail("CONFIGURACION", `${file} no es un JSON válido. Vuelve a ejecutar configurar.mjs.`); }
  if (/"(password|contrase[^"]*|clave)":/i.test(JSON.stringify(config))) fail("CONFIGURACION", `${file} no debe tener contraseñas. Bórrala de ahí y ponla en pgpass.conf (docs/respaldo.md, paso 3).`);
  if (!config.carpeta || !path.isAbsolute(config.carpeta)) fail("CONFIGURACION", "Falta la carpeta de las copias, con su ruta completa.");
  if (insideRepository(config.carpeta)) fail("CARPETA_EN_GIT", "La carpeta de las copias está dentro de un repositorio de git. Tienen datos de clientes: elige una carpeta fuera.");
  const restoreDb = config.baseRestauracion ?? "vitrinaya_restauracion";
  if (!RESTORE_DB.test(restoreDb)) fail("CONFIGURACION", "La base de verificación debe llamarse vitrinaya_restauracion.");
  return { folder: config.carpeta, pgBin: config.pgBin, production: config.produccion, local: config.local, restoreDb };
}
export const productionOf = config => process.env.RESPALDO_DATABASE_URL ? connectionFromUrl(process.env.RESPALDO_DATABASE_URL, "RESPALDO_DATABASE_URL") : checkConnection(config.production, "producción");

// ---------- Programas de PostgreSQL ----------
const exe = name => process.platform === "win32" ? `${name}.exe` : name;
/** La carpeta configurada o la versión más nueva de C:\Program Files\PostgreSQL. */
export function findPgBin(configured) {
  const has = bin => fs.existsSync(path.join(bin, exe("pg_dump")));
  if (configured) return has(configured) ? configured : fail("SIN_PG_DUMP", `No hay pg_dump en ${configured}.`);
  const root = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "PostgreSQL");
  const versions = fs.existsSync(root) ? fs.readdirSync(root).filter(v => /^\d+$/.test(v)).sort((a, b) => b - a) : [];
  return versions.map(v => path.join(root, v, "bin")).find(has)
    ?? fail("SIN_PG_DUMP", "No encontré pg_dump en C:\\Program Files\\PostgreSQL. Instala PostgreSQL (docs/respaldo.md, paso 1) o indica su carpeta con --pg-bin.");
}
/** Versión mayor de la salida de `pg_dump --version`; NaN si no se reconoce. */
export const dumpMajor = text => Number(/\(PostgreSQL\)\s+(\d+)/.exec(text)?.[1]);
export function pgDumpMajor(bin) {
  const result = spawnSync(path.join(bin, exe("pg_dump")), ["--version"], { encoding: "utf8", windowsHide: true });
  return dumpMajor(result.stdout ?? "") || fail("SIN_PG_DUMP", `No pude leer la versión de pg_dump en ${bin}.`);
}
export function checkDumpVersion(client, server) {
  if (client < server) fail("VERSION_PG_DUMP", `pg_dump es de la versión ${client} y el servidor es PostgreSQL ${server}: no puede copiarlo. Instala PostgreSQL ${server} o posterior (docs/respaldo.md, paso 1) y vuelve a intentarlo. No se hizo ninguna copia.`);
}
/** El entorno de los programas: la conexión en variables PG* (nunca en la línea de comandos) y nada heredado que la cambie. */
export function pgEnv(conn) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(PG(?!PASSFILE$)|DATABASE_URL$|DIRECT_URL$|RESPALDO_|RESTAURAR_)/i.test(name)));
  return { ...env, PGHOST: conn.host, PGPORT: String(conn.port), PGUSER: conn.user, PGDATABASE: conn.database, ...(conn.password ? { PGPASSWORD: conn.password } : {}),
    PGSSLMODE: isLocal(conn.host) ? "prefer" : "require", PGCONNECT_TIMEOUT: "20", PGCLIENTENCODING: "UTF8", PGAPPNAME: "vitrinaya-respaldo", LC_ALL: "C", LC_MESSAGES: "C" };
}
/** Mensaje claro a partir de la salida de un programa. DETAIL y CONTEXT (DETALLE y CONTEXTO en un servidor en español) pueden traer filas con datos de clientes: nunca se muestran. */
export function explain(output, conn, code) {
  const text = output.replace(/\r/g, ""), where = `${conn.host}:${conn.port}`;
  if (/no password supplied|no se proporcion. contrase/i.test(text)) return new RespaldoError("SIN_CONTRASENA", `No hay contraseña para ${where}. Revisa que pgpass.conf tenga una línea con ese servidor, puerto y usuario (docs/respaldo.md, paso 3).`);
  if (/password authentication failed|autentificaci.n password|SASL authentication failed|Tenant or user not found/i.test(text)) return new RespaldoError("CONTRASENA_RECHAZADA", `${where} rechazó el usuario o la contraseña. Revisa pgpass.conf (docs/respaldo.md, paso 3).`);
  // Los dos de «snapshot»: pg_dump sí entró, pero se cortó la sesión que sostenía la instantánea.
  if (/could not translate host|connection to server|timeout expired|Connection refused|server closed the connection|SSL connection has been closed|SSL SYSCALL|could not (?:receive|send) data|connection (?:reset|timed out|not open)|lost synchronization|terminating connection|db_termination|DbHandler exited|invalid snapshot identifier|could not import the requested snapshot/i.test(text)) return new RespaldoError("SIN_CONEXION", `No se pudo conectar con ${where} o la conexión se cortó. Revisa internet, el servidor y el puerto. La conexión directa de Supabase (db.….supabase.co) necesita IPv6; el Session pooler, no.`);
  if (/No space left|could not write/i.test(text)) return new RespaldoError("SIN_ESPACIO", "No se pudo escribir la copia: revisa el espacio libre del disco.");
  const lines = text.split("\n").filter(line => /error|fatal/i.test(line) && !/DETAIL|DETALLE|CONTEXT|Failing row/i.test(line)).slice(0, 3).map(line => line.slice(0, 200));
  return new RespaldoError(code, `${{ RESTAURACION: "Falló la restauración", PG_DUMP: "Falló pg_dump", COPIA_ILEGIBLE: "La copia no se puede leer" }[code] ?? "Falló la consulta"}. ${lines.join(" ") || "Sin detalle."}`);
}
function run(bin, name, list, conn, code) {
  return new Promise((resolve, reject) => {
    const child = spawn(path.join(bin, exe(name)), list, { env: pgEnv(conn), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.setEncoding("utf8").on("data", d => { out += d; }); child.stderr.setEncoding("utf8").on("data", d => { err = (err + d).slice(-20000); });
    child.on("error", () => reject(new RespaldoError("SIN_PG_DUMP", `No se pudo ejecutar ${name}.`)));
    child.on("close", status => status === 0 ? resolve(out) : reject(explain(err, conn, code)));
  });
}
const PSQL = ["-X", "-q", "-A", "-t", "-w", "-v", "ON_ERROR_STOP=1"];
export const query = async (bin, conn, sql) => (await run(bin, "psql", [...PSQL, "-c", sql], conn, "CONSULTA")).trim();
const asMajor = number => Math.floor(Number(number) / 10000);
export const serverMajor = async (bin, conn) => asMajor(await query(bin, conn, "SHOW server_version_num"));

// ---------- Huella ----------
/**
 * Una cifra de una tabla que llegó después de B-1 (Compras, F2c-1; negocios, A-1a): null si la base todavía no tiene la migración (la copia diaria corre también antes de
 * aplicarla). La consulta va como texto y solo se ejecuta si la tabla existe; si no, nunca se analiza.
 */
const ifTable = (sql, table = "purchases") => `(SELECT (xpath('/row/n/text()', query_to_xml('${sql.replace(/'/g, "''")}', false, true, '')))[1]::text WHERE to_regclass('public.${table}') IS NOT NULL)`;
/**
 * Lo que identifica el contenido, sin datos personales: las cifras del negocio, la última migración y las filas de cada tabla. Los números
 * viajan como texto: un total puede pasar de 2^53. Total vendido: ventas entregadas, también las que se devolvieron después. Desde F2c-1:
 * compras, total comprado (las registradas, con flete) y deuda con proveedores (lo fiado de las compras registradas más las deudas iniciales
 * activas, menos los abonos netos). Desde F2c-7: lo devuelto a proveedores (devoluciones vigentes) y el saldo a favor con ellos.
 * Desde A-1a: los negocios y sus miembros.
 */
export const FINGERPRINT_SQL = `SELECT json_build_object(
  'ventas', (SELECT count(*)::text FROM public."Sale"),
  'totalVendido', (SELECT coalesce(sum(total), 0)::text FROM public."Sale" WHERE status IN ('DELIVERED', 'RETURNED')),
  'variantes', (SELECT count(*)::text FROM public.inventory_items),
  'stockTotal', (SELECT coalesce(sum(stock), 0)::text FROM public.inventory_items),
  'clientes', (SELECT count(*)::text FROM public.customers),
  'ordenesServicio', (SELECT count(*)::text FROM public.service_orders),
  'compras', ${ifTable("SELECT count(*) AS n FROM public.purchases")},
  'totalComprado', ${ifTable("SELECT coalesce(sum(total), 0) AS n FROM public.purchases WHERE status = 'REGISTERED'")},
  'deudaProveedores', ${ifTable(`SELECT (SELECT coalesce(sum("creditAmount"), 0) FROM public.purchases WHERE status = 'REGISTERED')
    + (SELECT coalesce(sum(amount), 0) FROM public.supplier_opening_debts WHERE status = 'ACTIVE') - (SELECT coalesce(sum(amount), 0) FROM public.supplier_payment_allocations) AS n`)},
  'devueltoProveedores', ${ifTable("SELECT coalesce(sum(amount), 0) AS n FROM public.supplier_returns WHERE status = 'REGISTERED'", "supplier_returns")},
  'saldoAFavorProveedores', ${ifTable("SELECT coalesce(sum(amount), 0) AS n FROM public.supplier_credit_entries", "supplier_returns")},
  'negocios', ${ifTable("SELECT count(*) AS n FROM public.businesses", "businesses")},
  'miembros', ${ifTable("SELECT count(*) AS n FROM public.business_members", "business_members")},
  'ultimaMigracion', (SELECT max(migration_name COLLATE "C") FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL),
  'filas', (SELECT json_object_agg(c.relname, (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM public.%I', c.relname), false, true, '')))[1]::text)
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')))::text`.replace(/\s+/g, " ");
const LABELS = { ventas: "Número de ventas", totalVendido: "Total vendido", variantes: "Variantes", stockTotal: "Stock total", clientes: "Clientes", ordenesServicio: "Órdenes de servicio",
  compras: "Compras", totalComprado: "Total comprado", deudaProveedores: "Deuda con proveedores", devueltoProveedores: "Devuelto a proveedores", saldoAFavorProveedores: "Saldo a favor con proveedores", negocios: "Negocios", miembros: "Miembros de negocios", ultimaMigracion: "Última migración" };
/** Cifras que llegaron después de B-1: una huella guardada antes de que existieran no las tiene, y entonces no se comparan (contrato de Compras, 9.6). */
const LATER = new Set(["compras", "totalComprado", "deudaProveedores", "devueltoProveedores", "saldoAFavorProveedores", "negocios", "miembros"]);
/** Diferencias entre la huella de producción y la de la base restaurada; vacío si coinciden. */
export function compareFingerprints(expected, found) {
  const differences = Object.entries(LABELS).filter(([key]) => !(LATER.has(key) && expected && !(key in expected)))
    .filter(([key]) => expected?.[key] === undefined || expected[key] !== found[key])
    .map(([key, label]) => ({ label, expected: expected?.[key] ?? "(falta)", found: found[key] ?? "(falta)" }));
  const a = expected?.filas ?? {}, b = found.filas ?? {};
  for (const table of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort())
    if (a[table] !== b[table]) differences.push({ label: `Filas de la tabla ${table}`, expected: a[table] ?? "(no existe)", found: b[table] ?? "(no existe)" });
  return differences;
}
export const describe = fingerprint => Object.entries(LABELS).map(([key, label]) => `  ${label}: ${fingerprint[key] ?? "(ninguna)"}`).join("\n");
export const fingerprintOf = async (bin, conn) => JSON.parse(await query(bin, conn, FINGERPRINT_SQL));

/**
 * Abre en el servidor una transacción de SOLO LECTURA, toma la huella y deja la instantánea abierta para que pg_dump copie exactamente ese
 * mismo momento, aunque se siga vendiendo. `close` la termina.
 */
export async function openSnapshot(bin, conn, checkServer) {
  const child = spawn(path.join(bin, exe("psql")), PSQL, { env: pgEnv(conn), windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  let buffer = "", err = "", ended = false, waiting = null;
  const settle = () => {
    if (!waiting) return;
    const end = buffer.indexOf("\n"), { resolve, reject } = waiting;
    if (end >= 0) { const line = buffer.slice(0, end).replace(/\r$/, ""); buffer = buffer.slice(end + 1); waiting = null; resolve(line); }
    else if (ended) { waiting = null; reject(explain(err, conn, "CONSULTA")); }
  };
  const finish = () => { ended = true; settle(); };
  child.stdout.setEncoding("utf8").on("data", d => { buffer += d; settle(); });
  child.stderr.setEncoding("utf8").on("data", d => { err = (err + d).slice(-20000); });
  child.stdin.on("error", () => undefined); child.on("error", finish); child.on("close", finish);
  /** Cada consulta responde exactamente una línea. */
  const ask = sql => new Promise((resolve, reject) => { waiting = { resolve, reject }; child.stdin.write(`${sql};\n`); settle(); });
  const close = () => new Promise(resolve => {
    if (ended) return resolve();
    child.on("close", () => resolve()); child.stdin.end("ROLLBACK;\n"); setTimeout(() => child.kill(), 5000).unref();
  });
  try {
    const server = asMajor(await ask("SHOW server_version_num"));
    checkServer(server);
    const snapshot = await ask("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '120s'; SET LOCAL idle_in_transaction_session_timeout = 0; SELECT pg_export_snapshot()");
    return { server, snapshot, fingerprint: JSON.parse(await ask(FINGERPRINT_SQL)), close };
  } catch (error) { await close(); throw error; }
}
/** Solo el esquema `public`, sin dueños ni permisos: es todo lo que crea la app (docs/respaldo.md, «Qué incluye la copia»). */
export const dump = (bin, conn, snapshot, file) => run(bin, "pg_dump",
  ["--format=custom", "--schema=public", "--no-owner", "--no-privileges", "--no-password", "--lock-wait-timeout=60s", `--snapshot=${snapshot}`, `--file=${file}`], conn, "PG_DUMP");
export const contents = (bin, conn, file) => run(bin, "pg_restore", ["--list", file], conn, "COPIA_ILEGIBLE");
/**
 * Restaura en una base que ya existe, todo o nada. Se omiten la creación del propio `public`, que la base nueva ya tiene, y las políticas
 * RLS: nombran roles de Supabase (anon, authenticated) que no existen en otro servidor, y la API entra como dueña de las tablas.
 */
export async function restore(bin, conn, file) {
  const list = (await contents(bin, conn, file)).split(/\r?\n/), toc = path.join(os.tmpdir(), `vitrinaya-${process.pid}-${Date.now()}.list`);
  fs.writeFileSync(toc, list.filter(line => !/^\d+; \d+ \d+ (SCHEMA - public|COMMENT - SCHEMA public|POLICY) /.test(line)).join("\n"));
  try { await run(bin, "pg_restore", ["--no-owner", "--no-privileges", "--no-password", "--single-transaction", "--exit-on-error", `--use-list=${toc}`, `--dbname=${conn.database}`, file], conn, "RESTAURACION"); }
  finally { fs.rmSync(toc, { force: true }); }
  return { policies: list.filter(line => /^\d+; \d+ \d+ POLICY /.test(line)).length };
}

export async function sha256(file) { const hash = createHash("sha256"); for await (const chunk of fs.createReadStream(file)) hash.update(chunk); return hash.digest("hex"); }
/** La nota de una copia, comprobando que el archivo no cambió desde que se creó. */
export async function openCopy(file) {
  if (!fs.existsSync(file)) fail("SIN_COPIA", `No existe ${file}.`);
  let saved; try { saved = JSON.parse(fs.readFileSync(path.join(path.dirname(file), fingerprintName(path.basename(file))), "utf8")); }
  catch { fail("SIN_HUELLA", `Falta la huella de ${path.basename(file)} o no se puede leer: no se puede comprobar esa copia.`); }
  if (await sha256(file) !== saved.sha256) fail("COPIA_DANADA", `${path.basename(file)} cambió después de crearse: está dañada o alguien la modificó. Usa otra copia.`);
  return saved;
}

/**
 * T-3: repite el trabajo solo si se cortó la conexión (SIN_CONEXION): una espera por cada reintento. Un error de contraseña, de versión, de
 * espacio o de la copia misma no se arregla repitiendo, y sale a la primera. `work` limpia lo suyo antes de fallar.
 */
export async function withRetries(work, { waits = [30_000, 120_000], sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), notice = () => undefined } = {}) {
  for (let attempt = 1; ; attempt++) {
    try { return await work(attempt); }
    catch (error) {
      const wait = waits[attempt - 1];
      if (wait === undefined || !(error instanceof RespaldoError) || error.code !== "SIN_CONEXION") throw error;
      notice(attempt, wait); await sleep(wait);
    }
  }
}

// ---------- Registro ----------
export const megabytes = bytes => `${(bytes / 1024 / 1024).toLocaleString("es-CO", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;
/** Una línea por ejecución: hora de Bogotá, tarea, resultado, tamaño y duración. Nunca servidores, usuarios ni datos. */
export function logLine(folder, parts) {
  const { day, time } = bogotaParts(new Date());
  fs.appendFileSync(path.join(folder, "registro.txt"), `${[`${day} ${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4)}`, ...parts].join(" | ")}\r\n`);
}
/** Ejecuta una tarea, registra cómo terminó (si ya se conoce la carpeta) y deja el código de salida. */
export async function task(name, work) {
  const started = Date.now(), context = { folder: null }, seconds = () => `${Math.round((Date.now() - started) / 1000)} s`;
  const log = parts => { try { if (context.folder) logLine(context.folder, [name, ...parts, seconds()]); } catch { console.error("No se pudo escribir registro.txt."); } };
  try { log(["OK", ...(await work(context) ?? [])]); }
  catch (error) {
    const known = error instanceof RespaldoError;
    console.error(`\nFALLÓ (${known ? error.code : "INESPERADO"}): ${known ? error.message : `error inesperado (${error?.code ?? error?.name}).`}`);
    log([`FALLO ${known ? error.code : "INESPERADO"}`]);
    process.exitCode = 1;
  }
}
