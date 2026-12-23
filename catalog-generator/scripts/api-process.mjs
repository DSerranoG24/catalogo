import path from "node:path";

/**
 * The arguments of `node` for the compiled API of the browser suites. Prisma Client looks for the .env of catalog-api by itself, whatever the folder of
 * the process is, and would add its variables: the guard of the API hides every .env file first. Checked by verify-no-env-file.mjs.
 */
export function apiProcessArgs(apiRoot, port) {
  const file = name => JSON.stringify(path.join(apiRoot, "dist", name));
  return ["-e", `require(${file("testing/local-database-guard.js")}).blockEnvFiles();const app=require(${file("app.js")}).default;app.listen(${port},'127.0.0.1',()=>console.log('API_READY'));`];
}
