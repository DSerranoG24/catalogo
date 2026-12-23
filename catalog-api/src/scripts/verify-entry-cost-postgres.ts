import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { createMigratedSchema } from "./local-migrated-schema";
import { storageDouble } from "./local-storage-double";

/**
 * F2c-2b (decision 2A; docs/purchases-contract.md, 20) on the real HTTP application and PostgreSQL with every migration: every entry of units
 * with a cost averages it as a purchase does (Excel, manual entry, spare parts, quick creation, «Agregar variantes»), an entry without it
 * changes nothing, the sales in draft stay valid, and what the preview of the Excel shows is what is saved.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-entry-cost-postgres.js
 */
async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("entry_cost_api").catch(error => { storage.server.close(); throw error; });
  process.env.SUPABASE_URL = storage.url; process.env.SUPABASE_SECRET_KEY ||= "integration-test-key"; process.env.JWT_SECRET = "test-only-integration-secret-with-32-bytes-minimum";
  let api: Server | undefined, disconnect = async () => {};
  const passed: string[] = [];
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
    const call = async (method: string, url: string, body?: object, who = owner): Promise<{ status: number; body: Json; text: string }> => {
      const response = await fetch(`${base}${url}`, { method, headers: { authorization: `Bearer ${who.token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const text = await response.text();
      return { status: response.status, text, body: text.startsWith("{") ? JSON.parse(text) : null };
    };
    const ok = async (method: string, url: string, body?: object, who = owner) => {
      const answer = await call(method, url, body, who); assert.ok(answer.status === 200 || answer.status === 201, `${method} ${url} ${answer.status} ${answer.text}`);
      return answer.body?.result ?? answer.body;
    };
    const refused = async (url: string, body: object, status: number, code: string | undefined, who = owner) => {
      const answer = await call("POST", url, body, who); assert.deepEqual([answer.status, answer.body?.error ?? answer.body?.code], [status, code], `${url} ${answer.text}`);
      assert.ok(/ /.test(answer.body.message) && !/[A-Z]{2,}_[A-Z]/.test(answer.body.message), `a sentence in Spanish: ${answer.text}`); return answer.body;
    };
    const op = () => ({ operationId: randomUUID(), requestId: randomUUID() }), sku = () => `V-${randomUUID().slice(0, 8).toUpperCase()}`;
    const product = async (variants: object[], extra: object = {}, who = owner) => (await ok("POST", "/inventory/products/quick", { ...op(), product: { name: `Cargador ${randomUUID().slice(0, 6)}`, ...extra },
      variants: variants.map((row, index) => ({ sku: sku(), attributes: variants.length > 1 ? [{ name: "Color", value: `C${index}` }] : [], ...row })) }, who)).result as { product: { id: string; name: string }; variantIds: string[]; entries: Json[] };
    const variant = async (data: object = {}, extra: object = {}, who = owner) => (await product([{ price: "20000", cost: "9000", initialStock: 10, ...data }], extra, who)).variantIds[0]!;
    /** The variant as the database has it. */
    const state = async (itemId: string) => { const i = await db.inventoryItem.findUniqueOrThrow({ where: { id: itemId }, include: { commercialTerms: true } });
      return { stock: i.stock, cost: i.commercialTerms?.referenceUnitCost?.toString() ?? null, price: i.commercialTerms?.unitSalePrice.toString() ?? null }; };
    /** What the last movement keeps of its cost. */
    const last = async (itemId: string) => { const [m] = await db.inventoryMovement.findMany({ where: { itemId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 });
      return [m!.quantity, m!.unitCost, m!.costTotal, m!.costBefore, m!.costAfter].map(value => value === null ? null : Number(value)); };
    const enter = (itemId: string, extra: object = {}, who = owner) => call("POST", `/inventory/items/${itemId}/movements`, { key: randomUUID(), type: "IN", quantity: 5, reason: "Llegaron", ...extra }, who);
    const entered = async (itemId: string, extra: object = {}) => { const answer = await enter(itemId, extra); assert.equal(answer.status, 200, answer.text); return answer.body.result as Json; };
    const draft = async (itemId: string) => { const created = await ok("POST", "/sales", op());
      return ok("PATCH", `/sales/${created.id}`, { operationId: randomUUID(), expectedVersion: created.version, lines: [{ inventoryItemId: itemId, quantity: 1, unitDiscount: "0" }] }); };
    const confirm = (sale: Json) => call("POST", `/sales/${sale.id}/confirm`, { ...op(), expectedVersion: sale.version, deliverImmediately: false, payments: [] });
    /** A sale in draft of before the entry is confirmed after it, with the cost of the average. */
    const draftSurvives = async (itemId: string, change: () => Promise<unknown>, cost: number) => {
      const sale = await draft(itemId); await change(); const answer = await confirm(sale); assert.equal(answer.status, 200, answer.text);
      const [row] = await db.saleLine.findMany({ where: { saleId: sale.id } }); assert.deepEqual([Number(row!.unitCost), Number(row!.unitPrice)], [cost, 20000]);
    };
    const importRows = async (rows: Record<string, string>[], who = owner) => ok("POST", "/inventory/imports/preview", { importId: randomUUID(), rows: rows.map((values, index) => ({ row: index + 2, values })) }, who) as Promise<Json>;
    const apply = (view: Json, who = owner) => call("POST", `/inventory/imports/${view.importId}/parts/1/apply`, { planHash: view.parts[0].planHash, acceptRepeat: true }, who);
    const applied = async (view: Json) => { const answer = await apply(view); assert.equal(answer.status, 200, answer.text); };
    const skuOf = async (itemId: string) => (await db.inventoryItem.findUniqueOrThrow({ where: { id: itemId }, include: { product: true } }));
    const rowFor = async (itemId: string, values: Record<string, string>) => { const item = await skuOf(itemId); return { product: item.product.name, sku: item.sku, ...values }; };

    await check("Manual entry: with its cost it is averaged and the movement keeps unit cost, total, before and after; without it nothing changes", async () => {
      const item = await variant(); assert.deepEqual(await last(item), [10, 9000, 90000, null, 9000], "the initial entry keeps its cost too");
      const answer = await entered(item, { unitCost: "9500" }); assert.deepEqual([answer.unitCost, answer.costTotal, answer.costBefore, answer.costAfter], ["9500", "47500", "9000", "9167"]);
      assert.deepEqual(await state(item), { stock: 15, cost: "9167", price: "20000" }); assert.deepEqual(await last(item), [5, 9500, 47500, 9000, 9167]);
      await entered(item); assert.deepEqual(await state(item), { stock: 20, cost: "9167", price: "20000" }); assert.deepEqual(await last(item), [5, null, null, null, null]);
      const history = (await ok("GET", `/inventory/items/${item}/movements`)).movements; assert.deepEqual([history[1].costBefore, history[1].costAfter, history[0].costAfter], ["9000", "9167", null], "as text");
      for (const move of [{ type: "OUT", quantity: 2 }, { type: "ADJUSTMENT", quantity: 30 }]) { await entered(item, move); assert.equal((await state(item)).cost, "9167"); await refused(`/inventory/items/${item}/movements`, { key: randomUUID(), reason: "Con costo", unitCost: "1", ...move }, 400, undefined); }
    });
    await check("Manual entry: a variant without cost takes the one of the entry, or stays without; one without a price asks for it", async () => {
      const item = await variant({ cost: undefined, initialStock: 0 }); await entered(item); assert.deepEqual(await state(item), { stock: 5, cost: null, price: "20000" });
      await entered(item, { unitCost: "9500" }); assert.deepEqual(await state(item), { stock: 10, cost: "9500", price: "20000" }); assert.deepEqual(await last(item), [5, 9500, 47500, null, 9500]);
      const free = await variant({ price: undefined, cost: undefined, initialStock: 0 }), url = `/inventory/items/${free}/movements`, body = { type: "IN", quantity: 3, reason: "Llegaron" };
      await refused(url, { ...body, key: randomUUID(), unitCost: "7000" }, 409, "ENTRY_PRICE_REQUIRED"); assert.deepEqual(await state(free), { stock: 0, cost: null, price: null }, "nothing is left");
      await entered(free); assert.deepEqual(await state(free), { stock: 5, cost: null, price: null }, "without a cost it enters as before");
      await entered(free, { unitCost: "7000", newSalePrice: "15000" }); assert.deepEqual(await state(free), { stock: 10, cost: "7000", price: "15000" });
      await refused(url, { ...body, key: randomUUID(), unitCost: "7000", newSalePrice: "1" }, 409, "ENTRY_PRICE_ALREADY_SET"); await refused(url, { ...body, key: randomUUID(), unitCost: "1000000000000000" }, 409, "ENTRY_AMOUNT_TOO_LARGE");
      assert.deepEqual(await state(free), { stock: 10, cost: "7000", price: "15000" });
    });
    await check("Manual entry: a repeated key enters and averages once; with another cost, or without it, it is refused; another account cannot; phones and services neither", async () => {
      const item = await variant(), body = { key: randomUUID(), unitCost: "9500" }, answers = await Promise.all([enter(item, body), enter(item, body), enter(item, body)]);
      assert.deepEqual(answers.map(answer => [answer.status, answer.body.result.id]), Array(3).fill([200, answers[0]!.body.result.id])); assert.deepEqual(await state(item), { stock: 15, cost: "9167", price: "20000" });
      assert.equal((await enter(item, { ...body, unitCost: "9600" })).status, 409); assert.equal((await enter(item, { key: body.key })).status, 409); assert.equal((await enter(item, { unitCost: "1" }, other)).status, 404);
      const phone = await variant({ initialStock: 0 }, { kind: "UNIT" }); assert.equal((await enter(phone, { unitCost: "1" })).body.code, "UNIT_TRACKED");
      assert.deepEqual([await state(item), await state(phone)], [{ stock: 15, cost: "9167", price: "20000" }, { stock: 0, cost: "9000", price: "20000" }]);
    });
    await check("The same data as a purchase leave the same cost, also with damaged units", async () => {
      const supplier = (await ok("POST", "/suppliers", { ...op(), name: "Distribuidora Sur" })).supplier.id, today = new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10);
      for (const [stock, cost, quantity, unitCost, damaged] of [[10, 9000, 5, 9500, 0], [7, 3333, 3, 4001, 2], [1, 1, 999, 2, 0]] as const) {
        const items = [await variant({ initialStock: stock, cost: String(cost) }), await variant({ initialStock: stock, cost: String(cost) }), await variant({ initialStock: stock, cost: String(cost) })] as const;
        if (damaged) for (const id of items) await ok("POST", `/inventory/variants/${id}/buckets`, { ...op(), action: "DAMAGE", quantity: damaged, reason: "Golpeados" });
        await ok("POST", "/purchases", { ...op(), supplierId: supplier, purchasedOn: today, payment: { method: "CASH" }, lines: [{ itemId: items[0], quantity, unitCost: String(unitCost) }] });
        await entered(items[1], { quantity, unitCost: String(unitCost) }); await applied(await importRows([await rowFor(items[2], { cost: String(unitCost), entry: String(quantity) })]));
        const [bought, manual, excel] = [await state(items[0]), await state(items[1]), await state(items[2])]; assert.deepEqual([manual, excel], [bought, bought]);
        assert.equal(bought.cost, String(Math.floor((2 * (stock * cost + quantity * unitCost) + stock + quantity) / (2 * (stock + quantity)))));
      }
    });
    await check("Excel: cost and entry average it, and what the preview shows is what is saved; a cost without an entry replaces; an entry without a cost leaves it", async () => {
      const [both, only, plain, blank] = [await variant(), await variant(), await variant(), await variant({ cost: undefined, initialStock: 0 })];
      const view = await importRows([await rowFor(both, { cost: "9500", entry: "5" }), await rowFor(only, { cost: "9500" }), await rowFor(plain, { entry: "5" }), await rowFor(blank, { cost: "9500", entry: "5" })]);
      assert.deepEqual(view.rows.map((row: Json) => row.cost), [{ before: "9000", after: "9167" }, { before: "9000", after: "9500" }, null, { before: null, after: "9500" }]);
      assert.deepEqual(view.rows.map((row: Json) => row.entry?.average ?? null), [{ stock: 10, costBefore: "9000", costAfter: "9167" }, null, null, { stock: 0, costBefore: null, costAfter: "9500" }]);
      await applied(view); assert.deepEqual([await state(both), await state(only), await state(plain), await state(blank)].map(row => [row.stock, row.cost]), [[15, "9167"], [10, "9500"], [15, "9000"], [5, "9500"]]);
      assert.deepEqual([await last(both), await last(plain), await last(blank)], [[5, 9500, 47500, 9000, 9167], [5, null, null, null, null], [5, 9500, 47500, null, 9500]]);
      const again = await apply(view); assert.equal(again.body.result.idempotent, true); assert.equal((await state(both)).cost, "9167", "a repeated part averages once");
    });
    await check("Excel: if the stock or the cost change after the preview and the average is another one, nothing is saved until it is seen again", async () => {
      const item = await variant(), same = await variant(), view = await importRows([await rowFor(item, { cost: "9500", entry: "5" }), await rowFor(same, { entry: "1" })]);
      await entered(item, { type: "OUT", quantity: 4 }); const answer = await apply(view); assert.deepEqual([answer.status, answer.body.error], [409, "IMPORT_STALE"]);
      assert.deepEqual([(await state(item)).stock, (await state(same)).stock], [6, 10]);
      const fresh = await ok("POST", `/inventory/imports/${view.importId}/review`, {}); assert.deepEqual(fresh.rows[0].cost, { before: "9000", after: "9227" }); await applied(fresh); assert.deepEqual([(await state(item)).stock, (await state(item)).cost], [11, "9227"]);
      const kept = await importRows([await rowFor(same, { entry: "1" })]); await entered(same, { type: "OUT", quantity: 1 }); await applied(kept); assert.equal((await state(same)).stock, 11, "without a cost the stock may change, as before");
      // A preview saved by the API before F2c-2b (its entry has no average): it is reviewed again, never applied with the old rule.
      const old = await importRows([await rowFor(item, { cost: "9500", entry: "1" })]), batch = await db.inventoryBatch.findFirstOrThrow({ where: { userId: owner.id, inputHash: { startsWith: `IMP2:${old.importId}:` } } }), plan = batch.plan as Json;
      delete plan.rows[0].entry.average; await db.inventoryBatch.update({ where: { id: batch.id }, data: { plan } }); assert.equal((await apply(old)).body.error, "IMPORT_STALE");
      await applied(await ok("POST", `/inventory/imports/${old.importId}/review`, {})); assert.equal((await state(item)).cost, "9250");
    });
    await check("Excel: new variants with stock keep their cost", async () => {
      const code = sku(), view = await importRows([{ product: `Nuevo ${code}`, sku: code, price: "20000", cost: "7000", entry: "4" }]); assert.deepEqual(view.rows[0].cost, { before: null, after: "7000" }); await applied(view);
      const item = await db.inventoryItem.findFirstOrThrow({ where: { userId: owner.id, sku: code } }); assert.deepEqual(await state(item.id), { stock: 4, cost: "7000", price: "20000" }); assert.deepEqual(await last(item.id), [4, 7000, 28000, null, 7000]);
    });
    await check("Spare parts: the entry averages, with the price at 0; without a previous cost it takes the one of the entry; once", async () => {
      const part = await variant({ price: "0", cost: "95000", initialStock: 3 }, { internalUse: true }), body = { ...op(), quantity: 2, unitCost: "100000", reason: "Compra" }, url = `/inventory/variants/${part}/part-entries`;
      const done = await ok("POST", url, body); assert.deepEqual([done.result.variant.cost, done.result.cost], ["97000", { before: "95000", after: "97000" }]); assert.equal((await ok("POST", url, body)).idempotent, true);
      assert.deepEqual(await state(part), { stock: 5, cost: "97000", price: "0" }); assert.deepEqual(await last(part), [2, 100000, 200000, 95000, 97000]);
      const blank = await variant({ price: undefined, cost: undefined, initialStock: 0 }, { internalUse: true }); await entered(blank); assert.deepEqual(await state(blank), { stock: 5, cost: null, price: null });
      await ok("POST", `/inventory/variants/${blank}/part-entries`, { ...op(), quantity: 2, unitCost: "8000", reason: "Compra" }); assert.deepEqual(await state(blank), { stock: 7, cost: "8000", price: "0" });
      await refused(url, { ...op(), quantity: 2, unitCost: "1000000000000000", reason: "Compra" }, 409, "ENTRY_AMOUNT_TOO_LARGE");
    });
    await check("Quick creation and «Agregar variantes»: the initial stock leaves its cost and keeps it in the movement; without stock, the cost of the form", async () => {
      const created = await product([{ price: "20000", cost: "7000", initialStock: 3 }, { price: "20000", cost: "8000", initialStock: 0 }]), [first, second] = created.variantIds as [string, string];
      assert.deepEqual([await state(first), await state(second)], [{ stock: 3, cost: "7000", price: "20000" }, { stock: 0, cost: "8000", price: "20000" }]); assert.deepEqual(await last(first), [3, 7000, 21000, null, 7000]);
      const terms = await db.itemCommercialTerms.findMany({ where: { itemId: { in: [first, second] } } }); assert.deepEqual(terms.map(row => row.version), [1, 1]);
      const added = (await ok("POST", `/inventory/products/${created.product.id}/variants/bulk`, { ...op(), variants: [{ sku: sku(), attributes: [{ name: "Color", value: "Nuevo" }], price: "20000", cost: "7500", initialStock: 2 }] })).result.variantIds[0];
      assert.deepEqual(await state(added), { stock: 2, cost: "7500", price: "20000" }); assert.deepEqual(await last(added), [2, 7500, 15000, null, 7500]); assert.equal((await state(first)).cost, "7000", "its sisters keep theirs");
      await refused("/inventory/products/quick", { ...op(), product: { name: "Sin precio" }, variants: [{ sku: sku(), attributes: [], cost: "7000", initialStock: 1 }] }, 400, "INVALID_INVENTORY_INPUT"); // the cost comes with its price, as before
      assert.equal(await db.inventoryProduct.count({ where: { ownerId: owner.id, name: "Sin precio" } }), 0);
    });
    await check("A sale in draft is confirmed after each entry, with its price and the new cost; a change of price in the same file still stops it", async () => {
      const manual = await variant(); await draftSurvives(manual, () => entered(manual, { unitCost: "9500" }), 9167);
      const excel = await variant(); await draftSurvives(excel, async () => applied(await importRows([await rowFor(excel, { cost: "9500", entry: "5" })])), 9167);
      const replaced = await variant(); await draftSurvives(replaced, async () => applied(await importRows([await rowFor(replaced, { cost: "9500" })])), 9500);
      const without = await variant(); await draftSurvives(without, () => entered(without), 9000);
      const priced = await variant(), sale = await draft(priced); await applied(await importRows([await rowFor(priced, { price: "21000", cost: "9500", entry: "5" })])); assert.equal((await confirm(sale)).body.error, "PRICE_CHANGED"); assert.deepEqual(await state(priced), { stock: 15, cost: "9167", price: "21000" });
      const sister = (await product([{ price: "20000", cost: "9000", initialStock: 2 }])), sisterDraft = await draft(sister.variantIds[0]!);
      await ok("POST", `/inventory/products/${sister.product.id}/variants/bulk`, { ...op(), variants: [{ sku: sku(), attributes: [{ name: "Color", value: "Azul" }], price: "20000", cost: "1", initialStock: 9 }] }); assert.equal((await confirm(sisterDraft)).status, 200);
    });
    await check("Entries, a purchase, an import and confirmations at once: no deadlock, and the last cost is the one of the last entry", async () => {
      const item = await variant({ initialStock: 50 }), supplier = (await ok("GET", "/suppliers")).items?.[0]?.id ?? (await db.supplier.findFirstOrThrow({ where: { ownerId: owner.id } })).id, today = new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10);
      const sales = [await draft(item), await draft(item), await draft(item)], view = await importRows([await rowFor(item, { cost: "9500", entry: "5" })]);
      const answers = await Promise.all([...[9100, 9200, 9300, 9400].map(cost => enter(item, { unitCost: String(cost) })), apply(view), ...sales.map(confirm),
        call("POST", "/purchases", { ...op(), supplierId: supplier, purchasedOn: today, payment: { method: "CASH" }, lines: [{ itemId: item, quantity: 5, unitCost: "9900" }] })]);
      assert.ok(answers.every((answer, index) => answer.status < 300 || (index === 4 && answer.body.error === "IMPORT_STALE")), answers.map(answer => `${answer.status} ${answer.body?.error ?? ""}`).join(", "));
      const chain = await db.inventoryMovement.findMany({ where: { itemId: item, costAfter: { not: null } }, select: { costAfter: true } }), lines = await db.purchaseLine.findMany({ where: { itemId: item } }), cost = (await state(item)).cost;
      assert.ok([...chain, ...lines].some(row => row.costAfter!.toString() === cost));
      const [row] = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM inventory_items i WHERE i.stock <> COALESCE((SELECT sum(m.delta) FROM inventory_movements m WHERE m."itemId" = i.id AND m.bucket = 'AVAILABLE'), 0)`; assert.equal(row!.n, 0, "the ledger adds up");
    });
    await check("The receipts keep ids, amounts and quantities only", async () => {
      const receipts = JSON.stringify(await db.inventoryBatch.findMany({ where: { userId: owner.id }, select: { receipt: true } })); assert.ok(!/Dueña|catalogo-test/.test(receipts));
    });
    console.log(JSON.stringify({ passed }, null, 2)); console.log(`${passed.length} passed, 0 failed`);
  } finally {
    api?.close(); storage.server.close(); await disconnect(); await close();
  }
}
main().catch(error => { console.error(error instanceof Error ? (error.stack ?? error.message).replace(/\w+:\/\/\S+/g, "[url]").slice(0, 2500) : "ERROR"); process.exitCode = 1; });
