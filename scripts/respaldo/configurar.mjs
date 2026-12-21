// Guarda la configuración de las copias, sin contraseñas, y dice qué líneas van en pgpass.conf (docs/respaldo.md, pasos 2 y 3).
import fs from "node:fs";
import path from "node:path";
import { args, checkConnection, defaultConfigPath, fail, findPgBin, insideRepository, pgDumpMajor, task } from "./comun.mjs";

await task("configurar", async () => {
  const given = args(process.argv.slice(2), ["carpeta", "servidor", "usuario", "puerto", "base", "local-puerto", "local-usuario", "pg-bin", "config"]);
  if (!given.carpeta || !given.servidor || !given.usuario) fail("ARGUMENTOS", "Faltan --carpeta, --servidor o --usuario. Hay un ejemplo en docs/respaldo.md, paso 2.");
  if (/[/@:\s]/.test(given.servidor)) fail("ARGUMENTOS", "--servidor es solo el nombre del servidor, sin «postgresql://», usuario ni contraseña. Si pegaste la URL completa, cambia la contraseña de la base: quedó en el historial de la terminal.");
  if (!path.isAbsolute(given.carpeta)) fail("ARGUMENTOS", "--carpeta debe ser una ruta completa, por ejemplo C:\\Respaldos\\vitrinaya.");
  if (insideRepository(given.carpeta)) fail("CARPETA_EN_GIT", "Esa carpeta está dentro de un repositorio de git. Las copias tienen datos de clientes: elige una carpeta fuera.");
  const produccion = checkConnection({ host: given.servidor, port: Number(given.puerto ?? 5432), user: given.usuario, database: given.base ?? "postgres" }, "producción");
  const local = checkConnection({ host: "127.0.0.1", port: Number(given["local-puerto"] ?? 5432), user: given["local-usuario"] ?? "postgres", database: "postgres" }, "tu PostgreSQL local");
  const bin = findPgBin(given["pg-bin"]), version = pgDumpMajor(bin), file = given.config ?? defaultConfigPath();
  fs.mkdirSync(given.carpeta, { recursive: true }); fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ carpeta: given.carpeta, ...(given["pg-bin"] ? { pgBin: bin } : {}), produccion, local }, null, 2)}\n`);
  const line = (conn, secret) => `${conn.host}:${conn.port}:*:${conn.user}:${secret}`;
  console.log(`Configuración guardada en ${file} (sin contraseñas).
Copias en: ${given.carpeta}
pg_dump ${version}, en ${bin}

Ahora pon estas dos líneas en ${path.join(process.env.APPDATA ?? "%APPDATA%", "postgresql", "pgpass.conf")}
y cambia cada CONTRASEÑA_… por la real. Si tiene «:» o «\\», escribe una «\\» delante de cada uno.

${line(produccion, "CONTRASEÑA_DE_SUPABASE")}
${line(local, "CONTRASEÑA_DE_TU_POSTGRES_LOCAL")}`);
});
