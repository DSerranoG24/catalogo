import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import test from "node:test";
import express from "express";
import type { AddressInfo } from "node:net";
import { createConvertOrderToSaleController } from "./order.controller";
import { OrderAlreadyConvertedError, OrderPriceDifferenceError } from "../services/sale.service";

// F2a-4: HTTP answers of POST /orders/:orderId/convert-to-sale. The service is a stand-in; the real one is covered
// in sale-conversion.test.ts and test:sale-payments-api-postgres.
const owner = "00000000-0000-4000-8000-000000000001";
const orderId = "00000000-0000-4000-8000-000000000010";
const saleId = "00000000-0000-4000-8000-000000000020";

async function serve(convert: (userId: string, orderId: string) => Promise<never>) {
  const app = express(); app.use(express.json());
  app.post("/orders/:orderId/convert-to-sale", (req, _res, next) => { (req as any).user = { id: req.header("x-user") ?? owner }; (req as any).business = { id: (req as any).user.id }; next(); },
    createConvertOrderToSaleController({ convertOrderToSale: convert as never }) as never);
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/orders/${orderId}/convert-to-sale`;
  const post = async (user = owner) => { const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-user": user },
    body: JSON.stringify({ operationId: randomUUID(), requestId: randomUUID(), mode: "CONFIRMED", acceptPriceDifference: false, payments: [] }) }); return { status: response.status, body: await response.json() }; };
  return { post, close: () => new Promise(resolve => server.close(resolve)) };
}

test("ORDER_ALREADY_CONVERTED carries the existing saleId as a new optional field; the old fields stay the same", async () => {
  const api = await serve(async () => { throw new OrderAlreadyConvertedError(saleId); });
  try {
    const { status, body } = await api.post();
    assert.equal(status, 409);
    assert.deepEqual(body, { success: false, error: "ORDER_ALREADY_CONVERTED", message: "ORDER_ALREADY_CONVERTED", saleId });
  } finally { await api.close(); }
});

test("other conversion errors carry no saleId, and another account gets a plain ORDER_NOT_FOUND", async () => {
  const api = await serve(async userId => { throw new Error(userId === owner ? "STOCK_INSUFFICIENT" : "ORDER_NOT_FOUND"); });
  try {
    const stock = await api.post();
    assert.deepEqual([stock.status, stock.body], [409, { success: false, error: "STOCK_INSUFFICIENT", message: "STOCK_INSUFFICIENT" }]);
    const foreign = await api.post("00000000-0000-4000-8000-000000000002");
    assert.deepEqual([foreign.status, foreign.body], [404, { success: false, error: "ORDER_NOT_FOUND", message: "ORDER_NOT_FOUND" }]);
  } finally { await api.close(); }
});

test("C-8b: a line without a variant or without a price answers a sentence in Spanish; error keeps the code", async () => {
  for (const [code, words] of [["ORDER_ITEM_NOT_INVENTORY", /no están vinculados al inventario/], ["PRICE_REQUIRED", /no tiene precio configurado/]] as const) {
    const api = await serve(async () => { throw new Error(code); });
    try {
      const { status, body } = await api.post();
      assert.deepEqual([status, body.success, body.error], [400, false, code]);
      assert.match(body.message, words);
      assert.doesNotMatch(body.message, /[A-Z]{3,}_[A-Z_]+/, "no code in the message");
    } finally { await api.close(); }
  }
});

test("C-5: a different price answers with the price of the order and today's, as text", async () => {
  const lines = [{ productName: "Forro · Negro", quantity: 2, orderPrice: "40000", currentPrice: "50000" }];
  const api = await serve(async () => { throw new OrderPriceDifferenceError(lines); });
  try {
    const { status, body } = await api.post();
    assert.deepEqual([status, body], [409, { success: false, error: "PRICE_DIFFERENCE_REQUIRES_CONFIRMATION", message: "El precio de un producto cambió desde que se hizo el pedido. Confirma que la venta conserva el precio del pedido.", lines }]);
  } finally { await api.close(); }
});
