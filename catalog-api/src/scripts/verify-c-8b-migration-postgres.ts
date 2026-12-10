import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { inventoryTestTarget } from "./local-migrated-schema";

// Rehearsal of Catálogo C-8b, despliegue 2 (migration 20261210200000_drop_legacy_catalog, docs/despliegue-c-8b.md 5) on a local
// throwaway PostgreSQL: every earlier migration; stores, banners, 2,000 orders with 10,000 lines (none of an old product); the read-only
// preflight of the runbook before and after. With a row in an old table, or an order line that names an old product, the migration is
// refused whole (nothing dropped, the guard unchanged) and `migrate resolve --rolled-back` lets it run again once the row is gone. Then it
// applies: the old tables, the column, the enums and the old branches of the guard are gone; stores, orders and sales are identical; the
// guard of a closed account still refuses writes; no drift against schema.prisma; a second deploy has nothing to do. Never production.
// Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-c-8b-migration-postgres.js
const MIGRATION = "20261210200000_drop_legacy_catalog";
const schema = `c_8b_migration_${randomUUID().replaceAll("-", "")}`;
const results: string[] = [];
let stage = "INPUT_VALIDATION";
let database: PrismaClient | undefined;
let schemaCreated = false;
let folder: string | undefined;
const passed = (check: string) => { results.push(check); console.error(`PASS ${stage}`); };
async function rejects(work: () => Promise<unknown>, pattern: RegExp, label: string) {
  try { await work(); } catch (error) { assert.match(String(error), pattern, `${label}: ${String(error).split("\n").pop()?.slice(0, 200)}`); return; }
  assert.fail(`${label}: expected ${pattern}`);
}

