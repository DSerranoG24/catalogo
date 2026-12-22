import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { createMigratedSchema } from "./local-migrated-schema";
import { storageDouble } from "./local-storage-double";

/**
 * Compras F2c-2 (docs/purchases-contract.md) on the real HTTP application and PostgreSQL with every migration: suppliers, cash purchases
 * with the weighted average, the freight and the phones' own cost, idempotency, two accounts, concurrency, and the rule of 22/12/2026 for
 * the sales in draft (a change of only the cost keeps them; a change of price still answers «El precio cambió»).
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-purchases-postgres.js
 */
async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("purchases_api").catch(error => { storage.server.close(); throw error; });
  process.env.SUPABASE_URL = storage.url; process.env.SUPABASE_SECRET_KEY ||= "integration-test-key"; process.env.JWT_SECRET = "test-only-integration-secret-with-32-bytes-minimum";
  let api: Server | undefined, disconnect = async () => {};
  const passed: string[] = [], observations: Record<string, unknown> = {};
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const { default: { default: app } } = await import("../app.js");
    const { prisma } = await import("../config/prisma.js"); disconnect = () => prisma.$disconnect();
    const { generateToken } = await import("../utils/jwt.js");
    api = app.listen(0, "127.0.0.1"); await once(api, "listening");
    const address = api.address(); assert.ok(address && typeof address !== "string"); const base = `http://127.0.0.1:${address.port}/api`;
    const account = async (name: string) => {
      const user = await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } });
      return { id: user.id, token: generateToken({ userId: user.id, email: user.email, sessionVersion: 0 } as never) };
    };
    const owner = await account("Dueña"), other = await account("Otra");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    type Json = any;
    const call = async (method: string, path: string, body?: object, who = owner): Promise<{ status: number; body: Json; text: string }> => {
      const response = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${who.token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const text = await response.text();
      return { status: response.status, text, body: text.startsWith("{") ? JSON.parse(text) : null };
    };
    const ok = async (method: string, path: string, body?: object, who = owner) => {
      const answer = await call(method, path, body, who); assert.ok(answer.status === 200 || answer.status === 201, `${method} ${path} ${answer.status} ${answer.text}`);
      return answer.body?.result ?? answer.body;
    };
    const refused = async (method: string, path: string, body: object | undefined, status: number, code: string, who = owner) => {
      const answer = await call(method, path, body, who); assert.deepEqual([answer.status, answer.body?.error], [status, code], `${path} ${answer.text}`);
      assert.ok(/ /.test(answer.body.message) && !/[A-Z]{2,}_[A-Z]/.test(answer.body.message), `a sentence in Spanish: ${answer.text}`); return answer.body;
    };
    const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
    const today = new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10);
    const quick = async (name: string, variants: object[], product: object = {}, who = owner) =>
      (await ok("POST", "/inventory/products/quick", { ...op(), product: { name, ...product }, variants }, who)).result as { product: { id: string }; variantIds: string[] };
    const row = (data: object = {}) => ({ sku: `V-${randomUUID().slice(0, 8)}`, attributes: [{ name: "Color", value: randomUUID().slice(0, 6) }], ...data });
    const terms = async (itemId: string) => (await db.$queryRaw<{ price: bigint; cost: bigint | null; version: number; stock: number }[]>`SELECT t."unitSalePrice" AS price, t."referenceUnitCost" AS cost, t.version, i.stock
      FROM inventory_items i LEFT JOIN item_commercial_terms t ON t."itemId" = i.id WHERE i.id = ${itemId}`)[0]!;
    const ledger = async () => (await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM inventory_items i
      WHERE i.stock <> COALESCE((SELECT sum(m.delta) FROM inventory_movements m WHERE m."itemId" = i.id AND m.bucket = 'AVAILABLE'), 0)`)[0]!.n;
    const buy = (supplierId: string, lines: object[], extra: object = {}) => ({ ...op(), supplierId, purchasedOn: today, payment: { method: "CASH" }, lines, ...extra });

    const charger = (await quick("Cargador", [row({ price: "20000", cost: "9000", initialStock: 10 })])).variantIds[0]!;
    const cable = (await quick("Cable", [row({ initialStock: 0 })])).variantIds[0]!;
    const glass = (await quick("Vidrio", [row({ price: "15000", cost: "3000", initialStock: 4 })])).variantIds[0]!;
    const part = (await quick("Pantalla A54", [row({ initialStock: 0 })], { internalUse: true })).variantIds[0]!;
    const phone = (await quick("Galaxy A15", [row({ price: "700000", initialStock: 0 })], { kind: "UNIT" })).variantIds[0]!;
    const foreign = (await quick("Ajeno", [row({ price: "1000", cost: "500", initialStock: 1 })], {}, other)).variantIds[0]!;

    let sur: Json;
    await check("Suppliers: create, a repeated name (other case and spaces) refused, edit, search by name or phone, deactivate and reactivate; another account sees nothing", async () => {
      sur = (await ok("POST", "/suppliers", { ...op(), name: "  Distribuidora   Sur ", phone: "300 123 4567", note: "Llega los martes" })).supplier;
      assert.deepEqual([sur.name, sur.phone, sur.active, sur.version, sur.purchases], ["Distribuidora Sur", "3001234567", true, 1, 0]);
      await refused("POST", "/suppliers", { ...op(), name: "DISTRIBUIDORA sur" }, 409, "SUPPLIER_DUPLICATE");
      await refused("POST", "/suppliers", { ...op(), name: "X" }, 400, "INVALID_SUPPLIER_INPUT");
      const keys = op(), body = { ...keys, expectedVersion: 1, note: "Llega los lunes" };
      sur = (await ok("PATCH", `/suppliers/${sur.id}`, body)).supplier; assert.deepEqual([sur.note, sur.version], ["Llega los lunes", 2]);
      const again = await ok("PATCH", `/suppliers/${sur.id}`, body); assert.equal(again.idempotent, true); assert.equal(again.supplier.version, 2);
      await refused("PATCH", `/suppliers/${sur.id}`, { ...op(), expectedVersion: 1, note: "Vieja" }, 409, "VERSION_CONFLICT");
      await ok("POST", "/suppliers", { ...op(), name: "Importadora Norte" });
      assert.deepEqual((await ok("GET", "/suppliers?q=sur")).items.map((s: Json) => s.name), ["Distribuidora Sur"]);
      assert.deepEqual((await ok("GET", "/suppliers?q=1234567")).items.map((s: Json) => s.name), ["Distribuidora Sur"]);
      assert.equal((await ok("GET", "/suppliers")).items.length, 2);
      assert.equal((await ok("GET", "/suppliers", undefined, other)).items.length, 0);
      await refused("GET", `/suppliers/${sur.id}`, undefined, 404, "SUPPLIER_NOT_FOUND", other);
      await refused("PATCH", `/suppliers/${sur.id}`, { ...op(), expectedVersion: 2, note: "Ajena" }, 404, "SUPPLIER_NOT_FOUND", other);
      sur = (await ok("POST", `/suppliers/${sur.id}/deactivate`, { ...op(), expectedVersion: 2 })).supplier; assert.equal(sur.active, false);
      assert.equal((await ok("GET", "/suppliers")).items.length, 1); assert.equal((await ok("GET", "/suppliers?status=inactive")).items.length, 1);
      await refused("POST", "/purchases", buy(sur.id, [{ itemId: charger, quantity: 1, unitCost: "9000" }]), 409, "SUPPLIER_INACTIVE");
      await refused("POST", `/suppliers/${sur.id}/deactivate`, { ...op(), expectedVersion: 3 }, 409, "INVALID_SUPPLIER_TRANSITION");
      sur = (await ok("POST", `/suppliers/${sur.id}/reactivate`, { ...op(), expectedVersion: 3 })).supplier; assert.equal(sur.active, true);
    });

    let first: Json;
    await check("A purchase end to end: CP-0001, freight by value, entries with their cost, the average (10 at 9.000 + 5 at 9.500 → 9.167), a variant without price takes the one written, supplier ↔ variant", async () => {
      const keys = op();
      first = (await ok("POST", "/purchases", { ...buy(sur.id, [{ itemId: charger, quantity: 5, unitCost: "9000" }, { itemId: cable, quantity: 10, unitCost: "1500", newSalePrice: "5000" }],
        { freight: "3000", invoiceReference: "FV-77", note: "Pedido semanal", expectedTotal: "63000" }), ...keys })).purchase;
      // Values 45.000 and 15.000: freight 2.250 and 750; landed 47.250 (9.450 c/u) and 15.750 (1.575 c/u).
      assert.deepEqual([first.number, first.label, first.status, first.subtotal, first.freight, first.total, first.paidAmount, first.paidMethod, first.creditAmount],
        [1, "CP-0001", "REGISTERED", "60000", "3000", "63000", "63000", "CASH", "0"]);
      assert.deepEqual(first.lines.map((l: Json) => [l.freightShare, l.landedTotal, l.landedUnitCost, l.stockBefore, l.costBefore, l.costAfter]),
        [["2250", "47250", "9450", 10, "9000", "9150"], ["750", "15750", "1575", 0, null, "1575"]]);
      assert.deepEqual(await terms(charger), { price: 20000n, cost: 9150n, version: 2, stock: 15 }, "(90.000 + 47.250) ÷ 15 = 9.150");
      assert.deepEqual(await terms(cable), { price: 5000n, cost: 1575n, version: 1, stock: 10 });
      const moves = await db.inventoryMovement.findMany({ where: { purchaseId: first.id }, orderBy: { itemId: "asc" } });
      assert.deepEqual(moves.map(m => [m.itemId === charger ? "charger" : "cable", m.type, m.origin, m.quantity, m.unitCost, m.costTotal, m.reason]).sort(),
        [["cable", "IN", "PURCHASE", 10, 1575n, 15750n, "Compra CP-0001"], ["charger", "IN", "PURCHASE", 5, 9450n, 47250n, "Compra CP-0001"]]);
      assert.equal(await ledger(), 0, "stock reconciles with the ledger");
      const detail = await ok("GET", `/purchases/${first.id}`); assert.deepEqual([detail.supplier.name, detail.invoiceReference, detail.lines.length], ["Distribuidora Sur", "FV-77", 2]);
      // S-2: the receipt keeps ids, states and counts, never the supplier, the invoice or the note.
      const receipt = JSON.stringify(await db.purchaseOperation.findUnique({ where: { ownerId_operationId: { ownerId: owner.id, operationId: keys.operationId } } }));
      for (const value of ["Distribuidora", "FV-77", "semanal"]) assert.ok(!receipt.includes(value), value);
      // A second purchase: CP-0002.
      const second = (await ok("POST", "/purchases", buy(sur.id, [{ itemId: glass, quantity: 1, unitCost: "3000" }]))).purchase;
      assert.equal(second.label, "CP-0002"); assert.equal((await terms(glass)).cost, 3000n, "same cost: the average does not move");
      const suppliers = (await ok("GET", `/inventory/variants/${charger}/suppliers`)).suppliers;
      assert.deepEqual(suppliers.map((s: Json) => [s.name, s.purchases, s.last.label, s.last.unitCost, s.last.landedUnitCost, s.last.purchasedOn]), [["Distribuidora Sur", 1, "CP-0001", "9000", "9450", today]]);
      assert.equal((await ok("GET", `/suppliers/${sur.id}`)).purchases, 2);
    });

    await check("Idempotency: the same key and body answer the same purchase without moving stock again; the same key with other content is a conflict", async () => {
      const body = buy(sur.id, [{ itemId: glass, quantity: 2, unitCost: "2000" }]);
      const one = await ok("POST", "/purchases", body), before = await terms(glass);
      const two = await ok("POST", "/purchases", { ...body, requestId: randomUUID() });
      assert.deepEqual([one.idempotent, two.idempotent, two.purchase.id, two.purchase.label], [false, true, one.purchase.id, one.purchase.label]);
      assert.deepEqual(await terms(glass), before);
      await refused("POST", "/purchases", { ...body, lines: [{ itemId: glass, quantity: 3, unitCost: "2000" }] }, 409, "IDEMPOTENCY_CONFLICT");
    });

    await check("Two accounts: the other one does not see the purchases nor buys with a supplier or a variant of this account", async () => {
      await refused("GET", `/purchases/${first.id}`, undefined, 404, "PURCHASE_NOT_FOUND", other);
      assert.equal((await ok("GET", "/purchases", undefined, other)).items.length, 0);
      await refused("GET", `/inventory/variants/${charger}/suppliers`, undefined, 404, "VARIANT_NOT_FOUND", other);
      await refused("POST", "/purchases", buy(sur.id, [{ itemId: foreign, quantity: 1, unitCost: "1" }], {}), 404, "SUPPLIER_NOT_FOUND", other);
      const theirs = (await ok("POST", "/suppliers", { ...op(), name: "Distribuidora Sur" }, other)).supplier; // the same name in another account
      await refused("POST", "/purchases", buy(theirs.id, [{ itemId: charger, quantity: 1, unitCost: "1" }]), 404, "VARIANT_NOT_FOUND", other);
      await refused("POST", "/purchases", buy(sur.id, [{ itemId: foreign, quantity: 1, unitCost: "1" }]), 404, "VARIANT_NOT_FOUND");
    });

    await check("Refused, with a sentence in Spanish and nothing registered: archived variant, price missing or already set, a spare part with price, repeated variant, future date, changed total, quantity or cost invalid", async () => {
      const before = await db.purchase.count();
      const archived = (await quick("Viejo", [row({ price: "1000", initialStock: 0 }), row({ price: "1000", initialStock: 0 })])).variantIds[0]!;
      await db.$executeRaw`UPDATE inventory_items SET "archivedAt" = now(), "archivedById" = ${owner.id} WHERE id = ${archived}`;
      assert.deepEqual((await refused("POST", "/purchases", buy(sur.id, [{ itemId: archived, quantity: 1, unitCost: "1" }]), 409, "VARIANT_ARCHIVED")).details, { itemIds: [archived] });
      const unpriced = (await quick("Funda", [row({ initialStock: 0 })])).variantIds[0]!;
      assert.deepEqual((await refused("POST", "/purchases", buy(sur.id, [{ itemId: unpriced, quantity: 1, unitCost: "1" }]), 409, "PRICE_REQUIRED")).details, { itemIds: [unpriced] });
      await refused("POST", "/purchases", buy(sur.id, [{ itemId: charger, quantity: 1, unitCost: "1", newSalePrice: "1" }]), 409, "PRICE_ALREADY_SET");
      await refused("POST", "/purchases", buy(sur.id, [{ itemId: part, quantity: 1, unitCost: "1", newSalePrice: "1" }]), 400, "PRICE_NOT_FOR_PART");
      await refused("POST", "/purchases", buy(sur.id, [{ itemId: charger, quantity: 1, unitCost: "1" }, { itemId: charger, quantity: 2, unitCost: "1" }]), 400, "DUPLICATE_ITEM");
      await refused("POST", "/purchases", buy(sur.id, [{ itemId: charger, quantity: 1, unitCost: "1" }], { purchasedOn: "2099-01-01" }), 400, "INVALID_PURCHASE_DATE");
      assert.equal((await refused("POST", "/purchases", buy(sur.id, [{ itemId: charger, quantity: 2, unitCost: "100" }], { expectedTotal: "100" }), 409, "TOTAL_CHANGED")).details.total, "200");
      for (const line of [{ itemId: charger, quantity: 0, unitCost: "1" }, { itemId: charger, quantity: 1, unitCost: "1.5" }, { itemId: charger, quantity: 1, unitCost: "-1" }, { itemId: charger, quantity: 1, unitCost: 100 }])
        await refused("POST", "/purchases", buy(sur.id, [line]), 400, "INVALID_PURCHASE_INPUT");
      await refused("POST", "/purchases", buy(sur.id, [{ itemId: charger, quantity: 1, unitCost: "1" }], { payment: { method: "OTHER" } }), 400, "INVALID_PURCHASE_INPUT");
      await refused("POST", "/purchases", buy(sur.id, [{ itemId: charger, quantity: 1, unitCost: "1", units: [{ imei1: "356938035643809" }] }]), 400, "UNITS_NOT_ALLOWED");
      assert.equal(await db.purchase.count(), before);
      // A spare part without a price: price 0 (never sold), the cost of the purchase.
      const spare = (await ok("POST", "/purchases", buy(sur.id, [{ itemId: part, quantity: 4, unitCost: "25000" }]))).purchase;
      assert.equal(spare.lines[0].costAfter, "25000"); assert.deepEqual(await terms(part), { price: 0n, cost: 25000n, version: 1, stock: 4 });
    });

    await check("Phones with IMEI: each with its cost and freight, the rest on the last one (3 for 1.000.000 → 333.333, 333.333, 333.334); repeated, taken or missing IMEI refused", async () => {
      const imei = (n: number) => `35693803${String(n).padStart(6, "0")}${n % 10}`;
      await refused("POST", "/purchases", buy(sur.id, [{ itemId: phone, quantity: 3, unitCost: "330000", units: [{ imei1: imei(1) }, { imei1: imei(2) }] }]), 400, "UNITS_COUNT_MISMATCH");
      await refused("POST", "/purchases", buy(sur.id, [{ itemId: phone, quantity: 2, unitCost: "330000", units: [{ imei1: imei(1) }, { imei1: imei(1) }] }]), 400, "IMEI_REPEATED");
      const bought = (await ok("POST", "/purchases", buy(sur.id, [{ itemId: phone, quantity: 3, unitCost: "330000", units: [{ imei1: imei(1) }, { imei1: imei(2), serial: "SN-2" }, { imei1: imei(3) }] }], { freight: "10000" }))).purchase;
      assert.deepEqual(bought.lines[0].units.map((u: Json) => [u.position, u.landedUnitCost, u.status]), [[0, "333333", "AVAILABLE"], [1, "333333", "AVAILABLE"], [2, "333334", "AVAILABLE"]]);
      const units = await db.inventoryUnit.findMany({ where: { itemId: phone }, orderBy: { imei1: "asc" } });
      assert.deepEqual(units.map(u => u.purchaseCost), [333333n, 333333n, 333334n]);
      const moves = await db.inventoryMovement.findMany({ where: { purchaseId: bought.id }, orderBy: { createdAt: "asc" } });
      assert.deepEqual([moves.length, moves.every(m => m.quantity === 1 && m.unitId && m.unitCost === m.costTotal)], [3, true]);
      assert.deepEqual(await terms(phone), { price: 700000n, cost: 333333n, version: 2, stock: 3 }, "no cost before: 1.000.000 ÷ 3 rounded");
      const taken = await refused("POST", "/purchases", buy(sur.id, [{ itemId: phone, quantity: 1, unitCost: "1", units: [{ imei1: imei(2) }] }]), 409, "IMEI_TAKEN");
      assert.equal(taken.details.imei, imei(2));
      // A fourth phone averages on the three in the shop (contract 6.1, counted by status): (3 × 333.333 + 500.000) ÷ 4 = 374.999,75 → 375.000.
      const fourth = (await ok("POST", "/purchases", buy(sur.id, [{ itemId: phone, quantity: 1, unitCost: "500000", units: [{ imei1: imei(4) }] }]))).purchase;
      assert.deepEqual([fourth.lines[0].stockBefore, fourth.lines[0].costBefore, fourth.lines[0].costAfter], [3, "333333", "375000"]);
      assert.equal(await ledger(), 0);
    });

    await check("Drafts (decision of 22/12/2026): a purchase or «Editar costo» that changes only the cost keeps the draft, which is confirmed with the new cost; a change of price still answers PRICE_CHANGED", async () => {
      const draft = async (itemId: string) => {
        const created = await ok("POST", "/sales", op());
        return ok("PATCH", `/sales/${created.id}`, { operationId: randomUUID(), expectedVersion: created.version, lines: [{ inventoryItemId: itemId, quantity: 1, unitDiscount: "0" }] });
      };
      const confirm = (sale: Json) => call("POST", `/sales/${sale.id}/confirm`, { ...op(), expectedVersion: sale.version, deliverImmediately: false, payments: [] });
      // A purchase moves the cost of the charger: the draft saved before is confirmed and copies the new cost.
      const one = await draft(charger), costBefore = (await terms(charger)).cost;
      await ok("POST", "/purchases", buy(sur.id, [{ itemId: charger, quantity: 5, unitCost: "12000" }]));
      const after = await terms(charger); assert.notEqual(after.cost, costBefore);
      const confirmed = await confirm(one); assert.equal(confirmed.status, 200, confirmed.text);
      assert.equal((await db.saleLine.findFirstOrThrow({ where: { saleId: one.id } })).unitCost, after.cost);
      // «Editar costo» (the bulk edit with only the cost) and the ficha with the same price: also kept.
      const two = await draft(charger);
      await ok("POST", "/inventory/prices", { ...op(), items: [{ itemId: charger, expectedTermsVersion: after.version }], cost: "11000" });
      const three = await draft(charger), v = await terms(charger);
      const variant = await db.inventoryItem.findUniqueOrThrow({ where: { id: charger } });
      await ok("PATCH", `/inventory/variants/${charger}`, { ...op(), expectedDataVersion: variant.dataVersion, terms: { expectedVersion: v.version, price: "20000", cost: "10500" } });
      assert.equal((await confirm(two)).status, 200); assert.equal((await confirm(three)).status, 200);
      assert.deepEqual((await db.saleLine.findMany({ where: { saleId: { in: [two.id, three.id] } }, orderBy: { unitCost: "asc" } })).map(l => l.unitCost), [10500n, 10500n]);
      // A change of price: still «El precio cambió».
      const four = await draft(charger), now = await terms(charger), fresh = await db.inventoryItem.findUniqueOrThrow({ where: { id: charger } });
      await ok("PATCH", `/inventory/variants/${charger}`, { ...op(), expectedDataVersion: fresh.dataVersion, terms: { expectedVersion: now.version, price: "21000", cost: "10500" } });
      const changed = await confirm(four); assert.deepEqual([changed.status, changed.body.error], [409, "PRICE_CHANGED"]);
      // A price and a cost change at once: also PRICE_CHANGED; the purchase after it does not rescue a draft of the old price.
      const five = await draft(charger), latest = await terms(charger), again = await db.inventoryItem.findUniqueOrThrow({ where: { id: charger } });
      await ok("PATCH", `/inventory/variants/${charger}`, { ...op(), expectedDataVersion: again.dataVersion, terms: { expectedVersion: latest.version, price: "22000", cost: "9999" } });
      await ok("POST", "/purchases", buy(sur.id, [{ itemId: charger, quantity: 1, unitCost: "9999" }]));
      const both = await confirm(five); assert.deepEqual([both.status, both.body.error], [409, "PRICE_CHANGED"]);
    });

    await check("Concurrency: 10 purchases of the same variants at once: consecutive numbers without repeats, no deadlock, each one averages on the one before; the ledger reconciles", async () => {
      const started = Date.now(), before = await db.purchase.count({ where: { ownerId: owner.id } });
      const results = await Promise.all(Array.from({ length: 10 }, (_, i) => call("POST", "/purchases", buy(sur.id, [{ itemId: glass, quantity: 1 + i, unitCost: String(2000 + i * 100) }, { itemId: cable, quantity: 1, unitCost: "1500" }]))));
      assert.ok(results.every(r => r.status === 201), results.map(r => r.text.slice(0, 200)).join("\n"));
      const numbers = (await db.purchase.findMany({ where: { ownerId: owner.id }, select: { number: true }, orderBy: { number: "asc" } })).map(p => p.number);
      assert.deepEqual(numbers, Array.from({ length: before + 10 }, (_, i) => i + 1));
      const lines = await db.purchaseLine.findMany({ where: { ownerId: owner.id, itemId: glass }, include: { purchase: { select: { number: true } } }, orderBy: { purchase: { number: "asc" } } });
      for (const [i, line] of lines.entries()) if (i > 0) { assert.equal(line.costBefore, lines[i - 1]!.costAfter); assert.ok(line.stockBefore >= lines[i - 1]!.stockBefore + lines[i - 1]!.quantity); }
      assert.equal((await terms(glass)).cost, lines.at(-1)!.costAfter);
      assert.equal(await ledger(), 0);
      observations.tenPurchasesMs = Date.now() - started;
    });

    await check("Lists: by supplier, by dates and by status; the newest first", async () => {
      const norte = (await ok("GET", "/suppliers?q=norte")).items[0];
      await ok("POST", "/purchases", buy(norte.id, [{ itemId: glass, quantity: 1, unitCost: "2500" }]));
      const all = await ok("GET", "/purchases"); assert.equal(all.items[0].supplier.name, "Importadora Norte");
      // F2c-3: each row brings its units (Σ quantity of its lines) besides its lines.
      assert.deepEqual([all.items[0].lines, all.items[0].units], [1, 1]);
      const first = all.items.find((p: Json) => p.number === 1); assert.deepEqual([first.lines, first.units], [2, 15], "CP-0001: 5 chargers and 10 cables");
      assert.ok(all.items.length >= 15 && all.items.every((p: Json, i: number, list: Json[]) => i === 0 || list[i - 1].number > p.number));
      assert.equal((await ok("GET", `/purchases?supplierId=${norte.id}`)).items.length, 1);
      assert.equal((await ok("GET", `/purchases?from=${today}&to=${today}`)).items.length, all.items.length);
      assert.equal((await ok("GET", "/purchases?to=2020-01-01")).items.length, 0);
      await refused("GET", "/purchases?from=2025-02-01&to=2025-01-01", undefined, 400, "INVALID_PURCHASE_QUERY");
      const glassSuppliers = (await ok("GET", `/inventory/variants/${glass}/suppliers`)).suppliers;
      assert.deepEqual(glassSuppliers.map((s: Json) => s.name), ["Importadora Norte", "Distribuidora Sur"]);
    });

    for (const name of passed) console.log(`PASS ${name}`);
    console.log(JSON.stringify({ observations }));
    console.log(`${passed.length} passed, 0 failed`);
  } finally {
    api?.close(); storage.server.close(); await disconnect(); await close();
  }
}
main().catch(error => { console.error(error instanceof Error ? (error.stack ?? error.message).replace(/\w+:\/\/\S+/g, "[url]").slice(0, 2500) : "ERROR"); process.exitCode = 1; });
