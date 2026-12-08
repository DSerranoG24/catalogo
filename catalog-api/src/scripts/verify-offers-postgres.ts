import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Response } from "express";
import type { AuthenticatedRequest } from "../types/auth.types";
import { createMigratedSchema } from "./local-migrated-schema";

// The products of the catalog, as with the switch off (docs/catalog-contract.md, D18).
process.env.STORE_SOURCE = "legacy";

/**
 * Catálogo C-3 (docs/catalog-contract.md, 4.2 and 4.3): the price of today and the offers, on real PostgreSQL through the HTTP
 * routes. The offers are of today's Bogotá day; the sales read their day from a clock that the checks move forward.
 */
async function main() {
  const { db, close } = await createMigratedSchema("offers");
  let disconnect = async () => {}, stop = async () => {};
  const passed: string[] = [];
  try {
    const { prisma } = await import("../config/prisma.js");
    const { makeInventoryV2Router } = await import("../routes/inventory-v2.routes.js");
    const { makeInventoryV2Repository } = await import("../repositories/inventory-v2.repository.js");
    const { listInventory, moveInventory } = await import("../repositories/inventory.repository.js");
    const { setInventoryTerms } = await import("../services/inventory-batch.service.js");
    const { makeSalesRouter } = await import("../routes/sales.routes.js");
    const { makeSaleService } = await import("../services/sale.service.js");
    const { getCartQuote } = await import("../services/cart-quote.js");
    const { createPublicOrder } = await import("../repositories/order.repository.js");
    const { bogotaToday, toDbDate, fromDbDate } = await import("../services/expense-dates.js");
    disconnect = () => prisma.$disconnect();

    const today = bogotaToday(), plus = (days: number) => { const date = toDbDate(today); date.setUTCDate(date.getUTCDate() + days); return fromDbDate(date); };
    const clock = { day: today };
    const sales = makeSaleService(db, () => clock.day);
    const owner = (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name: "Dueña" } })).id;
    const other = (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name: "Otra" } })).id;
    const auth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { req.user = { id: String(req.headers["x-test-user"]) } as AuthenticatedRequest["user"]; next(); return undefined; };
    const app = express();
    app.use("/inventory", makeInventoryV2Router(makeInventoryV2Repository(db), auth, async () => new Map()));
    app.use(makeSalesRouter(sales, auth));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    stop = async () => { server.closeAllConnections(); server.close(); };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    const call = async (method: string, path: string, body?: object, user = owner): Promise<{ status: number; body: any }> => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method, headers: { "content-type": "application/json", "x-test-user": user }, body: body ? JSON.stringify(body) : undefined });
      return { status: response.status, body: await response.json() };
    };
    const keys = () => ({ operationId: randomUUID(), requestId: randomUUID() });
    const created = await call("POST", "/inventory/products", { ...keys(), name: "Forro", variant: { sku: "FORRO-1", price: "50000", cost: "30000" } });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const itemId: string = created.body.result.result.product.variants[0].id, productId: string = created.body.result.result.product.id;
    await moveInventory(owner, itemId, { key: randomUUID(), type: "IN", quantity: 20, reason: "Entrada" }, db);
    const terms = () => db.itemCommercialTerms.findUniqueOrThrow({ where: { itemId } });
    const put = (body: object, user = owner) => call("PUT", `/inventory/variants/${itemId}/offer`, { ...keys(), ...body }, user);
    const listPrice = async (price: string) => { const { version } = await terms(); return call("POST", "/inventory/prices", { ...keys(), items: [{ itemId, expectedTermsVersion: version }], change: { mode: "SET", price } }); };
    const draft = async (line: object = { unitDiscount: "0" }) => {
      const sale = await call("POST", "/sales", keys());
      const saved = await call("PATCH", `/sales/${sale.body.result.id}`, { operationId: randomUUID(), expectedVersion: 1, lines: [{ inventoryItemId: itemId, quantity: 2, ...line }] });
      return { id: sale.body.result.id as string, status: saved.status, body: saved.body, sale: saved.body.result };
    };
    const charge = (sale: { id: string; version: number; total: string }) => call("POST", `/sales/${sale.id}/confirm`, { ...keys(), expectedVersion: sale.version, deliverImmediately: true, payments: [{ method: "CASH", amount: sale.total }] });

    // ---- The offer of a variant ----
    const first = { ...keys(), expectedTermsVersion: (await terms()).version, price: "40000", startsOn: today, endsOn: today };
    const path = `/inventory/variants/${itemId}/offer`;
    const set = await call("PUT", path, first);
    assert.equal(set.status, 200, JSON.stringify(set.body));
    const active = { price: "40000", startsOn: today, endsOn: today, status: "ACTIVE" };
    assert.deepEqual(set.body.result, { result: { itemId, termsVersion: first.expectedTermsVersion + 1, listPrice: "50000", currentPrice: "40000", offerApplied: true, offer: active }, idempotent: false });
    const again = await call("PUT", path, { ...first, requestId: randomUUID() });
    assert.deepEqual([again.body.result.idempotent, again.body.result.result], [true, set.body.result.result], "the same operation with another requestId");
    assert.deepEqual([(await call("PUT", path, { ...first, price: "39000" })).status, (await terms()).offerPrice], [409, 40_000n], "the same operation with other data");
    const version = (await terms()).version;
    const refused = async (body: object, status: number, error: string, message: RegExp, user = owner) => {
      const reply = await put({ expectedTermsVersion: version, price: "39000", startsOn: today, endsOn: today, ...body }, user);
      assert.deepEqual([reply.status, reply.body.error], [status, error]); assert.match(reply.body.message, message);
    };
    await refused({ expectedTermsVersion: version - 1 }, 409, "TERMS_VERSION_CONFLICT", /^El precio cambió\. Recarga/);
    for (const price of ["50000", "50001"]) await refused({ price }, 409, "OFFER_NOT_BELOW_LIST_PRICE", /^La oferta debe ser menor que el precio de lista\.$/);
    await refused({ endsOn: plus(-1) }, 400, "OFFER_DATES_INVALID", /^La fecha final no puede ser anterior a la inicial\.$/);
    await refused({}, 404, "VARIANT_NOT_FOUND", /^No encontramos/, other);
    assert.equal((await call("POST", `${path}/remove`, { ...keys(), expectedTermsVersion: version }, other)).status, 404);
    assert.deepEqual([(await terms()).version, (await terms()).offerPrice], [version, 40_000n], "nothing changed");
    passed.push("Offer: created, repeated with the same key, refused with its message, invisible to another account");

    // ---- Two changes at once from the same version: one wins ----
    const race = await Promise.all(["41000", "42000"].map(price => put({ expectedTermsVersion: version, price, startsOn: today, endsOn: plus(1) })));
    assert.deepEqual(race.map(reply => reply.status).sort(), [200, 409]);
    assert.equal((await put({ expectedTermsVersion: version + 1, price: "40000", startsOn: today, endsOn: today })).status, 200);
    passed.push("Offer: changed, and two changes from one version leave one");

    // ---- Reads ----
    const expected = { price: "50000", currentPrice: "40000", offerApplied: true, offer: active };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pick = (row: any) => ({ price: row.price, currentPrice: row.currentPrice, offerApplied: row.offerApplied, offer: row.offer });
    const list = (await call("GET", "/inventory/products?page=1")).body.result, detail = (await call("GET", `/inventory/products/${productId}`)).body.result;
    const product = list.items?.[0] ?? list.products[0];
    for (const row of [product.variants[0], (detail.product ?? detail).variants[0], (await call("GET", "/inventory/search?q=forro")).body.result.products[0].variants[0]]) assert.deepEqual(pick(row), expected);
    assert.deepEqual([product.summary.minPrice, product.summary.minCurrentPrice, product.summary.maxCurrentPrice], ["50000", "40000", "40000"]);
    const legacy = (await listInventory(owner, 1, "", db)).items[0]!;
    assert.deepEqual([legacy.commercialTerms?.unitSalePrice, legacy.currentPrice, legacy.offerApplied, legacy.offer], ["50000", "40000", true, active]);
    passed.push("Reads: list, detail, search and the items of the first inventory keep the list price and add the price of today");

    // ---- A whole sale with the offer ----
    const ticket = await draft();
    assert.deepEqual([ticket.sale.total, ticket.sale.lines[0].unitPrice, ticket.sale.lines[0].offerApplied, ticket.sale.lines[0].unitCost], ["80000", "40000", true, "30000"]);
    const above = await draft({ finalUnitPrice: "45000", discountReasonCode: "NEGOTIATION" });
    assert.deepEqual([above.status, above.body.error], [400, "PRICE_ABOVE_LIST"], "below the list price, above the offer");
    const sold = await charge(ticket.sale);
    assert.equal(sold.status, 200, JSON.stringify(sold.body));
    const line = await db.saleLine.findFirstOrThrow({ where: { saleId: ticket.id } });
    assert.deepEqual([line.offerApplied, line.unitPrice, line.unitDiscount, line.unitCost, line.lineTotal], [true, 40_000n, 0n, 30_000n, 80_000n]);
    const cut = await draft({ finalUnitPrice: "38000", discountReasonCode: "NEGOTIATION" });
    assert.equal((await charge(cut.sale)).status, 200);
    const cutLine = await db.saleLine.findFirstOrThrow({ where: { saleId: cut.id } });
    assert.deepEqual([cutLine.offerApplied, cutLine.unitPrice, cutLine.unitDiscount], [true, 40_000n, 2_000n]);
    assert.equal((await db.inventoryItem.findUniqueOrThrow({ where: { id: itemId } })).stock, 16);
    passed.push("Sale: charged and delivered at the offer, with and without a cut; a final price above the offer is refused");

    // ---- The offer ends between the ticket and the charge ----
    const late = await draft(); clock.day = plus(1);
    const changed = await charge(late.sale);
    assert.deepEqual([changed.status, changed.body.error], [409, "PRICE_CHANGED"]); assert.match(changed.body.message, /oferta empezó o terminó/);
    assert.equal((await db.sale.findUniqueOrThrow({ where: { id: late.id } })).status, "DRAFT");
    const renewed = await call("PATCH", `/sales/${late.id}`, { operationId: randomUUID(), expectedVersion: late.sale.version, lines: [{ inventoryItemId: itemId, quantity: 2, unitDiscount: "0" }] });
    assert.deepEqual([renewed.body.result.total, renewed.body.result.lines[0].offerApplied], ["100000", false]);
    assert.equal((await charge(renewed.body.result)).status, 200, "saved again, it is charged at the list price");
    clock.day = plus(-1); const early = await draft(); clock.day = today;
    assert.deepEqual([early.sale.total, (await charge(early.sale)).body.error], ["100000", "PRICE_CHANGED"], "and an offer that starts");
    passed.push("PRICE_CHANGED: the offer ends or starts with the ticket open and the same terms version; saving it again charges the price of today");

    // ---- Paused and resumed ----
    const open = await draft();
    const lowered = await listPrice("38000");
    assert.equal(lowered.status, 200, "the list price may go below an active offer");
    assert.deepEqual([lowered.body.result.result.items[0].currentPrice, lowered.body.result.result.items[0].offerApplied, lowered.body.result.result.items[0].offer.status], ["38000", false, "PAUSED"]);
    assert.equal((await charge(open.sale)).body.error, "PRICE_CHANGED");
    assert.deepEqual([(await draft()).sale.total, (await draft()).sale.lines[0].offerApplied], ["76000", false]);
    const raised = await setInventoryTerms(owner, itemId, { expectedVersion: (await terms()).version, unitSalePrice: "45000", referenceUnitCost: "30000" });
    assert.deepEqual([raised.currentPrice, raised.offer?.status], ["40000", "ACTIVE"], "nobody wrote the offer again");
    assert.equal((await draft()).sale.total, "80000");
    passed.push("Paused when the list price goes to the offer or below, and applied again when it goes up");

    // ---- The database rule, and a race that only it would see ----
    await assert.rejects(db.itemCommercialTerms.update({ where: { itemId }, data: { offerPrice: 45_000n } }), /ITEM_OFFER_NOT_BELOW_LIST_PRICE/);
    await assert.rejects(db.itemCommercialTerms.update({ where: { itemId }, data: { offerPrice: 46_000n } }), /ITEM_OFFER_NOT_BELOW_LIST_PRICE/);
    passed.push("The trigger refuses an offer equal to the list price or above it");

    // ---- An order of a published product, converted ----
    const catalog = await db.catalog.create({ data: { userId: owner, name: "Tienda", slug: "tienda", whatsappPhone: "+573000000000" } });
    const published = await db.product.create({ data: { catalogId: catalog.id, inventoryItemId: itemId, name: "Forro", slug: "forro", price: 50_000 } });
    const items = [{ productId: published.id, quantity: 1 }];
    const order = async () => { const quote = await getCartQuote(catalog.publicId, items, db);
      return createPublicOrder(catalog.publicId, { customerName: "Cliente", customerPhone: "3000000000", customerAddress: "Calle 1", consent: true, items, quoteToken: quote.token }, db); };
    const atOffer = await order(), expired = await order();
    const orderLine = await db.orderItem.findFirstOrThrow({ where: { orderId: atOffer.id } });
    assert.deepEqual([orderLine.unitPrice, orderLine.offerApplied], [40_000n, true]);
    const convert = (orderId: string, more: object) => sales.convertOrderToSale(owner, orderId, { ...keys(), mode: "CONFIRMED", acceptPriceDifference: false, payments: [], ...more });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const lineOf = (result: any) => db.saleLine.findFirstOrThrow({ where: { saleId: result.sale.id } });
    assert.deepEqual([(await lineOf(await convert(atOffer.id, {}))).offerApplied], [true], "the offer is still the price of today");
    clock.day = plus(1);
    await assert.rejects(convert(expired.id, {}), /PRICE_DIFFERENCE_REQUIRES_CONFIRMATION/);
    const accepted = await convert(expired.id, { mode: "DRAFT", payments: undefined, acceptPriceDifference: true });
    const kept = await lineOf(accepted);
    assert.deepEqual([kept.unitPrice, kept.offerApplied], [40_000n, true], "the order keeps its price");
    const saved = (await call("GET", `/sales/${accepted.sale.id}`)).body.result;
    assert.equal((await charge(saved)).status, 200, "the draft of the order is charged at the accepted price");
    clock.day = today;
    passed.push("Order: born at the offer, it records it; converting compares with the price of today and keeps the order's price");

    // ---- Removed ----
    const removal = { ...keys(), expectedTermsVersion: (await terms()).version };
    const removed = await call("POST", `${path}/remove`, removal);
    assert.deepEqual(removed.body.result.result, { itemId, termsVersion: removal.expectedTermsVersion + 1, listPrice: "45000", currentPrice: "45000", offerApplied: false, offer: null });
    assert.deepEqual((await call("POST", `${path}/remove`, removal)).body.result, { result: removed.body.result.result, idempotent: true });
    const nothing = await call("POST", `${path}/remove`, { ...keys(), expectedTermsVersion: removal.expectedTermsVersion + 1 });
    assert.deepEqual([nothing.status, nothing.body.result.result], [200, removed.body.result.result], "without an offer nothing changes");
    assert.equal((await call("POST", `${path}/remove`, { ...keys(), expectedTermsVersion: 1 })).status, 409);
    assert.equal((await db.saleLine.findFirstOrThrow({ where: { saleId: ticket.id } })).offerApplied, true, "the sales already made keep their copy");
    passed.push("Offer: removed, repeated with the same key and with nothing to remove");

    // ---- A variant without a price ----
    const bare = (await call("POST", "/inventory/products", { ...keys(), name: "Sin precio", variant: { sku: "SIN-1" } })).body.result.result.product.variants[0];
    assert.deepEqual(pick(bare), { price: null, currentPrice: null, offerApplied: false, offer: null });
    const without = await call("PUT", `/inventory/variants/${bare.id}/offer`, { ...keys(), expectedTermsVersion: 1, price: "1", startsOn: today, endsOn: today });
    assert.deepEqual([without.status, without.body.error], [409, "OFFER_LIST_PRICE_REQUIRED"]);
    passed.push("A variant without a price has no current price and takes no offer");
  } finally { await stop(); await disconnect(); await close(); }
  console.log(JSON.stringify({ success: true, passed }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? (error.stack ?? error.message).replace(/\w+:\/\/\S+/g, "[url]").slice(0, 1200) : "ERROR");
  process.exitCode = 1;
});
