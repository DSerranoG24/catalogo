import assert from "node:assert/strict";
import { ALREADY_CONVERTED, ConversionKeys, conversionFailure, convertOrder, isDefinitiveFailure, saleHref } from "../lib/order-conversion.mjs";

// Pedidos › «Convertir a venta» (F2a-4): the operationId survives retries until a definitive answer, and
// ORDER_ALREADY_CONVERTED opens the existing sale (or links to Historial when an older API sends no saleId).
const checks = [];
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
class ApiError extends Error { constructor(message, status, code, details) { super(message); this.status = status; this.code = code; this.details = details; } }
const counter = () => { let n = 100; return () => id(++n); };

/** A stand-in API: idempotent by operationId (hash without requestId), one sale per order, can lose replies. */
function fakeApi() {
  const operations = new Map(), sales = new Map(), seen = [];
  let loseNext = 0, failNext = null;
  async function send(path, body) {
    seen.push(body);
    if (failNext) { const error = failNext; failNext = null; throw error; }
    const orderId = path.split("/")[2];
    const intent = JSON.stringify({ mode: body.mode, acceptPriceDifference: body.acceptPriceDifference, payments: body.payments });
    let reply;
    const previous = operations.get(body.operationId);
    if (previous) {
      if (previous.intent !== intent || previous.orderId !== orderId) throw new ApiError("IDEMPOTENCY_CONFLICT", 409, "IDEMPOTENCY_CONFLICT", { success: false });
      reply = { success: true, sale: previous.sale, idempotent: true };
    } else if (sales.has(orderId)) {
      throw new ApiError("ORDER_ALREADY_CONVERTED", 409, "ORDER_ALREADY_CONVERTED", { success: false, error: "ORDER_ALREADY_CONVERTED", message: "ORDER_ALREADY_CONVERTED", saleId: sales.get(orderId).id });
    } else {
      const sale = { id: id(500 + sales.size), status: body.mode };
      sales.set(orderId, sale); operations.set(body.operationId, { intent, orderId, sale });
      reply = { success: true, sale, idempotent: false };
    }
    // The server did the work, but the reply never reached the browser.
    if (loseNext > 0) { loseNext--; throw new Error("No se pudo conectar con la API. Comprueba que esté iniciada."); }
    return reply;
  }
  return { send, seen, sales, lose: n => { loseNext = n; }, fail: error => { failNext = error; } };
}

// 1. Lost reply: every retry keeps the operationId (a new requestId each time) and gets the same sale back.
{
  const api = fakeApi(), keys = new ConversionKeys(), newId = counter();
  const attempt = () => convertOrder({ keys, send: api.send, orderId: id(1), mode: "CONFIRMED", acceptPriceDifference: false, newId });
  api.lose(2);
  const first = await attempt(), second = await attempt();
  assert.equal(first.ok, false); assert.equal(second.ok, false);
  assert.match(first.failure.message, /misma operación/, "a lost reply asks to retry, never shows a code");
  const third = await attempt();
  assert.equal(third.ok, true); assert.equal(third.idempotent, true); assert.equal(third.sale.id, id(500));
  assert.equal(api.sales.size, 1, "one sale");
  assert.equal(new Set(api.seen.map(body => body.operationId)).size, 1, "same operationId on every retry");
  assert.equal(new Set(api.seen.map(body => body.requestId)).size, 3, "a new requestId per transmission");
  assert.deepEqual(api.seen[0].payments, [], "a confirmed conversion is an advance of 0");
  // After the definitive answer the key is released: a new intention gets a new operationId.
  const after = await attempt();
  assert.notEqual(api.seen.at(-1).operationId, api.seen[0].operationId);
  assert.deepEqual([after.ok, after.failure?.kind, after.failure?.saleId], [false, "alreadyConverted", id(500)]);
  checks.push("Lost reply: the same operationId on every retry (new requestId each time) returns the same sale; released after a definitive answer");
}

