// Copia de seguridad de producción, solo de lectura, con su huella del mismo instante (docs/respaldo.md).
import fs from "node:fs";
import path from "node:path";
import { args, checkDumpVersion, contents, copyName, describe, dump, fail, fingerprintName, findPgBin, megabytes, openSnapshot, pgDumpMajor, productionOf, readConfig, rotate, sha256, task, withRetries } from "./comun.mjs";

await task("respaldar", async context => {
  const { folder, ...config } = readConfig(args(process.argv.slice(2), ["config"]).config), at = name => path.join(folder, name);
  fs.mkdirSync(folder, { recursive: true }); context.folder = folder;
  const conn = productionOf(config), bin = findPgBin(config.pgBin), client = pgDumpMajor(bin);
  // Restos de una copia que se cortó (el equipo se apagó). Una copia que sigue en curso no dura un día.
  for (const name of fs.readdirSync(folder)) if (/^vitrinaya-.*\.dump\.parcial$/.test(name) && Date.now() - fs.statSync(at(name)).mtimeMs > 86_400_000) fs.rmSync(at(name));
  // El pooler de Supabase puede cortar la conexión a mitad: hasta 3 intentos, cada uno con su instantánea, su huella y su archivo.
  // RESPALDO_ESPERAS (milisegundos, separados por comas) solo la usan las pruebas, para no esperar de verdad.
  const waits = process.env.RESPALDO_ESPERAS?.split(",").map(Number);
  return withRetries(attempt => copyOnce(attempt), { ...(waits ? { waits } : {}), notice: (attempt, wait) => console.log(`Se cortó la conexión (intento ${attempt} de 3). Se borró la copia incompleta. Nuevo intento en ${wait / 1000} segundos…`) });

  async function copyOnce(attempt) {
    console.log("Conectando…");
    const session = await openSnapshot(bin, conn, server => checkDumpVersion(client, server));
    const name = copyName(new Date()), partial = at(`${name}.parcial`);
    try {
      console.log(`PostgreSQL ${session.server}, pg_dump ${client}. Copiando…`);
      await dump(bin, conn, session.snapshot, partial);
      if (!/ TABLE DATA public _prisma_migrations /.test(await contents(bin, conn, partial))) fail("COPIA_ILEGIBLE", "La copia no tiene las tablas de la app. No se guardó.");
      const { size } = fs.statSync(partial), note = { creada: new Date().toISOString(), bytes: size, sha256: await sha256(partial), servidor: session.server, pgDump: client, huella: session.fingerprint };
      // Primero la copia y después su huella: sin huella no cuenta como terminada.
      fs.renameSync(partial, at(name)); fs.writeFileSync(at(fingerprintName(name)), `${JSON.stringify(note, null, 2)}\n`);
      // Se rota solo después de una copia buena: si fallan varias seguidas, las anteriores siguen ahí.
      const { daily, weekly, remove } = rotate(fs.readdirSync(folder));
      for (const old of remove) { fs.rmSync(at(old), { force: true }); fs.rmSync(at(fingerprintName(old)), { force: true }); }
      console.log(`Copia lista: ${at(name)} (${megabytes(size)})\nHuella de producción en ese momento:\n${describe(session.fingerprint)}\nSe conservan ${daily.length} diarias y ${weekly.length} semanales. Copias antiguas borradas: ${remove.length}.`);
      return [megabytes(size), ...(attempt > 1 ? [`intento ${attempt}`] : [])];
    } finally { await session.close(); fs.rmSync(partial, { force: true }); }
  }
});
