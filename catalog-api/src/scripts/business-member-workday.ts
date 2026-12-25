import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { isolationFixture, Who } from "./business-isolation-fixture";
import { op } from "./privacy-fixture";

type Fixture = Awaited<ReturnType<typeof isolationFixture>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers, read field by field.
type Any = any;

/**
 * A-1c: a whole day of work of one person in a business, by HTTP and over things of its own, so that it writes every column that says who did
 * something (verify-business-members-postgres reads them later). It covers what the walk of the endpoints cannot: that one goes through the
 * seeded data once, and many writes there stop at a version that has already changed.
 */
export async function workday(f: Fixture, who: Who, ids: Record<string, string>, send: Fixture["call"] = f.call) {
  const { db, services } = f, reason = "Motivo de la prueba", cash = (amount: string) => ({ method: "CASH", amount });
  const go = async (route: string, body?: object | FormData): Promise<Any> => {
    const answer = await send(who, route, route.split(" ")[1]!, body);
    assert.ok(answer.status < 300, `${route} ${answer.status} ${answer.text.slice(0, 300)}`);
    const value = answer.text.startsWith("{") ? JSON.parse(answer.text) : null; return value?.result ?? value;
  };
  const o = () => ({ operationId: randomUUID() }), business = who.business!, today = services.today;

  // Dictionary, products and compatibilities.
  await go("POST /device-brands", { ...o(), name: "Marca del equipo" });
  const brand = (await db.deviceBrand.findFirstOrThrow({ where: { ownerId: business, names: { some: { label: "Marca del equipo" } } } })).id;
  await go("POST /device-models", { ...o(), brandId: brand, name: "Modelo del equipo" });
  const model = (await db.deviceModel.findFirstOrThrow({ where: { ownerId: business, brandId: brand } })).id;
  await go("POST /inventory/products/quick", { ...op(), product: { name: "Funda del equipo" }, variants: ["Rojo", "Azul"].map(value => ({ sku: `EQ-${value.toUpperCase()}`, attributes: [{ name: "Color", value }], price: "20000", cost: "9000", initialStock: 20 })) });
  await go("POST /inventory/products/quick", { ...op(), product: { name: "Pantalla del equipo", internalUse: true }, variants: [{ sku: "EQ-PANTALLA", attributes: [{ name: "Tipo", value: "Original" }], price: "0", cost: "5000", initialStock: 5 }] });
  const item = async (sku: string) => db.inventoryItem.findFirstOrThrow({ where: { userId: business, sku } }), [red, blue] = [(await item("EQ-ROJO")).id, (await item("EQ-AZUL")).id];
  await go(`POST /inventory/items/${red}/compatibilities`, { ...o(), expectedSetVersion: 0, modelId: model });
  const fits = await db.itemCompatibility.findFirstOrThrow({ where: { ownerId: business, set: { inventoryItemId: red } }, include: { set: true } });
  await go(`PATCH /inventory/items/${red}/compatibilities/${fits.id}`, { ...o(), expectedSetVersion: fits.set.version, expectedVersion: fits.version, status: "VERIFIED", evidenceType: "SELLER_TEST", evidenceReference: "Probado en el mostrador" });
  // A variant with history and without stock: it is archived, not deleted.
  await go(`POST /inventory/items/${blue}/movements`, { key: randomUUID(), type: "OUT", quantity: 20, reason });
  await go(`POST /inventory/variants/${blue}/remove`, { ...op(), expectedAction: "ARCHIVE", expectedStockVersion: (await item("EQ-AZUL")).stockVersion });

  // The old routes of Inventario, the free batches and what is exported.
  const old = randomUUID(); await go("POST /inventory/items", { id: old, name: "Suelto del equipo", sku: "EQ-SUELTO", minimumStock: 0 });
  await go(`PATCH /inventory/items/${old}`, { expectedVersion: 1, name: "Suelto", sku: "EQ-SUELTO", minimumStock: 2 });
  await go(`PUT /inventory/items/${old}/commercial-terms`, { expectedVersion: null, unitSalePrice: "1000", referenceUnitCost: null });
  await go("POST /inventory/batches", { id: randomUUID(), source: "GRID", totalRows: 1, reason });
  await go("GET /inventory/export?q=&format=csv&limit=100"); await go("GET /inventory/imports/export?file=1");

  // Customers: one that is anonymized and one that buys on credit.
  const customer = async (fullName: string, phone: string) => { await go("POST /customers", { fullName, phone }); return db.customer.findFirstOrThrow({ where: { ownerId: business, fullName } }); };
  const gone = await customer("Cliente que se va", "3005550199"); await go(`POST /customers/${gone.id}/anonymize`, { confirmation: "ANONIMIZAR" });
  const buyer = await customer("Cliente del equipo", "3005550188");
  const sale = async (credit: boolean) => {
    const draft = await go("POST /sales", { ...op(), customerId: buyer.id }), id = (draft.sale ?? draft).id, version = async () => (await db.sale.findUniqueOrThrow({ where: { id } })).version;
    await go(`PATCH /sales/${id}`, { ...o(), expectedVersion: await version(), lines: [{ inventoryItemId: red, quantity: 2, unitDiscount: "0" }] });
    await go(`POST /sales/${id}/confirm`, { ...op(), expectedVersion: await version(), payments: credit ? [] : [cash("40000")] });
    await go(`POST /sales/${id}/deliver`, { ...op(), expectedVersion: await version(), ...(credit ? { creditAmount: "40000" } : {}) });
    return { id, version, line: (await db.saleLine.findFirstOrThrow({ where: { saleId: id } })).id };
  };
  const paid = await sale(false), owed = await sale(true);
  await go(`POST /sales/${owed.id}/due-date`, { ...op(), expectedVersion: await owed.version(), dueDate: services.addDays(today, 40), reason });
  await go(`POST /customers/${buyer.id}/receipts`, { ...op(), ...cash("5000"), saleId: owed.id });
  await go("PUT /receivables/settings", { defaultTermDays: 20 });
  // A claim that is answered, and a return.
  await go(`POST /sales/${paid.id}/claims`, { ...o(), saleLineId: paid.line, customerReason: reason, confirmOutOfWarranty: true, outOfWarrantyReason: reason });
  const claim = await db.warrantyClaim.findFirstOrThrow({ where: { ownerId: business, saleId: paid.id } });
  await go(`POST /sales/${paid.id}/claims/${claim.id}/reject`, { ...o(), expectedVersion: claim.version, reason });
  await go(`POST /sales/${owed.id}/returns`, { ...op(), expectedVersion: await owed.version(), reason, lines: [{ saleLineId: owed.line, receivedQuantity: 1, resellableQuantity: 1, damagedQuantity: 0 }] });

  // Orders of the store: the customer of one, the status of another, and two that are cleaned up.
  const order = async (customerName = "Comprador") => (await db.order.create({ data: { catalogId: ids.store!, customerName, customerPhone: buyer.phone, total: 20000, items: { create: { inventoryItemId: red, productName: "Funda", quantity: 1, unitPrice: 20000, subtotal: 20000 } as Any } } })).id;
  const first = await order(), second = await order("Comprador que se arrepiente"), third = await order();
  // Cleaning up an order deletes its receipt of the customer: this one stays.
  await go(`POST /orders/${third}/customer-confirm`, { ...o(), action: "USE_EXISTING", customerId: buyer.id, phone: buyer.phone });
  await go(`PATCH /orders/${first}`, { status: "CONFIRMED" }); await go(`PATCH /orders/${first}`, { status: "CANCELLED" });
  await go(`POST /orders/${first}/anonymize`, { confirmation: "ANONIMIZAR", clientDataReviewed: true, redactProductNames: false, redactSellerFields: [] });
  await go(`DELETE /orders/${second}`, { confirmation: "ELIMINAR", customerName: "Comprador que se arrepiente" });
  await go("PUT /store/publication", { ...op(), published: false });

  // Servicio técnico: an order with a part and a photo.
  await go("POST /service-orders", { ...op(), type: "REPAIR", customerId: buyer.id, device: { modelId: model }, reportedFault: "No enciende", unlock: { kind: "PIN", value: "2580" } });
  const repair = await db.serviceOrder.findFirstOrThrow({ where: { ownerId: business, customerId: buyer.id } });
  await go(`POST /service-orders/${repair.id}/parts`, { ...o(), expectedVersion: repair.version, itemId: (await item("EQ-PANTALLA")).id, quantity: 1 });
  await go(`POST /service-orders/${repair.id}/estimate`, { ...o(), expectedVersion: repair.version + 1, amount: "90000", note: "Según la placa" });
  const photo = new FormData(); for (const [key, value] of Object.entries(op())) photo.set(key, value); photo.set("image", new Blob([f.png], { type: "image/png" }), "a.png");
  await go(`POST /service-orders/${repair.id}/photos`, photo); await go(`POST /service-orders/${repair.id}/unlock/view`, {});
  // Gastos, compras y ajustes.
  await go("POST /expense-categories", { ...op(), name: "Del equipo" }); await go("POST /expenses/scheduled/sync", {});
  await go("POST /suppliers", { ...op(), name: "Proveedor del equipo" });
}