// 2. A 5xx keeps the key; a 4xx business error releases it.
{
  const api = fakeApi(), keys = new ConversionKeys(), newId = counter();
  const attempt = (mode = "CONFIRMED") => convertOrder({ keys, send: api.send, orderId: id(2), mode, acceptPriceDifference: false, newId });
  api.fail(new ApiError("No se pudo convertir el pedido.", 500, "CONVERSION_FAILED", {}));
  const failed = await attempt();
  assert.equal(failed.failure.message, "El servidor no pudo convertir el pedido. Reintenta: se enviará la misma operación y no se duplicará la venta.");
  api.fail(new ApiError("STOCK_INSUFFICIENT", 409, "STOCK_INSUFFICIENT", {}));
  const stock = await attempt();
  assert.equal(api.seen[0].operationId, api.seen[1].operationId, "a 5xx is not definitive");
  assert.match(stock.failure.message, /existencias suficientes/);
  await attempt();
  assert.notEqual(api.seen[2].operationId, api.seen[1].operationId, "a 409 is definitive");
  assert.equal(isDefinitiveFailure(new Error("offline")), false); assert.equal(isDefinitiveFailure(new ApiError("", 401)), false);
  assert.equal(isDefinitiveFailure(new ApiError("", 429)), false); assert.equal(isDefinitiveFailure(new ApiError("", 404, "ORDER_NOT_FOUND")), true);
  checks.push("Definitive answers: no connection, 5xx, 401, 408 and 429 keep the operationId; success and 4xx business errors release it");
}

// 3. ORDER_ALREADY_CONVERTED with and without saleId (an older API), never the raw code.
{
  const withSale = conversionFailure(new ApiError("ORDER_ALREADY_CONVERTED", 409, "ORDER_ALREADY_CONVERTED", { success: false, error: "ORDER_ALREADY_CONVERTED", saleId: id(7).toUpperCase() }));
  assert.deepEqual(withSale, { kind: "alreadyConverted", message: ALREADY_CONVERTED, saleId: id(7) });
  assert.equal(ALREADY_CONVERTED, "Este pedido ya se convirtió en venta");
  assert.equal(saleHref(withSale.saleId), `/dashboard/ventas/historial?venta=${id(7)}`);
  const oldApi = conversionFailure(new ApiError("ORDER_ALREADY_CONVERTED", 409, "ORDER_ALREADY_CONVERTED", { success: false, error: "ORDER_ALREADY_CONVERTED", message: "ORDER_ALREADY_CONVERTED" }));
  assert.deepEqual(oldApi, { kind: "alreadyConverted", message: ALREADY_CONVERTED, saleId: null });
  for (const bad of ["123", "abc", 42, null, `${id(7)}x`]) assert.equal(conversionFailure(new ApiError("", 409, "ORDER_ALREADY_CONVERTED", { saleId: bad })).saleId, null, `invalid saleId ${bad}`);
  // No code ever reaches the screen raw.
  // C-8b: also the 400 of a line without a variant or without a price, with the old API (message = code) and the new one (a sentence).
  for (const [code, status] of [["ORDER_ALREADY_CONVERTED", 409], ["CUSTOMER_ARCHIVED", 409], ["SOMETHING_NEW", 409], ["IDEMPOTENCY_CONFLICT", 409], ["ORDER_BUYER_PHONE_TOO_LONG", 409], ["ORDER_ITEM_NOT_INVENTORY", 400], ["PRICE_REQUIRED", 400]]) {
    const failure = conversionFailure(new ApiError(code, status, code, { error: code, message: code }));
    assert.equal(JSON.stringify(failure).includes(code), false, `raw ${code}`);
  }
  assert.deepEqual(conversionFailure(new ApiError("PRICE_DIFFERENCE_REQUIRES_CONFIRMATION", 409, "PRICE_DIFFERENCE_REQUIRES_CONFIRMATION", {})), { kind: "priceConfirmation", lines: [] }, "an API before C-5 has no prices");
  const line = { productName: "Forro", quantity: 2, orderPrice: "20000", currentPrice: "25000" };
  assert.deepEqual(conversionFailure(new ApiError("PRICE_DIFFERENCE_REQUIRES_CONFIRMATION", 409, "PRICE_DIFFERENCE_REQUIRES_CONFIRMATION", { lines: [line, { productName: "Malo", orderPrice: 1 }] })),
    { kind: "priceConfirmation", lines: [{ productName: "Forro", orderPrice: "20000", currentPrice: "25000" }] });
  for (const code of ["ORDER_ITEM_NOT_INVENTORY", "PRICE_REQUIRED"]) {
    const failure = conversionFailure(new ApiError("Una frase de la API.", 400, code, { error: code, message: "Una frase de la API." }));
    assert.equal(failure.kind, "message"); assert.equal(JSON.stringify(failure).includes(code), false, `raw ${code} (new API)`);
  }
  checks.push("ORDER_ALREADY_CONVERTED: «Este pedido ya se convirtió en venta» with ?venta=<uuid> when the API sends saleId, a Historial link when it does not (older API); invalid ids ignored; no raw codes, ORDER_ITEM_NOT_INVENTORY and PRICE_REQUIRED included");
}

console.log(JSON.stringify({ success: true, checks }, null, 2));