async function main() {
  let input = "";
  for await (const chunk of process.stdin) { input += String(chunk); assert.ok(input.length <= 8192); }
  const target = await inventoryTestTarget(input); input = "";
  target.search = ""; target.searchParams.set("schema", schema); target.searchParams.set("connection_limit", "5");
  process.env.DATABASE_URL = target.toString(); process.env.NODE_ENV = "test";
  const db = database = new PrismaClient({ datasources: { db: { url: target.toString() } }, log: [] });
  const [identity] = await db.$queryRaw<{ db: string; address: string }[]>`SELECT current_database() AS db, host(inet_server_addr()) AS address`;
  assert.ok(identity?.db === "catalogo_test" && ["127.0.0.1", "::1"].includes(identity.address));
  await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`); schemaCreated = true;

  stage = "EARLIER_MIGRATIONS";
  const work = folder = await mkdtemp(path.join(tmpdir(), "c-8b-migration-"));
  await cp("prisma/schema.prisma", path.join(work, "schema.prisma"));
  const root = path.resolve("prisma/migrations");
  const names = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const index = names.indexOf(MIGRATION);
  assert.ok(index > 0, "C-8b is among the migrations"); // later ones (S-3) are applied before the drift check
  const copy = (name: string) => cp(path.join(root, name), path.join(work, "migrations", name), { recursive: true });
  for (const name of ["migration_lock.toml", ...names.slice(0, index)]) await copy(name);
  // Prisma's output may carry connection details: only its code is kept.
  const cli = (...args: string[]) => {
    const result = spawnSync(process.execPath, [createRequire(__filename).resolve("prisma/build/index.js"), ...args], { cwd: work, env: process.env, encoding: "utf8", timeout: 300000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    const text = `${result.stdout}${result.stderr}`;
    return { status: result.status, code: text.match(/\bP\d{4}\b/)?.[0] ?? "" };
  };
  const deploy = () => cli("migrate", "deploy", "--schema", path.join(work, "schema.prisma"));
  const applied = (attempt: ReturnType<typeof deploy>) => assert.equal(attempt.status, 0, `MIGRATION_DEPLOY_FAILED ${attempt.code}`);
  applied(deploy());
  passed(`${index} earlier migrations applied (I-8a included)`);

  stage = "SAMPLE_DATA";
  const [a, b] = [randomUUID(), randomUUID()];
  for (const user of [a, b]) await db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${user}, ${`${randomUUID()}@catalogo-test.invalid`}, now())`;
  const [storeA, storeB] = [randomUUID(), randomUUID()];
  for (const [id, owner] of [[storeA, a], [storeB, b]] as const)
    await db.$executeRaw`INSERT INTO catalogs (id, "userId", name, slug, "publicId", "updatedAt") VALUES (${id}, ${owner}, 'Tienda', ${`tienda-${id.slice(0, 8)}`}, ${randomUUID()}, now())`;
  await db.$executeRaw`INSERT INTO catalog_banners (id, "catalogId", "imagePath", title, "linkType", "linkValue", position) VALUES (${randomUUID()}, ${storeA}, ${`${a}/banners/1.png`}, 'Ofertas', 'EXTERNAL', 'https://example.invalid', 0)`;
  await db.$executeRawUnsafe(`INSERT INTO orders (id, "catalogId", "customerName", "customerPhone", total, "updatedAt")
    SELECT 'order-' || g, CASE WHEN g % 2 = 0 THEN '${storeA}' ELSE '${storeB}' END, 'Cliente ' || g, '300' || lpad(g::text, 7, '0'), 50000, now() FROM generate_series(1, 2000) g`);
  await db.$executeRawUnsafe(`INSERT INTO order_items (id, "orderId", "productName", quantity, "unitPrice", subtotal)
    SELECT 'line-' || g || '-' || l, 'order-' || g, 'Forro ' || l, 1, 10000, 10000 FROM generate_series(1, 2000) g, generate_series(1, 5) l`);
  passed("Sample data: 2 stores, a banner, 2,000 orders with 10,000 lines (none of an old product)");

  /** The rows that must not change, as text (order_items without the column that goes). */
  const tables: [string, string][] = [["catalogs", "to_jsonb(t)"], ["catalog_banners", "to_jsonb(t)"], ["orders", "to_jsonb(t)"], ["order_items", "to_jsonb(t) - 'productId'"], ['"Sale"', "to_jsonb(t)"]];
  const snapshot = async () => {
    const out: Record<string, string> = {};
    for (const [table, row] of tables) {
      const [found] = await db.$queryRawUnsafe<{ n: bigint; hash: string | null }[]>(`SELECT count(*) AS n, md5(string_agg(r, '' ORDER BY r)) AS hash FROM (SELECT (${row})::text AS r FROM ${table} t) x`);
      out[table] = `${found!.n}:${found!.hash}`;
    }
    return out;
  };
  const before = await snapshot();

  stage = "PREFLIGHT_BEFORE";
  // The runbook's read-only queries, one by one, from the file the owner pastes.
  const preflight = await readFile(path.resolve("../docs/sql/verify-c-8b-preflight.sql"), "utf8");
  const queries = preflight.split(/^-- \d+[a-z]?\. /m).slice(1).map(part => part.slice(part.indexOf("\n") + 1).replace(/ROLLBACK;\s*$/, "").trim()).filter(Boolean);
  assert.equal(queries.length, 7, "the preflight has its 7 queries");
  const run = async (sql: string) => db.$transaction(async tx => { await tx.$executeRawUnsafe(`SET TRANSACTION READ ONLY`); await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`); return tx.$queryRawUnsafe<Record<string, unknown>[]>(sql); });
  const answers = async () => { const out: unknown[] = []; for (const sql of queries) { try { out.push(await run(sql)); } catch (error) { out.push(`ERROR ${String(error).includes("does not exist") ? "UNDEFINED" : "OTHER"}`); } } return JSON.parse(JSON.stringify(out, (_key, value) => typeof value === "bigint" ? Number(value) : value)) as unknown[]; };
  const OLD_OBJECTS = [{ tipo: "columna", nombre: "order_items.productId" }, { tipo: "tabla", nombre: "InventoryPublication" }, { tipo: "tabla", nombre: "categories" }, { tipo: "tabla", nombre: "product_images" },
    { tipo: "tabla", nombre: "product_reviews" }, { tipo: "tabla", nombre: "products" }, { tipo: "tipo", nombre: "InventoryPublicationStatus" }, { tipo: "tipo", nombre: "ReviewStatus" }];
  const sorted = (rows: unknown) => [...(rows as { tipo: string; nombre: string }[])].sort((x, y) => `${x.tipo}${x.nombre}`.localeCompare(`${y.tipo}${y.nombre}`));
  const pre = await answers();
  assert.deepEqual(sorted(pre[0]), sorted(OLD_OBJECTS), "1: the 8 old objects");
  assert.deepEqual(pre[1], [{ products: 0, product_images: 0, product_reviews: 0, categories: 0, publicaciones: 0 }], "2: empty");
  assert.deepEqual(pre[2], [{ lineas_con_producto_antiguo: 0 }], "3: no line of an old product");
  assert.deepEqual(pre[3], [{ menciona_tablas_antiguas: true, triggers: 8 }], "4: the guard of before");
  assert.deepEqual(pre[4], [{ migration_name: "20261210100000_inventory_product_images", aplicada: true, revertida: false }], "5: I-8a applied, C-8b not yet");
  const footprint = pre[5];
  assert.deepEqual(footprint, [{ catalogos: 2, banners: 1, pedidos: 2000, lineas_de_pedido: 10000, subtotal_lineas: 100000000, ventas: 0, variantes: 0 }], "6: the footprint");
  passed("Preflight before: the 8 old objects, all empty, no line of an old product, the guard with 8 triggers, I-8a applied");

  stage = "REFUSED_WITH_ROWS";
  await copy(MIGRATION);
  // Prisma's output does not carry the reason (the RAISE leaves its session in an aborted transaction: «current transaction is
  // aborted»), nor its log column. The runbook reads it in queries 2 and 3 of the preflight, as this does.
  const refusedWith = async (label: string, fill: () => Promise<void>, clean: () => Promise<void>, expected: [unknown, unknown]) => {
    await fill();
    const attempt = deploy();
    assert.notEqual(attempt.status, 0, `${label}: refused`);
    const now = await answers();
    assert.deepEqual([sorted(now[0]), now[3]], [sorted(OLD_OBJECTS), [{ menciona_tablas_antiguas: true, triggers: 8 }]], `${label}: nothing dropped, the guard unchanged`);
    assert.deepEqual([now[1], now[2]], expected, `${label}: queries 2 and 3 show what is not empty`);
    assert.deepEqual(await snapshot().then(rows => rows.catalogs), before.catalogs);
    const again = deploy();
    assert.deepEqual([again.status === 0, again.code], [false, "P3009"], `${label}: without resolve, Prisma refuses to go on (P3009)`);
    assert.equal(cli("migrate", "resolve", "--rolled-back", MIGRATION, "--schema", path.join(work, "schema.prisma")).status, 0, `${label}: resolve --rolled-back`);
    await clean();
  };
  const category = randomUUID(), product = randomUUID();
  await refusedWith("a category", () => db.$executeRaw`INSERT INTO categories (id, "catalogId", name, slug, "updatedAt") VALUES (${category}, ${storeA}, 'Forros', 'forros', now())`.then(() => undefined),
    () => db.$executeRaw`DELETE FROM categories WHERE id = ${category}`.then(() => undefined),
    [[{ products: 0, product_images: 0, product_reviews: 0, categories: 1, publicaciones: 0 }], [{ lineas_con_producto_antiguo: 0 }]]);
  await refusedWith("a product with a photo, a review and an order line", async () => {
    await db.$executeRaw`INSERT INTO products (id, "catalogId", name, slug, price, stock, "updatedAt") VALUES (${product}, ${storeA}, 'Forro', 'forro', 100, 1, now())`;
    await db.$executeRaw`INSERT INTO product_images (id, "productId", url) VALUES (${randomUUID()}, ${product}, 'x.png')`;
    await db.$executeRaw`INSERT INTO product_reviews (id, "productId", rating, comment, "updatedAt") VALUES (${randomUUID()}, ${product}, 5, 'Muy buen forro, llegó a tiempo.', now())`;
    await db.$executeRaw`UPDATE order_items SET "productId" = ${product} WHERE id = 'line-2-1'`;
  }, async () => {
    await db.$executeRaw`UPDATE order_items SET "productId" = NULL WHERE id = 'line-2-1'`;
    await db.$executeRaw`DELETE FROM products WHERE id = ${product}`; // its photo and review go in cascade
  }, [[{ products: 1, product_images: 1, product_reviews: 1, categories: 0, publicaciones: 0 }], [{ lineas_con_producto_antiguo: 1 }]]);
  passed("With a row in an old table, or an order line of an old product, the migration is refused whole; queries 2 and 3 show the rows; nothing is dropped; without resolve Prisma stops (P3009); resolve --rolled-back lets it run again");

  stage = "MIGRATION";
  const started = Date.now();
  applied(deploy());
  const seconds = (Date.now() - started) / 1000;
  passed(`Migration applied in ${seconds.toFixed(1)} s over 10,000 order lines (Prisma process included)`);

  stage = "PREFLIGHT_AFTER";
  const post = await answers();
  assert.deepEqual(post[0], [], "1: no old object");
  assert.deepEqual([post[1], post[2]], ["ERROR UNDEFINED", "ERROR UNDEFINED"], "2 and 3: they no longer exist");
  assert.deepEqual(post[3], [{ menciona_tablas_antiguas: false, triggers: 4 }], "4: the guard without the old tables, on 4 tables");
  assert.deepEqual(post[4], [{ migration_name: "20261210100000_inventory_product_images", aplicada: true, revertida: false },
    { migration_name: MIGRATION, aplicada: false, revertida: true }, { migration_name: MIGRATION, aplicada: false, revertida: true }, { migration_name: MIGRATION, aplicada: true, revertida: false }],
  "5: I-8a applied; C-8b refused twice (rolled back) and then applied");
  assert.deepEqual(post[5], footprint, "6: the same footprint");
  assert.deepEqual(await snapshot(), before, "every store, banner, order and line identical (lines without productId)");
  passed("Preflight after: no old object, 2 and 3 error as expected, the guard on catalogs, orders, banners and lines; the same footprint and the same rows");

  stage = "GUARD_OF_A_CLOSED_ACCOUNT";
  await db.$executeRaw`INSERT INTO account_closure_jobs (id, "userId", "catalogIds", "pendingPaths", "scanQueue", "updatedAt") VALUES (${randomUUID()}, ${b}, ARRAY[${storeB}]::text[], '{}', '{}', now())`;
  await rejects(() => db.$executeRaw`UPDATE orders SET "customerName" = 'Otro' WHERE id = 'order-1'`, /ACCOUNT_CLOSED/, "an order of a closed account");
  await rejects(() => db.$executeRaw`UPDATE order_items SET quantity = 2 WHERE id = 'line-1-1'`, /ACCOUNT_CLOSED/, "a line of a closed account");
  await rejects(() => db.$executeRaw`UPDATE catalogs SET name = 'Otra' WHERE id = ${storeB}`, /ACCOUNT_CLOSED/, "the store of a closed account");
  await db.$executeRaw`UPDATE orders SET "customerName" = 'Otro' WHERE id = 'order-2'`;
  await db.$executeRaw`UPDATE catalog_banners SET title = 'Nuevas' WHERE "catalogId" = ${storeA}`;
  passed("The guard of a closed account still refuses writes on its store, orders and lines; an open account writes");

  stage = "NO_DRIFT";
  // schema.prisma is the current one: the migrations after C-8b (S-3) go in first, so the comparison is against all of them.
  for (const name of names.slice(index + 1)) await copy(name);
  applied(deploy());
  const drift = cli("migrate", "diff", "--from-url", target.toString(), "--to-schema-datamodel", path.join(work, "schema.prisma"), "--script", "--exit-code");
  assert.equal(drift.status, 0, `DRIFT ${drift.code}`);
  applied(deploy());
  passed(`No drift between the database and schema.prisma (without the old models), with the ${names.length - index - 1} later migrations applied; a second deploy has nothing to do`);

  console.log(JSON.stringify({ success: true, migration: MIGRATION, seconds, results }, null, 2));
}

main().catch(error => {
  console.log(JSON.stringify({ success: false, stage, error: String(error).replace(/\w+:\/\/\S+/g, "[url]").split("\n").filter(Boolean).slice(0, 8).join(" ").slice(0, 900) }, null, 2));
  process.exitCode = 1;
}).finally(async () => {
  try { if (database && schemaCreated) await database.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`); } catch { /* the schema is dropped on the next run */ }
  await database?.$disconnect();
  if (folder) await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
