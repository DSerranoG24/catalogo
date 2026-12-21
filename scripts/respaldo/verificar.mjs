// Restaura la última copia en una base local aparte y compara su huella con la de producción (docs/respaldo.md).
import fs from "node:fs";
import path from "node:path";
import { args, checkConnection, compareFingerprints, copyDate, describe, fail, fingerprintOf, findPgBin, isLocal, listCopies, megabytes, openCopy, query, readConfig, restore, serverMajor, task } from "./comun.mjs";

const MAX_AGE_HOURS = 48;
await task("verificar", async context => {
  const { folder, restoreDb, ...config } = readConfig(args(process.argv.slice(2), ["config"]).config);
  if (!fs.existsSync(folder)) fail("SIN_COPIA", `No existe ${folder}. Ejecuta respaldar primero.`);
  context.folder = folder;
  const local = checkConnection(config.local, "tu PostgreSQL local");
  // Aquí se borra y se crea una base: solo en este computador y solo con ese nombre (readConfig).
  if (!isLocal(local.host)) fail("SOLO_LOCAL", "La verificación solo se hace en el PostgreSQL de este computador (127.0.0.1).");
  const [name] = listCopies(folder);
  if (!name) fail("SIN_COPIA", `No hay copias terminadas en ${folder}. Ejecuta respaldar primero.`);
  const file = path.join(folder, name), saved = await openCopy(file), bin = findPgBin(config.pgBin), target = { ...local, database: restoreDb };
  const server = await serverMajor(bin, local);
  if (server < saved.servidor) fail("VERSION_LOCAL", `Tu PostgreSQL local es de la versión ${server} y la copia viene de PostgreSQL ${saved.servidor}. Instala la versión ${saved.servidor} o posterior (docs/respaldo.md, paso 1).`);
  console.log(`Restaurando ${name} (${megabytes(saved.bytes)}) en la base local ${restoreDb}…`);
  await query(bin, local, `DROP DATABASE IF EXISTS "${restoreDb}" WITH (FORCE)`);
  // Mayúsculas y tildes como en producción: con la configuración regional de Windows, «Ñ» podría compararse distinto.
  await query(bin, local, `CREATE DATABASE "${restoreDb}" TEMPLATE template0 ENCODING 'UTF8'${server >= 17 ? " LOCALE_PROVIDER builtin BUILTIN_LOCALE 'C.UTF-8' LOCALE 'C'" : ""}`);
  const { policies } = await restore(bin, target, file), found = await fingerprintOf(bin, target), differences = compareFingerprints(saved.huella, found);
  if (differences.length) fail("HUELLA_DISTINTA", `La copia NO coincide con producción:\n${differences.map(d => `  ${d.label}: en producción ${d.expected}, en la copia ${d.found}`).join("\n")}\nNo cuentes con esta copia. Ejecuta respaldar otra vez y verifica de nuevo.`);
  console.log(`\nLA COPIA SIRVE: se restauró y coincide con producción en el momento de la copia.\n${describe(found)}\n  Tablas con el mismo número de filas: ${Object.keys(found.filas).length}${policies ? `\n  Políticas RLS omitidas: ${policies} (la API no las usa)` : ""}`);
  const hours = Math.floor((Date.now() - copyDate(name).getTime()) / 3_600_000);
  if (hours > MAX_AGE_HOURS) fail("COPIA_VIEJA", `La copia sirve, pero tiene ${Math.floor(hours / 24)} días: la copia diaria no está funcionando. Mira registro.txt en ${folder}.`);
  return [megabytes(saved.bytes)];
});
