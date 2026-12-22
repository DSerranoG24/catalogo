import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { Prisma } from "@prisma/client";
import { createMigratedSchema } from "./local-migrated-schema";
import { json, op } from "./privacy-fixture";
import { averageCost, pay, registerPurchase, seedPurchases, voidPurchase } from "./purchase-fixture";

/**
 * F2c-1 (docs/purchases-contract.md; runbook docs/despliegue-f2c-1.md): the migration of Compras on real PostgreSQL, over what the published API
 * (I-12) leaves: the preflight before and after, nothing of what was there changes, and every rule of the new tables with its invalid cases.
 * There is no API of Compras yet: purchases are written in SQL as F2c-2 and F2c-5 will (purchase-fixture.ts).
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-f2c-1-migration-postgres.js. Never production.
 */
class Rollback extends Error {}
async function main() {
  const MIGRATION = "20261222100000_purchases";
  const LATER = (await readdir(path.resolve("prisma/migrations"))).filter(name => /^\d/.test(name) && name > MIGRATION).sort();
  const { db, close, release } = await createMigratedSchema("purchases_migration", { holdBack: [MIGRATION, ...LATER] });
  const passed: string[] = [], observations: Record<string, unknown> = {};
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  /** Runs `work` in a transaction that must fail at its statements or at commit, with `code` in the error. */
  const fails = async (code: string | RegExp, work: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
    let message = "COMMITTED";
    try { await db.$transaction(async tx => { await work(tx); }); } catch (error) { message = error instanceof Error ? error.message : String(error); }
    assert.match(message, typeof code === "string" ? new RegExp(code) : code);
  };
  /** Runs `work` and rolls it back: what a valid write would do, without leaving it. */
  const works = async (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
    await db.$transaction(async tx => { await work(tx); await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`; throw new Rollback(); }).catch(error => { if (!(error instanceof Rollback)) throw error; });
  };
  try {
    const preflightText = await readFile(path.resolve("../docs/sql/verify-f2c-1-preflight.sql"), "utf8");
    let migrated = false; // Query 7 reads the new tables: only after the migration.
    const preflight = async () => {
      const sql = preflightText.split(/\r?\n/).filter(line => !line.startsWith("--")).join("\n"), out: any[][] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
      for (const statement of sql.split(";").map(text => text.trim()).filter(text => text.startsWith("SELECT"))) out.push(!migrated && statement.includes("proveedores_en_cuentas_cerradas") ? [] : json(await db.$queryRawUnsafe(statement)));
      return out;
    };

    // What the published API (I-12) leaves, in SQL (the client of this branch already knows the new columns): a variant with cost and an
    // entry, a delivered sale of it, and a phone with its event.
    const [owner, product, item, sale, line] = Array.from({ length: 5 }, () => randomUUID());
    await db.$transaction([
      db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${owner}, ${`${owner}@catalogo-test.invalid`}, now())`,
      db.$executeRaw`INSERT INTO inventory_products (id, "ownerId", name, "updatedAt") VALUES (${product}, ${owner}, 'Forro', now())`,
      db.$executeRaw`INSERT INTO inventory_items (id, "userId", "productId", name, sku, stock, "updatedAt") VALUES (${item}, ${owner}, ${product}, 'Forro · Rojo', 'F-RO', 0, now())`,
      db.$executeRaw`INSERT INTO item_commercial_terms ("itemId", "userId", "unitSalePrice", "referenceUnitCost", "updatedAt") VALUES (${item}, ${owner}, 15000, 9000, now())`,
      db.$executeRaw`UPDATE inventory_items SET stock = 10 WHERE id = ${item}`,
      db.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "actorUserId", origin) VALUES (${randomUUID()}, ${item}, ${randomUUID()}, 'IN', 10, 0, 10, 10, 'Alta inicial', ${owner}, 'MANUAL')`,
      db.$executeRaw`INSERT INTO "Sale" (id, "userId", status, version, subtotal, "discountTotal", total, "paymentMode", "updatedAt") VALUES (${sale}, ${owner}, 'DRAFT', 1, 15000, 0, 15000, 'LEGACY', now())`,
      db.$executeRaw`INSERT INTO "SaleLine" (id, "saleId", "inventoryItemId", quantity, "itemName", sku, "unitPrice", "unitCost", "unitDiscount", "lineTotal", "commercialTermsVersion") VALUES (${line}, ${sale}, ${item}, 1, 'Forro · Rojo', 'F-RO', 15000, 9000, 0, 15000, 1)`,
    ]);
    const digest = async () => (await db.$queryRaw<{ rows: string }[]>`SELECT concat((SELECT string_agg((to_jsonb(m) - 'unitCost' - 'costTotal' - 'purchaseId' - 'purchaseLineId')::text, ',' ORDER BY id) FROM inventory_movements m),
      (SELECT string_agg(to_jsonb(i)::text, ',' ORDER BY id) FROM inventory_items i), (SELECT string_agg(to_jsonb(t)::text, ',' ORDER BY "itemId") FROM item_commercial_terms t),
      (SELECT string_agg(to_jsonb(l)::text, ',' ORDER BY id) FROM "SaleLine" l), (SELECT string_agg(to_jsonb(e)::text, ',' ORDER BY id) FROM inventory_unit_events e)) AS rows`)[0]!.rows;
    const before = await preflight(), rowsBefore = await digest();
    await check("Preflight before: no object of F2c-1, the 7 rules without it, I-12 applied and no F2c-1", async () => {
      assert.equal(before.length, 7); assert.deepEqual(before[0], []);
      assert.equal(before[1]!.length, 7); assert.ok(before[1]!.every(row => row.con_f2c_1 === false), JSON.stringify(before[1]));
      assert.deepEqual(before[3]!.map(row => [row.variantes, row.disponibles, row.movimientos, row.con_costo, row.suma_costos]), [["1", "10", "1", "1", "9000"]]);
      assert.deepEqual(before[4]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261219100000_inventory_item_archive", true, false]]);
    });
    assert.equal((await release([MIGRATION])).status, 0, "the F2c-1 migration applies"); migrated = true;
    await check("Preflight after: 58 objects (4 columns, 2 enums, 13 functions, 2 rules, 9 tables, 28 triggers), the 7 rules with F2c-1, the same figures and rows; a second deploy does nothing", async () => {
      const after = await preflight(), count = (kind: string) => after[0]!.filter(row => row.tipo === kind).length;
      assert.equal(after[0]!.length, 58); assert.deepEqual(["columna", "enum", "funcion", "regla", "tabla", "trigger"].map(count), [4, 2, 13, 2, 9, 28]);
      assert.ok(after[1]!.every(row => row.con_f2c_1 === true), JSON.stringify(after[1]));
      assert.deepEqual(after[2], before[2]); assert.deepEqual(after[3], before[3]); assert.equal(await digest(), rowsBefore);
      assert.deepEqual(after[4]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261219100000_inventory_item_archive", true, false], [MIGRATION, true, false]]);
      assert.deepEqual(after[6], [{ proveedores: "0", compras: "0", lineas: "0", abonos: "0", deudas_iniciales: "0", recibos: "0", movimientos_con_costo: "0", proveedores_en_cuentas_cerradas: "0" }]);
      assert.equal((await release([])).status, 0);
    });
    assert.equal((await release(LATER)).status, 0, "the later migrations apply");

    const { privacyServices } = await import("./privacy-fixture.js");
    const s = await privacyServices(db);
    const account = async () => {
      const id = (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid` } })).id;
      const variant = async (name: string, kind: "UNIT" | "QUANTITY", cost: string | null) =>
        (await s.v2.createProduct(id, { ...op(), name, kind, variant: { sku: `${name.slice(0, 3).toUpperCase()}-${randomUUID().slice(0, 6)}`, attributes: [], condition: "NEW", minimumStock: 0, price: "50000", ...(cost ? { cost } : {}), warrantyDays: 0 } } as never)).result.variantId as string;
      const supplier = randomUUID();
      await db.$executeRaw`INSERT INTO suppliers (id, "ownerId", name, "normalizedKey", "updatedAt") VALUES (${supplier}, ${id}, 'Distribuidora Sur', 'distribuidora sur', now())`;
      return { owner: id, charger: await variant("Cargador", "QUANTITY", "9000"), cable: await variant("Cable", "QUANTITY", null), phone: await variant("Teléfono", "UNIT", null), supplier };
    };
    const A = await account(), B = await account();
    const terms = async (itemId: string) => (await db.$queryRaw<{ cost: bigint | null; stock: number }[]>`SELECT t."referenceUnitCost" AS cost, i.stock FROM item_commercial_terms t JOIN inventory_items i ON i.id = t."itemId" WHERE t."itemId" = ${itemId}`)[0]!;
    const setStock = (tx: Prisma.TransactionClient, itemId: string, stock: number) => tx.$executeRaw`UPDATE inventory_items SET stock = ${stock} WHERE id = ${itemId}`;

    await check("Published API: its writes (a manual entry without cost, an adjustment) still pass the recreated rules", async () => {
      await db.$transaction([
        db.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "actorUserId", origin) VALUES (${randomUUID()}, ${A.charger}, ${randomUUID()}, 'IN', 10, 0, 10, 10, 'Llegó', ${A.owner}, 'MANUAL')`,
        db.$executeRaw`UPDATE inventory_items SET stock = 10 WHERE id = ${A.charger}`,
      ]);
      assert.equal((await terms(A.charger)).stock, 10);
    });

    await check("Register: purchase, line, entry with its cost and the weighted average of D1 (10 at 9.000 + 5 at 9.500 → 9.167)", async () => {
      const done = await db.$transaction(tx => registerPurchase(tx, { owner: A.owner, supplierId: A.supplier, itemId: A.charger, number: 1, quantity: 5, unitCost: 9500n, freight: 0n, paid: 47500n }));
      assert.deepEqual(await terms(A.charger), { cost: 9167n, stock: 15 });
      const [row] = await db.$queryRaw<{ stockBefore: number; costBefore: bigint; costAfter: bigint; unitCost: bigint; costTotal: bigint }[]>`SELECT l."stockBefore", l."costBefore", l."costAfter", m."unitCost", m."costTotal"
        FROM purchase_lines l JOIN inventory_movements m ON m."purchaseLineId" = l.id WHERE l.id = ${done.line}`;
      assert.deepEqual(json(row), { stockBefore: 10, costBefore: "9000", costAfter: "9167", unitCost: "9500", costTotal: "47500" });
      assert.equal(averageCost(0n, 9000n, 10000n, 3n), 3333n, "stock 0: 3 for 10.000 → 3.333"); assert.equal(averageCost(4n, null, 38000n, 4n), 9500n, "no cost: the purchase's");
      const [supplierItem] = await db.$queryRaw<{ source: string }[]>`SELECT source::text FROM supplier_items WHERE "itemId" = ${A.charger}`; assert.equal(supplierItem!.source, "PURCHASE");
    });

    await check("Purchase rules: totals, payment, credit and due date (CHECK); future date, more than 5 years back and an inactive supplier are refused", async () => {
      const insert = (tx: Prisma.TransactionClient, set: Record<string, unknown>) => {
        const row = { subtotal: 100, freight: 0, total: 100, paidAmount: 100, paidMethod: "CASH", creditAmount: 0, dueDate: null, purchasedOn: null, supplierId: A.supplier, ...set };
        return tx.$executeRawUnsafe(`INSERT INTO purchases (id, "ownerId", number, "supplierId", "supplierNameSnapshot", "purchasedOn", subtotal, freight, total, "paidAmount", "paidMethod", "creditAmount", "dueDate", "operationId", "actorUserId")
          VALUES ($1, $2, 90, $3, 'Sur', coalesce($4::date, (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date), $5, $6, $7, $8, $9::"SalePaymentMethod", $10, $11::date, $1, $2)`,
          randomUUID(), A.owner, row.supplierId, row.purchasedOn, row.subtotal, row.freight, row.total, row.paidAmount, row.paidMethod, row.creditAmount, row.dueDate);
      };
      await fails("purchases_amounts_check", tx => insert(tx, { total: 101 }));
      await fails("purchases_amounts_check", tx => insert(tx, { paidAmount: 150, creditAmount: -50 }));
      await fails("purchases_amounts_check", tx => insert(tx, { paidAmount: 0, creditAmount: 100 })); // a method without payment
      await fails("purchases_amounts_check", tx => insert(tx, { creditAmount: 0, dueDate: "2030-01-01" }));
      await fails("purchases_amounts_check", tx => insert(tx, { subtotal: 1000000000000000, freight: 1, total: 1000000000000001, paidAmount: 0, paidMethod: null, creditAmount: 1000000000000001 }));
      await fails("INVALID_PURCHASE_DATE", tx => insert(tx, { purchasedOn: "2099-01-01" }));
      await fails("INVALID_PURCHASE_DATE", tx => insert(tx, { purchasedOn: "2019-01-01" }));
      const inactive = randomUUID();
      await db.$executeRaw`INSERT INTO suppliers (id, "ownerId", name, "normalizedKey", active, "updatedAt") VALUES (${inactive}, ${A.owner}, 'Viejo', 'viejo', false, now())`;
      await fails("SUPPLIER_INACTIVE", tx => insert(tx, { supplierId: inactive }));
      await fails("SUPPLIER_INACTIVE", tx => insert(tx, { supplierId: B.supplier })); // another account's supplier is not found among the active ones
      await fails("PURCHASE_TOTALS", tx => insert(tx, {}));
    });

    await check("At commit the purchase squares: a line without its entry, an entry of another quantity or cost, another variant's entry, a line outside the subtotal are refused", async () => {
      const base = { owner: A.owner, supplierId: A.supplier, itemId: A.charger, number: 50, quantity: 2, unitCost: 1000n, freight: 0n, paid: 2000n };
      await works(tx => registerPurchase(tx, base));
      /** A purchase of 2 at 1.000 and its line, without its entry: `entry` writes the entries the case needs. */
      const bare = async (tx: Prisma.TransactionClient, entry: (purchase: string, line: string) => Promise<unknown>) => {
        const id = randomUUID(), line = randomUUID();
        await tx.$executeRaw`INSERT INTO purchases (id, "ownerId", number, "supplierId", "supplierNameSnapshot", "purchasedOn", subtotal, freight, total, "paidAmount", "paidMethod", "creditAmount", "operationId", "actorUserId")
          VALUES (${id}, ${A.owner}, 52, ${A.supplier}, 'Sur', (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date, 2000, 0, 2000, 2000, 'CASH', 0, ${randomUUID()}, ${A.owner})`;
        await tx.$executeRaw`INSERT INTO purchase_lines (id, "ownerId", "purchaseId", "supplierId", "purchasedOn", position, "itemId", "itemNameSnapshot", "skuSnapshot", quantity, "unitCost", "lineValue", "freightShare", "landedTotal", "stockBefore", "costAfter")
          SELECT ${line}, "ownerId", id, "supplierId", "purchasedOn", 0, ${A.charger}, 'Cargador', 'C', 2, 1000, 2000, 0, 2000, 15, 9000 FROM purchases WHERE id = ${id}`;
        await entry(id, line);
      };
      const entry = (tx: Prisma.TransactionClient, itemId: string, quantity: number, cost: number) => (purchase: string, line: string) =>
        tx.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "actorUserId", origin, "purchaseId", "purchaseLineId", "unitCost", "costTotal")
          VALUES (${randomUUID()}, ${itemId}, ${randomUUID()}, 'IN', ${quantity}, 15, ${15 + quantity}, ${quantity}, 'Compra', ${A.owner}, 'PURCHASE', ${purchase}, ${line}, ${Math.round(cost / quantity)}, ${cost})`;
      await works(tx => bare(tx, entry(tx, A.charger, 2, 2000)));
      await fails("PURCHASE_LINE_STOCK", tx => bare(tx, async () => undefined));
      await fails("PURCHASE_LINE_STOCK", tx => bare(tx, entry(tx, A.charger, 3, 2000)));
      await fails("PURCHASE_LINE_STOCK", tx => bare(tx, entry(tx, A.charger, 2, 3000)));
      await fails("PURCHASE_LINE_STOCK", tx => bare(tx, async (p, l) => { await entry(tx, A.charger, 1, 1000)(p, l); await entry(tx, A.charger, 2, 2000)(p, l); }));
      await fails("inventory_movements_purchaseLineId_purchaseId_itemId_fkey", tx => bare(tx, entry(tx, A.cable, 2, 2000)));
      await fails("PURCHASE_TOTALS", async tx => { // a second line, with its entry, that the purchase's subtotal does not include
        const p = await registerPurchase(tx, base), extra = randomUUID();
        await tx.$executeRaw`INSERT INTO purchase_lines (id, "ownerId", "purchaseId", "supplierId", "purchasedOn", position, "itemId", "itemNameSnapshot", "skuSnapshot", quantity, "unitCost", "lineValue", "freightShare", "landedTotal", "stockBefore", "costAfter")
          SELECT ${extra}, "ownerId", "purchaseId", "supplierId", "purchasedOn", 1, ${A.cable}, 'Cable', 'CAB', 1, 1, 1, 0, 1, 0, 1 FROM purchase_lines WHERE id = ${p.line}`;
        await tx.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "actorUserId", origin, "purchaseId", "purchaseLineId", "unitCost", "costTotal")
          VALUES (${randomUUID()}, ${A.cable}, ${randomUUID()}, 'IN', 1, 0, 1, 1, 'Compra', ${A.owner}, 'PURCHASE', ${p.id}, ${extra}, 1, 1)`;
        await setStock(tx, A.cable, 1);
      });
      assert.equal((await terms(A.charger)).stock, 15, "nothing of the refused purchases stayed");
    });

    await check("Line rules: values (quantity × cost, landed total), 200 lines, one per variant, an archived variant and another account's variant are refused", async () => {
      const line = (tx: Prisma.TransactionClient, purchase: string, set: Record<string, unknown>) => {
        const row = { position: 1, itemId: A.phone, quantity: 1, unitCost: 1, lineValue: 1, freightShare: 0, landedTotal: 1, ...set };
        return tx.$executeRawUnsafe(`INSERT INTO purchase_lines (id, "ownerId", "purchaseId", "supplierId", "purchasedOn", position, "itemId", "itemNameSnapshot", "skuSnapshot", quantity, "unitCost", "lineValue", "freightShare", "landedTotal", "stockBefore", "costAfter")
          SELECT $1, "ownerId", id, "supplierId", "purchasedOn", $2, $3, 'X', 'X', $4, $5, $6, $7, $8, 0, 1 FROM purchases WHERE id = $9`, randomUUID(), row.position, row.itemId, row.quantity, row.unitCost, row.lineValue, row.freightShare, row.landedTotal, purchase);
      };
      const base = { owner: A.owner, supplierId: A.supplier, itemId: A.charger, number: 51, quantity: 1, unitCost: 1n, freight: 0n, paid: 1n };
      for (const [set, code] of [[{ lineValue: 2, landedTotal: 2 }, "purchase_lines_valid_check"], [{ landedTotal: 5 }, "purchase_lines_valid_check"], [{ position: 200 }, "purchase_lines_valid_check"],
          [{ quantity: 100001, lineValue: 100001, landedTotal: 100001 }, "purchase_lines_valid_check"], [{ itemId: A.charger, position: 2 }, /\("purchaseId", "itemId"\)/],
          [{ position: 0 }, /\("purchaseId", "position"\)/], [{ itemId: B.charger }, "purchase_lines_itemId_ownerId_fkey"]] as const)
        await fails(code, async tx => { const p = await registerPurchase(tx, base); await line(tx, p.id, set); });
      await db.$executeRaw`UPDATE inventory_items SET "archivedAt" = now(), "archivedById" = ${A.owner} WHERE id = ${A.phone}`;
      await fails("VARIANT_ARCHIVED", async tx => { const p = await registerPurchase(tx, base); await line(tx, p.id, {}); });
      await db.$executeRaw`UPDATE inventory_items SET "archivedAt" = NULL, "archivedById" = NULL WHERE id = ${A.phone}`;
    });

    const fresh = await db.$transaction(tx => registerPurchase(tx, { owner: A.owner, supplierId: A.supplier, itemId: A.charger, number: 2, quantity: 3, unitCost: 10000n, freight: 1000n, paid: 0n, dueInDays: 15 }));
    await check("Immutable: a registered purchase or line never changes nor is deleted; only VOIDED, once; truncate refused", async () => {
      await fails("PURCHASE_HISTORY_IMMUTABLE", tx => tx.$executeRaw`UPDATE purchases SET note = 'Otra' WHERE id = ${fresh.id}`);
      await fails("PURCHASE_HISTORY_IMMUTABLE", tx => tx.$executeRaw`UPDATE purchases SET total = total + 1, subtotal = subtotal + 1, "creditAmount" = "creditAmount" + 1 WHERE id = ${fresh.id}`);
      await fails("PURCHASE_HISTORY_IMMUTABLE", tx => tx.$executeRaw`DELETE FROM purchases WHERE id = ${fresh.id}`);
      await fails("PURCHASE_HISTORY_IMMUTABLE", tx => tx.$executeRaw`UPDATE purchase_lines SET "costAfter" = 1 WHERE id = ${fresh.line}`);
      await fails("PURCHASE_HISTORY_IMMUTABLE", tx => tx.$executeRaw`UPDATE purchase_lines SET "voidStockBefore" = 1, "voidCostAfter" = 1 WHERE id = ${fresh.line}`);
      await fails("PURCHASE_HISTORY_IMMUTABLE", tx => tx.$executeRaw`DELETE FROM purchase_lines WHERE id = ${fresh.line}`);
      await fails("INVENTORY_LEDGER_IMMUTABLE", tx => tx.$executeRaw`UPDATE inventory_movements SET "costTotal" = 1 WHERE "purchaseLineId" = ${fresh.line}`);
      for (const table of ["purchases", "purchase_lines", "purchase_line_units", "supplier_opening_debts", "supplier_payments", "supplier_payment_allocations", "purchase_operations"])
        await fails("PURCHASE_HISTORY_IMMUTABLE", tx => tx.$executeRawUnsafe(`TRUNCATE "${table}" CASCADE`));
      await fails("purchases_void_check", tx => tx.$executeRaw`UPDATE purchases SET status = 'VOIDED' WHERE id = ${fresh.id}`);
    });

    await check("Movements: PURCHASE carries its purchase, line and cost, IN or OUT; no other origin carries a purchase; cost only on an entry, rounded half up", async () => {
      const move = (set: Record<string, unknown>) => (tx: Prisma.TransactionClient) => {
        const row = { type: "IN", quantity: 3, origin: "MANUAL", purchaseId: null, purchaseLineId: null, unitCost: null, costTotal: null, bucket: "AVAILABLE", ...set };
        const resulting = row.type === "IN" ? 13 : 7;
        return tx.$executeRawUnsafe(`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "actorUserId", origin, "purchaseId", "purchaseLineId", "unitCost", "costTotal", bucket)
          VALUES ($1, $2, $1, $3, $4, 10, $5, $5 - 10, 'x', $6, $7, $8, $9, $10, $11, $12::"InventoryBucket")`, randomUUID(), A.charger, row.type, row.quantity, resulting, A.owner, row.origin, row.purchaseId, row.purchaseLineId, row.unitCost, row.costTotal, row.bucket);
      };
      await fails("inventory_movements_purchase_check", move({ origin: "PURCHASE", purchaseId: fresh.id, unitCost: 1, costTotal: 3 }));
      await fails("inventory_movements_purchase_check", move({ purchaseId: fresh.id, purchaseLineId: fresh.line }));
      await fails("inventory_movements_purchase_check", move({ origin: "PURCHASE", purchaseId: fresh.id, purchaseLineId: fresh.line }));
      await fails("inventory_movements_cost_check", move({ type: "OUT", unitCost: 1, costTotal: 3 }));
      await fails("inventory_movements_cost_check", move({ unitCost: 1, costTotal: 5 }));
      await fails("inventory_movements_cost_check", move({ unitCost: 2 }));
      await fails("inventory_movements_bucket_check", move({ origin: "PURCHASE", purchaseId: fresh.id, purchaseLineId: fresh.line, unitCost: 1, costTotal: 3, bucket: "DAMAGED" }));
    });
    await check("Movements: half up exactly (5 ÷ 2 → 3, 10.001 ÷ 3 → 3.334, 0 ÷ 4 → 0)", async () => {
      const move = (unitCost: number, costTotal: number, quantity: number) => (tx: Prisma.TransactionClient) => tx.$executeRawUnsafe(`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "actorUserId", origin, "unitCost", "costTotal")
        VALUES ($1, $2, $1, 'IN', $3, 10, 10 + $3, $3, 'x', $4, 'MANUAL', $5, $6)`, randomUUID(), A.charger, quantity, A.owner, unitCost, costTotal);
      await works(move(3, 5, 2)); await fails("inventory_movements_cost_check", move(2, 5, 2)); await works(move(3334, 10001, 3)); await works(move(0, 0, 4));
    });

    await check("Void (F2c-5, option A): exit of the same quantity and cost, the average undone, the line's three values; twice or without the exit is refused", async () => {
      const before = await terms(A.charger);
      await fails("PURCHASE_LINE_STOCK", tx => tx.$executeRaw`UPDATE purchases SET status = 'VOIDED', "voidedAt" = now(), "voidReason" = 'Duplicada', "voidOperationId" = ${randomUUID()} WHERE id = ${fresh.id}`);
      await fails("purchases_void_check", tx => tx.$executeRaw`UPDATE purchases SET status = 'VOIDED', "voidedAt" = now(), "voidReason" = 'No', "voidOperationId" = ${randomUUID()} WHERE id = ${fresh.id}`);
      await db.$transaction(tx => voidPurchase(tx, A.owner, fresh, A.charger, "Pedido duplicado"));
      const after = await terms(A.charger), [row] = await db.$queryRaw<{ version: number; s: number; c: bigint; a: bigint }[]>`SELECT p.version, l."voidStockBefore" AS s, l."voidCostBefore" AS c, l."voidCostAfter" AS a
        FROM purchases p JOIN purchase_lines l ON l."purchaseId" = p.id WHERE p.id = ${fresh.id}`;
      assert.equal(after.stock, before.stock - 3); assert.equal(row!.version, 2); assert.equal(after.cost, row!.a);
      assert.equal(row!.a, (2n * (BigInt(row!.s) * row!.c - fresh.landed) + BigInt(row!.s - 3)) / (2n * BigInt(row!.s - 3)), "(S × C − T) ÷ (S − q), half up");
      await fails("PURCHASE_FINAL", tx => tx.$executeRaw`UPDATE purchases SET "voidReason" = 'Otra vez' WHERE id = ${fresh.id}`);
      await fails("PURCHASE_FINAL", tx => tx.$executeRaw`INSERT INTO purchase_lines (id, "ownerId", "purchaseId", "supplierId", "purchasedOn", position, "itemId", "itemNameSnapshot", "skuSnapshot", quantity, "unitCost", "lineValue", "freightShare", "landedTotal", "stockBefore", "costAfter")
        SELECT ${randomUUID()}, "ownerId", id, "supplierId", "purchasedOn", 5, ${A.phone}, 'X', 'X', 1, 1, 1, 0, 1, 0, 1 FROM purchases WHERE id = ${fresh.id}`);
    });

    await check("Phones (UNIT): one entry per unit with its landed cost (3 for 1.000.000 → 333.333, 333.333, 333.334), the units' cost, count and positions square", async () => {
      const units = async (tx: Prisma.TransactionClient, line: { id: string; line: string }, costs: bigint[], options: { skipLastRow?: boolean; badCost?: boolean; lastPosition?: number } = {}) => {
        for (const [position, cost] of costs.entries()) {
          const unit = randomUUID(), imei = `35${String(Date.now()).slice(-8)}${String(position).padStart(2, "0")}${randomUUID().replace(/\D/g, "").slice(0, 3).padEnd(3, "0")}`;
          await tx.$executeRaw`INSERT INTO inventory_units (id, "ownerId", "itemId", imei1, condition, "purchaseCost", "updatedAt") VALUES (${unit}, ${A.owner}, ${A.phone}, ${imei.slice(0, 15)}, 'NEW', ${options.badCost ? cost + 1n : cost}, now())`;
          await tx.$executeRaw`INSERT INTO inventory_unit_events (id, "ownerId", "unitId", "unitVersion", action, "toStatus", reason, "operationId", "actorId") VALUES (${randomUUID()}, ${A.owner}, ${unit}, 1, 'RECEIVED', 'AVAILABLE', 'Compra', ${randomUUID()}, ${A.owner})`;
          const last = position === costs.length - 1;
          if (!(options.skipLastRow && last)) await tx.$executeRaw`INSERT INTO purchase_line_units ("unitId", "ownerId", "lineId", "itemId", position, "landedUnitCost") VALUES (${unit}, ${A.owner}, ${line.line}, ${A.phone}, ${last ? options.lastPosition ?? position : position}, ${cost})`;
          const [state] = await tx.$queryRaw<{ stock: number }[]>`SELECT stock FROM inventory_items WHERE id = ${A.phone} FOR UPDATE`;
          await tx.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "actorUserId", origin, "purchaseId", "purchaseLineId", "unitCost", "costTotal", "unitId")
            VALUES (${randomUUID()}, ${A.phone}, ${randomUUID()}, 'IN', 1, ${state!.stock}, ${state!.stock + 1}, 1, 'Compra', ${A.owner}, 'PURCHASE', ${line.id}, ${line.line}, ${cost}, ${cost}, ${unit})`;
          await setStock(tx, A.phone, state!.stock + 1);
        }
      };
      // A UNIT line, written by hand: registerPurchase writes one entry of the whole quantity, which a UNIT variant refuses.
      const phoneLine = async (tx: Prisma.TransactionClient, number: number) => {
        const id = randomUUID(), line = randomUUID();
        await tx.$executeRaw`INSERT INTO purchases (id, "ownerId", number, "supplierId", "supplierNameSnapshot", "purchasedOn", subtotal, freight, total, "paidAmount", "paidMethod", "creditAmount", "operationId", "actorUserId")
          VALUES (${id}, ${A.owner}, ${number}, ${A.supplier}, 'Sur', (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date, 990000, 10000, 1000000, 1000000, 'BANK_TRANSFER', 0, ${randomUUID()}, ${A.owner})`;
        await tx.$executeRaw`INSERT INTO purchase_lines (id, "ownerId", "purchaseId", "supplierId", "purchasedOn", position, "itemId", "itemNameSnapshot", "skuSnapshot", quantity, "unitCost", "lineValue", "freightShare", "landedTotal", "stockBefore", "costAfter")
          SELECT ${line}, "ownerId", id, "supplierId", "purchasedOn", 0, ${A.phone}, 'Teléfono', 'TEL', 3, 330000, 990000, 10000, 1000000, 0, 333333 FROM purchases WHERE id = ${id}`;
        return { id, line };
      };
      const costs = [333333n, 333333n, 333334n];
      await fails("PURCHASE_LINE_UNITS", async tx => units(tx, await phoneLine(tx, 60), costs, { skipLastRow: true })); // a phone entered without its row
      await fails("PURCHASE_UNIT_COST", async tx => units(tx, await phoneLine(tx, 61), costs, { badCost: true }));
      await fails("PURCHASE_LINE_UNITS", async tx => units(tx, await phoneLine(tx, 62), costs, { lastPosition: 7 })); // positions 0, 1, 7
      const bought = await db.$transaction(async tx => { const l = await phoneLine(tx, 3); await units(tx, l, costs); return l; });
      const listed = await db.$queryRaw<{ cost: bigint }[]>`SELECT u."purchaseCost" AS cost FROM purchase_line_units p JOIN inventory_units u ON u.id = p."unitId" WHERE p."lineId" = ${bought.line} ORDER BY p.position`;
      assert.deepEqual(listed.map(r => r.cost), costs);
      await fails("PURCHASE_HISTORY_IMMUTABLE", tx => tx.$executeRaw`UPDATE purchase_line_units SET "landedUnitCost" = 1 WHERE "lineId" = ${bought.line}`);
      await fails("PURCHASE_HISTORY_IMMUTABLE", tx => tx.$executeRaw`DELETE FROM purchase_line_units WHERE "lineId" = ${bought.line}`);
      observations.phones = { purchase: bought.id, costs: costs.map(String) };

      // Void: each phone AVAILABLE → WRITTEN_OFF with PURCHASE_VOIDED and its exit; that action for anything else, or that transition with another action, refused.
      const [unit] = await db.$queryRaw<{ id: string }[]>`SELECT "unitId" AS id FROM purchase_line_units WHERE "lineId" = ${bought.line} ORDER BY position LIMIT 1`;
      const event = (action: string, from: string, to: string) => (tx: Prisma.TransactionClient) => tx.$executeRawUnsafe(`INSERT INTO inventory_unit_events (id, "ownerId", "unitId", "unitVersion", action, "fromStatus", "toStatus", reason, "operationId", "actorId")
        VALUES ($1, $2, $3, 2, $4, $5::"InventoryUnitStatus", $6::"InventoryUnitStatus", 'x', $1, $2)`, randomUUID(), A.owner, unit!.id, action, from, to);
      await fails("INVENTORY_UNIT_TRANSITION", event("WRITE_OFF", "AVAILABLE", "WRITTEN_OFF"));
      await fails("INVENTORY_UNIT_TRANSITION", event("PURCHASE_VOIDED", "AVAILABLE", "DAMAGED"));
      await db.$transaction(async tx => {
        await tx.$executeRaw`UPDATE purchases SET status = 'VOIDED', "voidedAt" = now(), "voidReason" = 'Equipos errados', "voidOperationId" = ${randomUUID()} WHERE id = ${bought.id}`;
        for (const row of await tx.$queryRaw<{ unitId: string; cost: bigint }[]>`SELECT "unitId", "landedUnitCost" AS cost FROM purchase_line_units WHERE "lineId" = ${bought.line} ORDER BY position`) {
          await tx.$executeRaw`UPDATE inventory_units SET status = 'WRITTEN_OFF' WHERE id = ${row.unitId}`;
          await tx.$executeRaw`INSERT INTO inventory_unit_events (id, "ownerId", "unitId", "unitVersion", action, "fromStatus", "toStatus", reason, "operationId", "actorId") VALUES (${randomUUID()}, ${A.owner}, ${row.unitId}, 2, 'PURCHASE_VOIDED', 'AVAILABLE', 'WRITTEN_OFF', 'Compra anulada', ${randomUUID()}, ${A.owner})`;
          const [state] = await tx.$queryRaw<{ stock: number }[]>`SELECT stock FROM inventory_items WHERE id = ${A.phone} FOR UPDATE`;
          await tx.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "actorUserId", origin, "purchaseId", "purchaseLineId", "unitCost", "costTotal", "unitId")
            VALUES (${randomUUID()}, ${A.phone}, ${randomUUID()}, 'OUT', 1, ${state!.stock}, ${state!.stock - 1}, -1, 'Anulación', ${A.owner}, 'PURCHASE', ${bought.id}, ${bought.line}, ${row.cost}, ${row.cost}, ${row.unitId})`;
          await setStock(tx, A.phone, state!.stock - 1);
        }
        await tx.$executeRaw`UPDATE purchase_lines SET "voidStockBefore" = 3, "voidCostBefore" = 333333, "voidCostAfter" = 333333 WHERE id = ${bought.line}`;
      });
      assert.equal((await db.inventoryItem.findUniqueOrThrow({ where: { id: A.phone } })).stock, 0);
    });

    await check("Payments: parts sum the amount, to the chosen document; never above what is owed nor below 0; a reversal undoes each part once, same amount and method", async () => {
      const owed = await db.$transaction(tx => registerPurchase(tx, { owner: A.owner, supplierId: A.supplier, itemId: A.charger, number: 4, quantity: 2, unitCost: 5000n, freight: 0n, paid: 4000n })); // credit 6.000
      const debt = randomUUID();
      await db.$executeRaw`INSERT INTO supplier_opening_debts (id, "ownerId", "supplierId", amount, "operationId") VALUES (${debt}, ${A.owner}, ${A.supplier}, 3000, ${randomUUID()})`;
      const base = { owner: A.owner, supplierId: A.supplier };
      await fails("SUPPLIER_DEBT_NEGATIVE", tx => pay(tx, { ...base, amount: 6001n, parts: [{ purchaseId: owed.id, amount: 6001n }] }));
      await fails("SUPPLIER_PAYMENT_PARTS", tx => pay(tx, { ...base, amount: 5000n, parts: [{ purchaseId: owed.id, amount: 4000n }] }));
      await fails("SUPPLIER_PAYMENT_PARTS", tx => pay(tx, { ...base, amount: 2000n, parts: [{ openingDebtId: debt, amount: 2000n }], target: { purchaseId: owed.id } }));
      await fails("SUPPLIER_PAYMENT_PARTS", tx => pay(tx, { ...base, amount: 1000n, parts: [{ purchaseId: owed.id, amount: 2000n }, { openingDebtId: debt, amount: -1000n }] }));
      await fails(/supplier_payment_allocations_purchaseId_\w+_fkey/, tx => pay(tx, { owner: B.owner, supplierId: B.supplier, amount: 1000n, parts: [{ purchaseId: owed.id, amount: 1000n }] })); // another account's purchase
      await fails("INVALID_PAYMENT_DATE", tx => tx.$executeRaw`INSERT INTO supplier_payments (id, "ownerId", "supplierId", amount, method, "paidOn", "operationId") VALUES (${randomUUID()}, ${A.owner}, ${A.supplier}, 1, 'CASH', '2099-01-01', ${randomUUID()})`);
      const both = await db.$transaction(tx => pay(tx, { ...base, amount: 7000n, parts: [{ purchaseId: owed.id, amount: 6000n }, { openingDebtId: debt, amount: 1000n }] }));
      await fails("SUPPLIER_DEBT_NEGATIVE", tx => pay(tx, { ...base, amount: 1n, parts: [{ purchaseId: owed.id, amount: 1n }] }));
      await fails("SUPPLIER_PAYMENT_PARTS", tx => pay(tx, { ...base, amount: 7000n, parts: [{ purchaseId: owed.id, amount: -7000n }], reverses: both, reason: "Abono errado" }));
      await fails("SUPPLIER_PAYMENT_REVERSAL", tx => pay(tx, { ...base, amount: 6000n, parts: [{ purchaseId: owed.id, amount: -6000n }], reverses: both, reason: "Abono errado" }));
      await fails("supplier_payments_valid_check", tx => pay(tx, { ...base, amount: 7000n, parts: [{ purchaseId: owed.id, amount: -6000n }, { openingDebtId: debt, amount: -1000n }], reverses: both }));
      const reversal = await db.$transaction(tx => pay(tx, { ...base, amount: 7000n, parts: [{ purchaseId: owed.id, amount: -6000n }, { openingDebtId: debt, amount: -1000n }], reverses: both, reason: "Abono errado" }));
      await fails(/\("reversesPaymentId"\)/, tx => pay(tx, { ...base, amount: 7000n, parts: [{ purchaseId: owed.id, amount: -6000n }, { openingDebtId: debt, amount: -1000n }], reverses: both, reason: "Otra vez" }));
      await fails("SUPPLIER_PAYMENT_REVERSAL", tx => pay(tx, { ...base, amount: 7000n, parts: [{ purchaseId: owed.id, amount: 6000n }, { openingDebtId: debt, amount: 1000n }], reverses: reversal, reason: "Revertir el reverso" }));
      for (const table of ["supplier_payments", "supplier_payment_allocations"]) {
        await fails("PURCHASE_HISTORY_IMMUTABLE", tx => tx.$executeRawUnsafe(`UPDATE "${table}" SET amount = amount WHERE "ownerId" = $1`, A.owner));
        await fails("PURCHASE_HISTORY_IMMUTABLE", tx => tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "ownerId" = $1`, A.owner));
      }
      // Void with net payments: refused; after the reversal, net 0: it can be voided. An opening debt likewise.
      await db.$transaction(tx => pay(tx, { ...base, amount: 500n, parts: [{ openingDebtId: debt, amount: 500n }] }));
      await fails("SUPPLIER_DEBT_NEGATIVE", tx => tx.$executeRaw`UPDATE supplier_opening_debts SET status = 'VOIDED', "voidedAt" = now(), "voidReason" = 'No se debía' WHERE id = ${debt}`);
      const paidOnce = await db.$transaction(tx => pay(tx, { ...base, amount: 100n, parts: [{ purchaseId: owed.id, amount: 100n }] }));
      await fails("PURCHASE_HAS_PAYMENTS", tx => voidPurchase(tx, A.owner, owed, A.charger, "Errada"));
      await db.$transaction(tx => pay(tx, { ...base, amount: 100n, parts: [{ purchaseId: owed.id, amount: -100n }], reverses: paidOnce, reason: "Se revierte" }));
      await db.$transaction(tx => voidPurchase(tx, A.owner, owed, A.charger, "Errada"));
      await fails("SUPPLIER_DEBT_NEGATIVE", tx => pay(tx, { ...base, amount: 1n, parts: [{ purchaseId: owed.id, amount: 1n }] }));
    });

    await check("Opening debt: ACTIVE, then VOIDED once with its reason; never edited nor deleted", async () => {
      const debt = randomUUID();
      await db.$executeRaw`INSERT INTO supplier_opening_debts (id, "ownerId", "supplierId", amount, note, "operationId") VALUES (${debt}, ${A.owner}, ${A.supplier}, 2000, 'Antes de la app', ${randomUUID()})`;
      await fails("supplier_opening_debts_valid_check", tx => tx.$executeRaw`INSERT INTO supplier_opening_debts (id, "ownerId", "supplierId", amount, "operationId") VALUES (${randomUUID()}, ${A.owner}, ${A.supplier}, 0, ${randomUUID()})`);
      await fails("SUPPLIER_DEBT_INITIAL_STATUS", tx => tx.$executeRaw`INSERT INTO supplier_opening_debts (id, "ownerId", "supplierId", amount, status, "voidedAt", "voidReason", "operationId") VALUES (${randomUUID()}, ${A.owner}, ${A.supplier}, 5, 'VOIDED', now(), 'Nada', ${randomUUID()})`);
      await fails("PURCHASE_HISTORY_IMMUTABLE", tx => tx.$executeRaw`UPDATE supplier_opening_debts SET amount = 1 WHERE id = ${debt}`);
      await fails("PURCHASE_HISTORY_IMMUTABLE", tx => tx.$executeRaw`DELETE FROM supplier_opening_debts WHERE id = ${debt}`);
      await db.$executeRaw`UPDATE supplier_opening_debts SET status = 'VOIDED', "voidedAt" = now(), "voidReason" = 'Ya se pagó' WHERE id = ${debt}`;
      assert.equal((await db.$queryRaw<{ version: number }[]>`SELECT version FROM supplier_opening_debts WHERE id = ${debt}`)[0]!.version, 2);
      await fails("SUPPLIER_DEBT_FINAL", tx => tx.$executeRaw`UPDATE supplier_opening_debts SET "voidReason" = 'Otra' WHERE id = ${debt}`);
    });

    await check("Supplier: name of 2 to 120 without double spaces, unique per account by its key; never deleted with history; another account may use the same name", async () => {
      const add = (ownerId: string, name: string, key: string) => (tx: Prisma.TransactionClient) => tx.$executeRaw`INSERT INTO suppliers (id, "ownerId", name, "normalizedKey", "updatedAt") VALUES (${randomUUID()}, ${ownerId}, ${name}, ${key}, now())`;
      await fails("suppliers_valid_check", add(A.owner, "X", "x")); await fails("suppliers_valid_check", add(A.owner, "Dos  espacios", "dos espacios")); await fails("suppliers_valid_check", add(A.owner, " Sur", "sur"));
      await fails(/\("ownerId", "normalizedKey"\)/, add(A.owner, "DISTRIBUIDORA SUR", "distribuidora sur"));
      await works(add(B.owner + "", "Otra Sur", "otra sur"));
      await fails("purchases_supplierId_ownerId_fkey|supplier_items_supplierId_ownerId_fkey", tx => tx.$executeRaw`DELETE FROM suppliers WHERE id = ${A.supplier}`);
      const none = randomUUID();
      await db.$executeRaw`INSERT INTO suppliers (id, "ownerId", name, "normalizedKey", "updatedAt") VALUES (${none}, ${A.owner}, 'Sin historia', 'sin historia', now())`;
      await db.$executeRaw`DELETE FROM suppliers WHERE id = ${none}`;
    });

    await check("The whole module of an account (fixture): derived debt 32.000, never negative, and the receipts without personal data", async () => {
      const C = await account();
      const seeded = await seedPurchases(db, C.owner, C.charger, { supplier: "Proveedora Ana", phone: "3001234567", note: "Llega los martes", invoice: "FV-1", methodNote: "Nequi", reference: "TRF-1", reason: "Abono errado", debtNote: "Antes", voidReason: "Pedido duplicado" });
      const [row] = await db.$queryRaw<{ debt: bigint; negative: bigint }[]>`SELECT
          ((SELECT sum(CASE WHEN status = 'REGISTERED' THEN "creditAmount" ELSE 0 END) FROM purchases WHERE "ownerId" = ${C.owner})
          + (SELECT sum(amount) FROM supplier_opening_debts WHERE "ownerId" = ${C.owner} AND status = 'ACTIVE') - (SELECT sum(amount) FROM supplier_payment_allocations WHERE "ownerId" = ${C.owner}))::bigint AS debt,
          (SELECT count(*) FROM (SELECT "purchaseId", "openingDebtId", sum(amount) AS s FROM supplier_payment_allocations WHERE "ownerId" = ${C.owner} GROUP BY 1, 2) x WHERE s < 0) AS negative`;
      assert.equal(row!.debt, seeded.debt); assert.equal(row!.negative, 0n);
      const receipts = JSON.stringify(json(await db.$queryRaw`SELECT * FROM purchase_operations WHERE "ownerId" = ${C.owner}`));
      for (const value of ["Proveedora Ana", "3001234567", "FV-1", "TRF-1"]) assert.ok(!receipts.includes(value), value);
    });

    await check("Concurrency: 12 purchases of the same variant at once, under the account's lock, average on top of each other; numbers never repeat", async () => {
      const D = await account(), started = Date.now();
      await db.$transaction([db.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "actorUserId", origin) VALUES (${randomUUID()}, ${D.charger}, ${randomUUID()}, 'IN', 10, 0, 10, 10, 'x', ${D.owner}, 'MANUAL')`,
        db.$executeRaw`UPDATE inventory_items SET stock = 10 WHERE id = ${D.charger}`]);
      const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => db.$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('account-money-v1'), hashtext(${D.owner}))`;
        const [next] = await tx.$queryRaw<{ n: number }[]>`SELECT coalesce(max(number), 0)::int + 1 AS n FROM purchases WHERE "ownerId" = ${D.owner}`;
        return registerPurchase(tx, { owner: D.owner, supplierId: D.supplier, itemId: D.charger, number: next!.n, quantity: 1, unitCost: BigInt(9000 + i * 100), freight: 0n, paid: BigInt(9000 + i * 100) });
      })));
      assert.ok(results.every(r => r.status === "fulfilled"), JSON.stringify(results.filter(r => r.status === "rejected").map(r => String((r as PromiseRejectedResult).reason?.message).slice(0, 200))));
      const lines = await db.$queryRaw<{ stockBefore: number; costBefore: bigint; costAfter: bigint; landedTotal: bigint; number: number }[]>`SELECT l."stockBefore", l."costBefore", l."costAfter", l."landedTotal", p.number
        FROM purchase_lines l JOIN purchases p ON p.id = l."purchaseId" WHERE l."ownerId" = ${D.owner} ORDER BY l."stockBefore"`;
      assert.deepEqual(lines.map(l => l.stockBefore), Array.from({ length: 12 }, (_, i) => 10 + i));
      assert.deepEqual([...new Set(lines.map(l => l.number))].length, 12);
      for (const [i, l] of lines.entries()) {
        assert.equal(l.costAfter, averageCost(BigInt(l.stockBefore), l.costBefore, l.landedTotal, 1n));
        if (i > 0) assert.equal(l.costBefore, lines[i - 1]!.costAfter, "each one averages on the result of the one before");
      }
      assert.deepEqual(await terms(D.charger), { cost: lines.at(-1)!.costAfter, stock: 22 });
      observations.concurrentPurchasesMs = Date.now() - started;
    });

    await check("Size: a purchase of 200 lines with freight registers in one transaction, and its consistency checks run at commit", async () => {
      const E = await account(), items: string[] = [];
      for (let i = 0; i < 200; i += 1) items.push(randomUUID());
      const product = (await db.inventoryItem.findUniqueOrThrow({ where: { id: E.charger } })).productId;
      await db.$executeRawUnsafe(`INSERT INTO inventory_items (id, "userId", "productId", name, sku, "updatedAt", "attribute1Name", "attribute1Value") SELECT x, $1, $2, 'Cargador', 'C-' || n, now(), 'Color', 'C' || n FROM unnest($3::text[]) WITH ORDINALITY AS t(x, n)`, E.owner, product, items);
      const started = Date.now();
      await db.$transaction(async tx => {
        const id = randomUUID(), freight = 10000n, values = items.map((_, i) => BigInt((i % 7) + 1) * 1000n), total = values.reduce((a, b) => a + b, 0n);
        let given = 0n;
        await tx.$executeRaw`INSERT INTO purchases (id, "ownerId", number, "supplierId", "supplierNameSnapshot", "purchasedOn", subtotal, freight, total, "paidAmount", "creditAmount", "operationId", "actorUserId")
          VALUES (${id}, ${E.owner}, 1, ${E.supplier}, 'Sur', (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date, ${total}, ${freight}, ${total + freight}, 0, ${total + freight}, ${randomUUID()}, ${E.owner})`;
        for (const [i, itemId] of items.entries()) {
          const share = i === items.length - 1 ? freight - given : (freight * values[i]!) / total; given += share;
          const line = randomUUID(), landed = values[i]! + share;
          await tx.$executeRaw`INSERT INTO purchase_lines (id, "ownerId", "purchaseId", "supplierId", "purchasedOn", position, "itemId", "itemNameSnapshot", "skuSnapshot", quantity, "unitCost", "lineValue", "freightShare", "landedTotal", "stockBefore", "costAfter")
            SELECT ${line}, "ownerId", id, "supplierId", "purchasedOn", ${i}, ${itemId}, 'Cargador', 'C', 1, ${values[i]}, ${values[i]}, ${share}, ${landed}, 0, ${landed} FROM purchases WHERE id = ${id}`;
          await tx.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "actorUserId", origin, "purchaseId", "purchaseLineId", "unitCost", "costTotal")
            VALUES (${randomUUID()}, ${itemId}, ${randomUUID()}, 'IN', 1, 0, 1, 1, 'Compra', ${E.owner}, 'PURCHASE', ${id}, ${line}, ${landed}, ${landed})`;
          await setStock(tx, itemId, 1);
        }
      }, { timeout: 60000 });
      observations.purchase200LinesMs = Date.now() - started;
      assert.equal((await db.$queryRaw<{ n: bigint }[]>`SELECT sum("freightShare")::bigint AS n FROM purchase_lines WHERE "ownerId" = ${E.owner}`)[0]!.n, 10000n, "the freight squares exactly");
    });

    for (const name of passed) console.log(`PASS ${name}`);
    console.log(JSON.stringify({ observations }));
    console.log(`${passed.length} passed, 0 failed`);
  } finally { await close(); }
}
main().catch(error => { console.error(error instanceof Error ? (error.stack ?? error.message).replace(/\w+:\/\/\S+/g, "[url]").slice(0, 2500) : "ERROR"); process.exitCode = 1; });
