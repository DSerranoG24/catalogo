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

// Rehearsal of Inventario I-8a (migration 20261210100000_inventory_product_images, docs/inventory-v2-contract.md 9.12) on a local
// throwaway PostgreSQL: every earlier migration; references with and without a main photo (as the published API wrote it, a photo of a
// variant), a sale, movements and prices; the read-only preflight of the runbook before and after; the migration. Then: each reference
// with primaryImageId has one general main photo with the same file and the variant keeps its own; a second main photo and a ninth photo
// are refused; sales, stock, prices and variant photos are identical. Never production.
// Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-i-8a-migration-postgres.js
const MIGRATION = "20261210100000_inventory_product_images";
const schema = `i_8a_migration_${randomUUID().replaceAll("-", "")}`;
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
  const work = folder = await mkdtemp(path.join(tmpdir(), "i-8a-migration-"));
  await cp("prisma/schema.prisma", path.join(work, "schema.prisma"));
  const root = path.resolve("prisma/migrations");
  const names = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const index = names.indexOf(MIGRATION);
  assert.ok(index > 0, "I-8a is among the migrations"); // C-8b comes after it and is not needed here
  const copy = (name: string) => cp(path.join(root, name), path.join(work, "migrations", name), { recursive: true });
  for (const name of ["migration_lock.toml", ...names.slice(0, index)]) await copy(name);
  // Prisma's output may carry connection details: only its code is reported.
  const cli = (...args: string[]) => {
    const result = spawnSync(process.execPath, [createRequire(__filename).resolve("prisma/build/index.js"), ...args], { cwd: work, env: process.env, encoding: "utf8", timeout: 300000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    return { status: result.status, code: `${result.stdout}${result.stderr}`.match(/\bP\d{4}\b/)?.[0] ?? "" };
  };
  const deploy = () => cli("migrate", "deploy", "--schema", path.join(work, "schema.prisma"));
  const applied = (attempt: ReturnType<typeof deploy>) => assert.equal(attempt.status, 0, `MIGRATION_DEPLOY_FAILED ${attempt.code}`);
  applied(deploy());
  passed(`${index} earlier migrations applied (C-7b included)`);

  stage = "SAMPLE_DATA";
  const [a, b] = [randomUUID(), randomUUID()];
  for (const id of [a, b]) await db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${id}, ${`${id}@example.invalid`}, now())`;
  // The trigger of I-1 creates the reference of each item, with the item's id. 2,000 references of A, one of B.
  await db.$executeRaw`INSERT INTO inventory_items (id, "userId", name, sku, stock, "minimumStock", "updatedAt") SELECT 'a-' || g, ${a}, 'Forro ' || g, 'A-' || g, 5, 0, '2026-11-01' FROM generate_series(1, 2000) g`;
  await db.$executeRaw`INSERT INTO inventory_items (id, "userId", name, sku, stock, "minimumStock", "updatedAt") VALUES ('b-1', ${b}, 'Cable', 'B-1', 5, 0, '2026-11-01')`;
  await db.$executeRaw`INSERT INTO item_commercial_terms ("itemId", "userId", "unitSalePrice", "referenceUnitCost", version, "updatedAt") SELECT i.id, i."userId", 45000, 20000, 2, '2026-11-04' FROM inventory_items i`;
  // Photos as the published API writes them: under the item's folder, one main per item.
  await db.$executeRaw`INSERT INTO "InventoryItemImage" (id, "inventoryItemId", "storagePath", alt, position, "isPrimary", "updatedAt")
    SELECT 'img-' || i.id, i.id, i."userId" || '/inventory/' || i.id || '/' || md5(i.id) || '.webp', CASE WHEN i.id = 'a-1' THEN repeat('x', 300) ELSE 'Foto ' || i.id END, 0, true, '2026-11-05'
      FROM inventory_items i WHERE i.id <> 'a-2000'`;
  // 1,500 of A and the one of B have a main photo (PATCH primaryImageId of I-8b, or the old panel); the others do not.
  await db.$executeRaw`UPDATE inventory_products SET "primaryImageId" = 'img-' || id, version = version + 1, "updatedAt" = '2026-11-06' WHERE id IN (SELECT 'a-' || g FROM generate_series(1, 1500) g) OR id = 'b-1'`;
  await db.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "createdAt") VALUES (${randomUUID()}, 'a-3', ${randomUUID()}, 'IN', 5, 0, 5, 5, 'Alta', '2026-11-01')`;
  const saleId = randomUUID();
  await db.$executeRaw`INSERT INTO "Sale" (id, "userId", status, version, subtotal, "discountTotal", total, "updatedAt") VALUES (${saleId}, ${a}, 'DRAFT', 2, 90000, 0, 90000, '2026-11-07')`;
  await db.$executeRaw`INSERT INTO "SaleLine" (id, "saleId", "inventoryItemId", quantity, "itemName", sku, "unitPrice", "unitCost", "unitDiscount", "lineTotal", "commercialTermsVersion") VALUES
    (${randomUUID()}, ${saleId}, 'a-1', 2, 'Forro 1', 'A-1', 45000, 20000, 0, 90000, 2)`;
  passed("Sample data: 2,001 references, 2,000 photos of variants (one with an alt of 300 characters), 1,501 references with primaryImageId, prices, a movement and a sale");

  /** Every row of the tables that must not change, as text. */
  const tables = ["inventory_products", "inventory_items", '"InventoryItemImage"', "item_commercial_terms", "inventory_movements", '"Sale"', '"SaleLine"'];
  const snapshot = async () => {
    const out: Record<string, string> = {};
    for (const table of tables) {
      const [row] = await db.$queryRawUnsafe<{ n: bigint; hash: string }[]>(`SELECT count(*) AS n, md5(string_agg(r, '' ORDER BY r)) AS hash FROM (SELECT to_jsonb(t)::text AS r FROM ${table} t) x`);
      out[table] = `${row!.n}:${row!.hash}`;
    }
    return out;
  };
  const before = await snapshot();

  stage = "PREFLIGHT_BEFORE";
  // The runbook's read-only queries, one by one, from the file the owner pastes.
  const preflight = (await readFile(path.resolve("../docs/sql/verify-i-8a-preflight.sql"), "utf8"));
  const queries = preflight.split(/^-- \d+[a-z]?\. /m).slice(1).map(part => part.slice(part.indexOf("\n") + 1).replace(/^--\s?(?=SELECT)/gm, "").replace(/ROLLBACK;\s*$/, "").trim()).filter(Boolean);
  assert.ok(queries.length >= 5, "the preflight has its queries");
  const run = async (sql: string) => db.$transaction(async tx => { await tx.$executeRawUnsafe(`SET TRANSACTION READ ONLY`); await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`); return tx.$queryRawUnsafe<Record<string, unknown>[]>(sql); });
  const answers = async () => { const out: unknown[] = []; for (const sql of queries) { try { out.push(await run(sql)); } catch (error) { out.push(`ERROR ${String(error).includes("does not exist") ? "UNDEFINED" : "OTHER"}`); } } return JSON.parse(JSON.stringify(out, (_key, value) => typeof value === "bigint" ? Number(value) : value)) as unknown[]; };
  const pre = await answers();
  assert.deepEqual(pre[0], [], "1: the new table, its index, function and trigger do not exist");
  assert.deepEqual([pre[2], pre[3]], ["ERROR UNDEFINED", "ERROR UNDEFINED"], "3 and 3b: the table does not exist yet");
  assert.deepEqual(pre[1], [{ referencias: 2001, con_foto_principal: 1501, foto_de_otra_cuenta: 0, alt_largo: 1 }], "2: references to copy");
  passed("Preflight before: nothing of I-8a exists; 1,501 references to copy, none with a photo of another account, one alt to cut");

  stage = "MIGRATION";
  await copy(MIGRATION);
  const started = Date.now();
  applied(deploy());
  const seconds = (Date.now() - started) / 1000;
  passed(`Migration applied in ${seconds.toFixed(1)} s (Prisma process included)`);

  stage = "COPY";
  const copies = await db.$queryRaw<{ productId: string; ownerId: string; storagePath: string; alt: string | null; position: number; isPrimary: boolean; source: string; sourceAlt: string | null }[]>`
    SELECT g."productId", g."ownerId", g."storagePath", g.alt, g.position, g."isPrimary", img."storagePath" AS source, img.alt AS "sourceAlt"
      FROM inventory_product_images g JOIN inventory_products p ON p.id = g."productId" JOIN "InventoryItemImage" img ON img.id = p."primaryImageId"`;
  assert.equal(copies.length, 1501);
  assert.equal(await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM inventory_product_images`.then(rows => Number(rows[0]!.n)), 1501, "one per reference with a main photo, none for the others");
  for (const row of copies) {
    assert.equal(row.storagePath, row.source, "the same file");
    assert.ok(row.isPrimary && row.position === 0);
    assert.equal(row.alt, row.sourceAlt === null ? null : row.sourceAlt.slice(0, 200));
  }
  assert.ok(copies.some(row => row.ownerId === b && row.productId === "b-1"), "each with the owner of its reference");
  assert.deepEqual(await snapshot(), before, "sales, stock, prices, movements, references and photos of variants are identical");
  passed("Copy: 1,501 general main photos with the file and alt of the variant's photo (alt cut to 200); the variants keep their photos; every other table is identical");

  stage = "RULES";
  const general = (product: string, extra: string, primary: boolean, position: number) =>
    db.$executeRaw`INSERT INTO inventory_product_images (id, "ownerId", "productId", "storagePath", position, "isPrimary", "updatedAt") VALUES (${randomUUID()}, ${product.startsWith("b") ? b : a}, ${product}, ${`${a}/inventory/products/${product}/${extra}.webp`}, ${position}, ${primary}, now())`;
  await rejects(() => general("a-1", "second", true, 1), /inventory_product_images_one_primary|23505/, "a second main photo");
  for (let position = 1; position < 8; position++) await general("a-1", `extra-${position}`, false, position);
  await rejects(() => general("a-1", "ninth", false, 7), /INVENTORY_PRODUCT_IMAGE_LIMIT/, "a ninth photo");
  await rejects(() => general("a-2", "far", false, 8), /inventory_product_images_position_check/, "position 8");
  await rejects(() => db.$executeRaw`INSERT INTO inventory_product_images (id, "ownerId", "productId", "storagePath", "updatedAt") VALUES (${randomUUID()}, ${b}, 'a-3', 'x', now())`, /inventory_product_images_productId_ownerId_fkey|23503/, "another owner's reference");
  await rejects(() => db.$executeRaw`INSERT INTO inventory_product_images (id, "ownerId", "productId", "storagePath", position, "updatedAt") SELECT ${randomUUID()}, "ownerId", "productId", "storagePath", 2, now() FROM inventory_product_images WHERE "productId" = 'a-2' AND "isPrimary"`,
    /inventory_product_images_productId_storagePath_key|23505/, "the same file twice in a reference");
  await rejects(() => db.$executeRaw`DELETE FROM inventory_products WHERE id = 'a-1'`, /23503|foreign key/, "a reference with general photos cannot be deleted");
  passed("Rules: a second main photo, a ninth photo, position 8, another owner's reference and the same file twice are refused; a reference with photos is not deleted");

  stage = "PREFLIGHT_AFTER";
  const post = await answers();
  assert.equal((post[0] as unknown[]).length, 5, "1 after: the table, its unique index of the main photo, the trigger and its function, and the limit check");
  assert.deepEqual(post[2], [{ fotos_generales: 1508, referencias_con_general: 1501, principales: 1501 }], "3 after: the copy and the 7 photos of the rehearsal's rules");
  assert.deepEqual(post[3], [{ principal_sin_copiar: 0 }], "3b after: every old main photo is a general photo");
  // The old API changes a main photo between the migration and the push: 3b counts it.
  await db.$executeRaw`UPDATE inventory_products SET "primaryImageId" = 'img-a-1501' WHERE id = 'a-1500'`;
  assert.deepEqual((await answers())[3], [{ principal_sin_copiar: 1 }], "3b: a main photo changed by the old API in the window");
  passed("Preflight after: the 5 objects of I-8a exist, the copy is counted (query 3) and 3b finds a main photo changed by the old API after the migration");

  console.log(JSON.stringify({ success: true, migration: MIGRATION, seconds, checks: results }, null, 2));
}

main().catch(error => {
  console.log(JSON.stringify({ success: false, stage, error: String(error).split("\n").slice(0, 3).join(" ").slice(0, 600) }, null, 2));
  process.exitCode = 1;
}).finally(async () => {
  try { if (schemaCreated) await database?.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`); } catch { /* the throwaway cluster is deleted anyway */ }
  await database?.$disconnect();
  if (folder) await rm(folder, { recursive: true, force: true });
});
