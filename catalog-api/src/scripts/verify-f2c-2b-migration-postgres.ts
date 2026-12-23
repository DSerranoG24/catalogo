import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { createMigratedSchema } from "./local-migrated-schema";
import { json } from "./privacy-fixture";

/**
 * F2c-2b (docs/purchases-contract.md, 20; runbook docs/despliegue-f2c-2b.md): the migration of the cost before and after an entry, over what
 * the published API (F2c-5) leaves: the preflight before and after, nothing of what was there changes, and the new rule with its invalid cases.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-f2c-2b-migration-postgres.js. Never production.
 */
async function main() {
  const MIGRATION = "20261223100000_entry_average_cost";
  const later = (await readdir(path.resolve("prisma/migrations"))).filter(name => /^\d/.test(name) && name > MIGRATION).sort();
  const { db, close, release } = await createMigratedSchema("entry_cost_migration", { holdBack: [MIGRATION, ...later] });
  const passed: string[] = [];
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const text = await readFile(path.resolve("../docs/sql/verify-f2c-2b-preflight.sql"), "utf8");
    let migrated = false; // Query 7 reads the new columns.
    const preflight = async () => {
      const sql = text.split(/\r?\n/).filter(line => !line.startsWith("--")).join("\n"), out: any[][] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
      for (const statement of sql.split(";").map(part => part.trim()).filter(part => part.startsWith("SELECT"))) out.push(!migrated && statement.includes("entradas_con_promedio") ? [] : json(await db.$queryRawUnsafe(statement)));
      return out;
    };
    const [owner, product, item] = [randomUUID(), randomUUID(), randomUUID()];
    // In SQL: the client of this branch already knows the new columns.
    let stock = 0;
    const move = async (type: "IN" | "OUT" | "ADJUSTMENT", quantity: number, columns: Record<string, bigint | null> = {}) => {
      const next = type === "IN" ? stock + quantity : type === "OUT" ? stock - quantity : quantity, names = Object.keys(columns);
      await db.$transaction([
        db.$executeRaw`UPDATE inventory_items SET stock = ${next} WHERE id = ${item}`,
        db.$executeRawUnsafe(`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "actorUserId", origin${names.map(name => `, "${name}"`).join("")})
          VALUES ($1, $2, $1, $3, $4, $5, $6, $7, 'Llegó', $8, 'MANUAL'${names.map((_, index) => `, $${index + 9}::bigint`).join("")})`, randomUUID(), item, type, quantity, stock, next, next - stock, owner, ...Object.values(columns)),
      ]);
      stock = next;
    };
    const refused = async (type: "IN" | "OUT" | "ADJUSTMENT", columns: Record<string, bigint | null>, rule = /inventory_movements_cost_average_check/) => { const before = stock; await assert.rejects(move(type, 2, columns), rule); assert.equal(stock, before); };
    await db.$transaction([
      db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${owner}, ${`${owner}@catalogo-test.invalid`}, now())`,
      db.$executeRaw`INSERT INTO inventory_products (id, "ownerId", name, "updatedAt") VALUES (${product}, ${owner}, 'Forro', now())`,
      db.$executeRaw`INSERT INTO inventory_items (id, "userId", "productId", name, sku, stock, "updatedAt") VALUES (${item}, ${owner}, ${product}, 'Forro', 'F', 0, now())`,
      db.$executeRaw`INSERT INTO item_commercial_terms ("itemId", "userId", "unitSalePrice", "referenceUnitCost", "updatedAt") VALUES (${item}, ${owner}, 15000, 9000, now())`,
    ]);
    await move("IN", 10); await move("OUT", 1); await move("IN", 5, { unitCost: 9500n, costTotal: 47500n });
    const digest = async () => (await db.$queryRaw<{ rows: string }[]>`SELECT concat((SELECT string_agg((to_jsonb(m) - 'costBefore' - 'costAfter')::text, ',' ORDER BY id) FROM inventory_movements m),
      (SELECT string_agg(to_jsonb(i)::text, ',' ORDER BY id) FROM inventory_items i), (SELECT string_agg(to_jsonb(t)::text, ',' ORDER BY "itemId") FROM item_commercial_terms t)) AS rows`)[0]!.rows;
    /** Every rule and trigger of the ledger, to see that only one rule is added. */
    const rules = async () => json(await db.$queryRaw`SELECT conname::text AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'inventory_movements'::regclass
      UNION ALL SELECT tgname::text, pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid = 'inventory_movements'::regclass AND NOT tgisinternal ORDER BY 1, 2`) as { name: string; def: string }[];
    const before = await preflight(), rowsBefore = await digest(), rulesBefore = await rules();

    await check("Preflight before: no object of F2c-2b, the rule of F2c-1 it needs, F2c-1 applied and no F2c-2b", async () => {
      assert.equal(before.length, 7); assert.deepEqual(before[0], []); assert.equal(before[1]!.length, 1); assert.deepEqual(before[2], [{ movimientos: "3", con_costo: "1", de_compras: "0" }]);
      assert.deepEqual([before[3]![0].disponibles, before[3]![0].costo_movido, before[3]![0].suma_costos], ["14", "47500", "9000"]);
      assert.deepEqual(before[4]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261222100000_purchases", true, false]]);
    });
    assert.equal((await release([MIGRATION])).status, 0, "the migration applies"); migrated = true;
    await check("Preflight after: 2 columns and 1 rule, the same figures and rows, the history with both columns empty; a second deploy does nothing", async () => {
      const after = await preflight();
      assert.deepEqual(after[0]!.map(row => [row.tipo, row.nombre]), [["columna", "costAfter"], ["columna", "costBefore"], ["regla", "inventory_movements_cost_average_check"]]);
      assert.deepEqual([after[1], after[2], after[3]], [before[1], before[2], before[3]]); assert.equal(await digest(), rowsBefore);
      assert.deepEqual(after[4]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261222100000_purchases", true, false], [MIGRATION, true, false]]);
      assert.deepEqual(after[6], [{ entradas_con_promedio: "0", sin_costo_previo_distinto: "0" }]);
      assert.deepEqual((await rules()).filter(rule => rule.name !== "inventory_movements_cost_average_check"), rulesBefore, "no other rule nor trigger changes");
      assert.equal((await release([])).status, 0); assert.equal(await digest(), rowsBefore);
    });
    await check("The published API keeps writing: an entry, an exit, a count and an entry with its cost and no average (a purchase of today)", async () => {
      await move("IN", 3); await move("OUT", 1); await move("ADJUSTMENT", 12); await move("IN", 2, { unitCost: 9000n, costTotal: 18000n });
    });
    await check("The rule: only on an entry with its cost; before may be empty (the variant had none), after may not; never negative", async () => {
      const money = { unitCost: 9500n, costTotal: 19000n };
      await move("IN", 2, { ...money, costBefore: 9000n, costAfter: 9067n }); await move("IN", 2, { ...money, costBefore: null, costAfter: 9500n }); await move("IN", 2, { unitCost: 0n, costTotal: 0n, costBefore: 0n, costAfter: 0n });
      await refused("IN", { costBefore: 9000n, costAfter: 9067n }); await refused("IN", { costAfter: 9067n }); await refused("IN", { ...money, costBefore: 9000n });
      await refused("IN", { ...money, costBefore: -1n, costAfter: 1n }); await refused("IN", { ...money, costBefore: 1n, costAfter: -1n });
      await refused("OUT", { costBefore: 9000n, costAfter: 9000n }); await refused("ADJUSTMENT", { costBefore: 9000n, costAfter: 9000n });
      await refused("OUT", money, /inventory_movements_cost_check/);
    });
    await check("The history is still immutable, the new columns too", async () => {
      await assert.rejects(db.$executeRaw`UPDATE inventory_movements SET "costAfter" = 1 WHERE "costAfter" = 9067`); await assert.rejects(db.$executeRaw`DELETE FROM inventory_movements WHERE "costAfter" = 9067`);
    });
    console.log(JSON.stringify({ migration: MIGRATION, passed }, null, 2));
  } finally { await close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
