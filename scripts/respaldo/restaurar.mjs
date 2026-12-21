// EMERGENCIA: restaura una copia en una base NUEVA y vacía de otro proveedor (docs/respaldo.md, «Restaurar en otro proveedor»).
// El destino solo se lee de RESTAURAR_DATABASE_URL. Si ya tiene tablas, se detiene sin tocar nada.
import fs from "node:fs";
import path from "node:path";
import { args, compareFingerprints, connectionFromUrl, describe, fail, fingerprintOf, findPgBin, listCopies, openCopy, pgDumpMajor, query, readConfig, restore, serverMajor, task } from "./comun.mjs";

await task("restaurar", async context => {
  const given = args(process.argv.slice(2), ["config", "copia"]), { folder, pgBin } = readConfig(given.config);
  if (fs.existsSync(folder)) context.folder = folder;
  if (!process.env.RESTAURAR_DATABASE_URL) fail("SIN_DESTINO", "Falta RESTAURAR_DATABASE_URL con la conexión de la base nueva (docs/respaldo.md).");
  const target = connectionFromUrl(process.env.RESTAURAR_DATABASE_URL, "RESTAURAR_DATABASE_URL"), name = given.copia ?? (context.folder ? listCopies(folder)[0] : undefined);
  if (!name) fail("SIN_COPIA", `No hay copias terminadas en ${folder}.`);
  const file = path.resolve(folder, name), saved = await openCopy(file), bin = findPgBin(pgBin), client = pgDumpMajor(bin), server = await serverMajor(bin, target);
  if (server < saved.servidor) fail("VERSION_DESTINO", `El destino es PostgreSQL ${server} y la copia viene de PostgreSQL ${saved.servidor}. Crea la base nueva con la versión ${saved.servidor} o posterior.`);
  if (client < saved.pgDump) fail("VERSION_PG_DUMP", `La copia se hizo con pg_dump ${saved.pgDump} y aquí tienes la versión ${client}. Instala PostgreSQL ${saved.pgDump} o posterior.`);
  if (await query(bin, target, "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p', 'v', 'm', 'S')") !== "0")
    fail("DESTINO_CON_DATOS", `La base ${target.database} de ${target.host} ya tiene tablas. Solo se restaura en una base vacía. No se tocó nada.`);
  console.log(`Restaurando ${path.basename(file)} en ${target.host}, base ${target.database}…`);
  await restore(bin, target, file);
  const found = await fingerprintOf(bin, target), differences = compareFingerprints(saved.huella, found);
  if (differences.length) fail("HUELLA_DISTINTA", `La base nueva NO coincide con la copia:\n${differences.map(d => `  ${d.label}: esperado ${d.expected}, encontrado ${d.found}`).join("\n")}\nNo conectes la API a esa base.`);
  console.log(`\nBASE NUEVA LISTA: coincide con producción en el momento de la copia.\n${describe(found)}\nSigue con «Apuntar la API a la base nueva» en docs/respaldo.md.`);
});
