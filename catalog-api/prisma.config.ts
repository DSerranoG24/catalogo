import { defineConfig } from "prisma/config";

// Ningún comando de Prisma carga un archivo .env (el del dueño apunta a producción): DATABASE_URL se pone a mano en la
// terminal y se borra al terminar (docs/migrations.md). Con este archivo presente, la CLI tampoco busca .env por su cuenta.
if (!process.env.DATABASE_URL) {
  const command = process.argv[2];
  if (["migrate", "db", "studio"].includes(command)) {
    throw new Error('Falta DATABASE_URL. Prisma no lee .env: ponla en esta terminal con $env:DATABASE_URL = "..." y bórrala al terminar con Remove-Item Env:DATABASE_URL (docs/migrations.md).');
  }
  // Estos solo leen el esquema, pero `validate` exige que la variable exista: reciben una URL local que no conecta.
  if (["generate", "validate", "format"].includes(command)) {
    process.env.DATABASE_URL = "postgresql://sin-conexion@127.0.0.1:1/sin_conexion";
  }
}

export default defineConfig({
  schema: "prisma/schema.prisma",

  migrations: {
    path: "prisma/migrations",
  },
});
