import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { createMigratedSchema } from "./local-migrated-schema";
import { json } from "./privacy-fixture";

/**
 * I-12 (docs/inventory-v2-contract.md, 9.21; runbook docs/despliegue-i-12.md): the migration of the archived variants on real PostgreSQL, over
 * variants, movements, sales and orders that already existed: the preflight before and after, nothing of what was there changes, every variant
 * stays active, the rule keeps date and author together, and a second deploy does nothing.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-i-12-migration-postgres.js. Never production.
 */
async function main() {
  const MIGRATION = "20261219100000_inventory_item_archive";
  const LATER = (await readdir(path.resolve("prisma/migrations"))).filter(name => /^\d/.test(name) && name > MIGRATION).sort();
  const { db, close, release } = await createMigratedSchema("i_twelve", { holdBack: [MIGRATION, ...LATER] });
  const passed: string[] = [];
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const preflightText = await readFile(path.resolve("../docs/sql/verify-i-12-preflight.sql"), "utf8");
    let migrated = false; // Query 5 reads the new columns: only after the migration.
    const preflight = async () => {
      const sql = preflightText.split(/\r?\n/).filter(line => !line.startsWith("--")).join("\n"), out: any[][] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
      for (const statement of sql.split(";").map(text => text.trim()).filter(text => text.startsWith("SELECT"))) out.push(!migrated && statement.includes("sin_autor_o_fecha") ? [] : json(await db.$queryRawUnsafe(statement)));
      return out;
    };
    // What the published API (F4-6) leaves: a reference with two variants, an initial entry and a delivered sale of one of them. In SQL: the Prisma
    // client of this branch already knows the new columns.
    const [owner, product, item, other, sale, line] = Array.from({ length: 6 }, () => randomUUID());
    await db.$transaction([
      db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${owner}, ${`${owner}@catalogo-test.invalid`}, now())`,
      db.$executeRaw`INSERT INTO inventory_products (id, "ownerId", name, "updatedAt") VALUES (${product}, ${owner}, 'Forro', now())`,
      db.$executeRaw`INSERT INTO inventory_items (id, "userId", "productId", name, sku, stock, "updatedAt") VALUES (${item}, ${owner}, ${product}, 'Forro · Rojo', 'F-RO', 0, now())`,
      db.$executeRaw`INSERT INTO inventory_items (id, "userId", "productId", name, sku, stock, "updatedAt") VALUES (${other}, ${owner}, ${product}, 'Forro · Azul', 'F-AZ', 0, now())`,
      db.$executeRaw`UPDATE inventory_items SET stock = 3 WHERE id = ${item}`,
      db.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "actorUserId", origin) VALUES (${randomUUID()}, ${item}, ${randomUUID()}, 'IN', 3, 0, 3, 3, 'Alta inicial', ${owner}, 'MANUAL')`,
      db.$executeRaw`INSERT INTO "Sale" (id, "userId", status, version, subtotal, "discountTotal", total, "paymentMode", "updatedAt") VALUES (${sale}, ${owner}, 'DRAFT', 1, 1000, 0, 1000, 'LEGACY', now())`,
      db.$executeRaw`INSERT INTO "SaleLine" (id, "saleId", "inventoryItemId", quantity, "itemName", sku, "unitPrice", "unitCost", "unitDiscount", "lineTotal", "commercialTermsVersion") VALUES (${line}, ${sale}, ${item}, 1, 'Forro · Rojo', 'F-RO', 1000, 400, 0, 1000, 1)`,
    ]);
    const digest = async () => (await db.$queryRaw<{ rows: string }[]>`SELECT concat((SELECT string_agg((to_jsonb(i) - 'archivedAt' - 'archivedById' - 'updatedAt')::text, ',' ORDER BY id) FROM inventory_items i),
      (SELECT string_agg(to_jsonb(m)::text, ',' ORDER BY id) FROM inventory_movements m), (SELECT string_agg(to_jsonb(l)::text, ',' ORDER BY id) FROM "SaleLine" l)) AS rows`)[0]!.rows;
    const before = await preflight(), rowsBefore = await digest();
    await check("Preflight before: no object of I-12, F4-6 applied and no I-12", async () => {
      assert.equal(before.length, 5); assert.deepEqual(before[0], []);
      assert.deepEqual(before[1]!.map(row => [row.variantes, row.disponibles, row.movimientos, row.lineas_de_venta]), [["2", "3", "1", "1"]]);
      assert.deepEqual(before[2]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261218100000_service_products_colleague", true, false]]);
    });
    assert.equal((await release([MIGRATION])).status, 0, "the I-12 migration applies"); migrated = true;
    await check("Preflight after: 2 columns and 1 rule, the same figures and rows, every variant active; a second deploy does nothing", async () => {
      const after = await preflight();
      assert.deepEqual(after[0]!.map(row => [row.tipo, row.nombre]), [["columna", "inventory_items.archivedAt"], ["columna", "inventory_items.archivedById"], ["regla", "inventory_items_archived_check"]]);
      assert.deepEqual(after[1], before[1]); assert.equal(await digest(), rowsBefore);
      assert.deepEqual(after[2]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261218100000_service_products_colleague", true, false], [MIGRATION, true, false]]);
      assert.deepEqual(after[4], [{ archivadas: "0", sin_autor_o_fecha: "0" }]); assert.equal((await release([])).status, 0);
    });
    assert.equal((await release(LATER)).status, 0, "the later migrations apply");
    await check("The rule: archived with its date and its author together, never one of them alone; reactivating clears both", async () => {
      await assert.rejects(db.$executeRaw`UPDATE inventory_items SET "archivedAt" = now() WHERE id = ${other}`, /inventory_items_archived_check/);
      await assert.rejects(db.$executeRaw`UPDATE inventory_items SET "archivedById" = ${owner} WHERE id = ${other}`, /inventory_items_archived_check/);
      await db.$executeRaw`UPDATE inventory_items SET "archivedAt" = now(), "archivedById" = ${owner} WHERE id = ${other}`;
      await db.$executeRaw`UPDATE inventory_items SET "archivedAt" = NULL, "archivedById" = NULL WHERE id = ${other}`;
      assert.equal(await db.inventoryItem.count({ where: { userId: owner, archivedAt: null } }), 2);
    });
    for (const name of passed) console.log(`PASS ${name}`);
    console.log(`${passed.length} passed, 0 failed`);
  } finally { await close(); }
}
main().catch(error => { console.error(error instanceof Error ? (error.stack ?? error.message).replace(/\w+:\/\/\S+/g, "[url]").slice(0, 2500) : "ERROR"); process.exitCode = 1; });
