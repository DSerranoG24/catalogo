import assert from "node:assert/strict";
import test from "node:test";
import { planBucketAction } from "./inventory-v2";
import { bucketActionSchema } from "../schemas/inventory-v2.schema";
import { adjustPrice, attributeColumns, attributesOf, canonicalRequest, defaultWarrantyDays, planCompatibilityCopies, searchNormalize, searchTerms, variantName } from "./inventory-v2";
import { bulkPriceSchema, createProductSchema, groupVariantsSchema, productListSchema, updateVariantSchema } from "../schemas/inventory-v2.schema";
import { searchSql } from "../repositories/inventory-v2.repository";

test("variant name, attributes and warranty defaults follow the contract", () => {
  assert.equal(variantName("Forro iPhone 13 Pro", [{ name: "Diseño", value: "Mármol negro" }]), "Forro iPhone 13 Pro · Mármol negro");
  assert.equal(variantName("Cargador 20 W", []), "Cargador 20 W");
  const columns = attributeColumns([{ name: "Diseño", value: "Mármol" }, { name: "Color", value: "Negro" }]);
  assert.deepEqual(columns, { attribute1Name: "Diseño", attribute1Value: "Mármol", attribute2Name: "Color", attribute2Value: "Negro", attribute3Name: null, attribute3Value: null });
  assert.deepEqual(attributesOf(columns), [{ name: "Diseño", value: "Mármol" }, { name: "Color", value: "Negro" }]);
  assert.equal(defaultWarrantyDays("QUANTITY", "NEW"), 0);
  assert.equal(defaultWarrantyDays("SERVICE", "NEW"), 0);
  assert.equal(defaultWarrantyDays("UNIT", "NEW"), 180);
  assert.equal(defaultWarrantyDays("UNIT", "USED"), 30);
  assert.equal(defaultWarrantyDays("UNIT", "REFURBISHED"), 30);
});

test("search normalization matches the SQL function: «13pro», «iphone13pro», «marmol»", () => {
  assert.equal(searchNormalize("iPhone 13 Pro"), "iphone13pro");
  assert.equal(searchNormalize("13-PRO"), "13pro");
  assert.equal(searchNormalize("Mármol Ñandú"), "marmolnandu");
  assert.deepEqual(searchTerms("  iPhone 13   pro "), { compact: "iphone13pro", words: ["iphone", "13", "pro"] });
  assert.deepEqual(searchTerms("¿?"), { compact: "", words: [] });
  assert.equal(searchSql("owner", "¿?", 20), null, "nothing searchable: no query");
  const sql = searchSql("owner", "Mármol", 20)!;
  assert.ok(sql.values.includes("%marmol%") && sql.values.includes("%|marmol%") && sql.values.includes("MÁRMOL") && sql.values.includes("owner"));
  assert.match(sql.sql, /"searchKey" LIKE/);
  assert.doesNotMatch(sql.sql, /INSERT|UPDATE|DELETE/, "the search never writes");
});

test("bulk price: fixed, pesos and percent, rounded to whole pesos, never negative", () => {
  assert.equal(adjustPrice(25000n, { mode: "SET", price: "35000" }), 35000n);
  assert.equal(adjustPrice(null, { mode: "SET", price: "35000" }), 35000n);
  assert.equal(adjustPrice(25000n, { mode: "ADD", amount: "-5000" }), 20000n);
  assert.equal(adjustPrice(25000n, { mode: "ADD", amount: "-30000" }), null);
  assert.equal(adjustPrice(null, { mode: "ADD", amount: "100" }), "PRICE_REQUIRED");
  assert.equal(adjustPrice(null, { mode: "PERCENT", percent: "10" }), "PRICE_REQUIRED");
  assert.equal(adjustPrice(25000n, { mode: "PERCENT", percent: "10" }), 27500n);
  assert.equal(adjustPrice(25000n, { mode: "PERCENT", percent: "-20" }), 20000n);
  assert.equal(adjustPrice(999n, { mode: "PERCENT", percent: "12.5" }), 1124n, "1123.875 rounds to 1124");
  assert.equal(adjustPrice(10n, { mode: "PERCENT", percent: "5" }), 11n, "10.5 rounds half up");
  assert.equal(adjustPrice(10n, { mode: "PERCENT", percent: "4.99" }), 10n);
  assert.equal(adjustPrice(25000n, { mode: "PERCENT", percent: "-100" }), 0n);
  assert.equal(adjustPrice(9223372036854775807n, { mode: "ADD", amount: "1" }), null);
  assert.ok(bulkPriceSchema.safeParse({ operationId: crypto.randomUUID(), items: [{ itemId: crypto.randomUUID(), expectedTermsVersion: 1 }], change: { mode: "PERCENT", percent: "-101" } }).success === false);
  assert.ok(bulkPriceSchema.safeParse({ operationId: crypto.randomUUID(), items: [{ itemId: crypto.randomUUID(), expectedTermsVersion: null }], change: { mode: "PERCENT", percent: "12.345" } }).success === false);
  const id = crypto.randomUUID();
  assert.ok(bulkPriceSchema.safeParse({ operationId: crypto.randomUUID(), items: [{ itemId: id, expectedTermsVersion: 1 }, { itemId: id, expectedTermsVersion: 1 }], change: { mode: "SET", price: "1" } }).success === false, "no repeated variants");
  assert.ok(bulkPriceSchema.safeParse({ operationId: crypto.randomUUID(), items: [{ itemId: id, expectedTermsVersion: 1 }], change: { mode: "SET", price: "1.5" } }).success === false, "whole pesos only");
});

test("idempotency hash ignores requestId and operationId and the order of keys", () => {
  assert.equal(canonicalRequest({ b: 1, a: { d: [1, 2], c: "x" }, requestId: "r1", operationId: "o1" }), canonicalRequest({ operationId: "o2", a: { c: "x", d: [1, 2] }, b: 1, requestId: "r2" }));
  assert.notEqual(canonicalRequest({ a: 1 }), canonicalRequest({ a: 2 }));
});

test("schemas: strict bodies, attributes unique, cost needs a price, only QUANTITY fields", () => {
  const operationId = crypto.randomUUID();
  const variant = { sku: "fip13p-mn", attributes: [{ name: "Diseño", value: "Mármol negro" }], price: "35000", cost: "17000" };
  const parsed = createProductSchema.parse({ operationId, name: "Forro iPhone 13 Pro", variant });
  assert.equal(parsed.variant.sku, "FIP13P-MN");
  assert.equal(parsed.variant.condition, "NEW");
  assert.equal(parsed.variant.minimumStock, 0);
  assert.equal(parsed.variant.warrantyDays, undefined, "filled by the rule when absent");
  assert.equal(createProductSchema.safeParse({ operationId, name: "x", variant: { ...variant, kind: "UNIT" } }).success, false, "no kind in I-2");
  assert.equal(createProductSchema.safeParse({ operationId, name: "x", kind: "BUNDLE", variant }).success, false, "only QUANTITY, UNIT (I-5a) and SERVICE (I-7)");
  assert.equal(createProductSchema.safeParse({ operationId, name: "x", variant: { ...variant, price: null, cost: "1" } }).success, false, "cost needs a price");
  assert.equal(createProductSchema.safeParse({ operationId, name: "x", variant: { ...variant, attributes: [{ name: "Color", value: "a" }, { name: "color", value: "b" }] } }).success, false);
  assert.equal(createProductSchema.safeParse({ operationId, name: "x", variant: { ...variant, barcode: "con espacio" } }).success, false);
  assert.equal(updateVariantSchema.safeParse({ operationId, expectedDataVersion: 2, terms: { expectedVersion: null, price: "1", cost: null }, stock: 4 }).success, false, "stock moves only with movements");
  assert.equal(groupVariantsSchema.safeParse({ operationId, expectedVersion: 1, variants: [] }).success, false);
  assert.deepEqual(productListSchema.parse({ lowStock: "true", status: "all" }), { q: "", lowStock: true, status: "all", section: "inventory", page: 1 });
  assert.equal(productListSchema.safeParse({ unknown: "1" }).success, false);
});

test("grouping copies the union of active compatibilities, VERIFIED first, and reports rejected ones", () => {
  const at = (n: number) => new Date(Date.UTC(2026, 0, n));
  const rows = [
    { id: "c1", itemId: "a", setId: "sa", modelId: "m13", status: "PENDING" as const, createdAt: at(1) },
    { id: "c2", itemId: "b", setId: "sb", modelId: "m13", status: "VERIFIED" as const, createdAt: at(2) },
    { id: "c3", itemId: "b", setId: "sb", modelId: "m14", status: "PENDING" as const, createdAt: at(3) },
    { id: "c4", itemId: "c", setId: "sc", modelId: "m14", status: "REJECTED" as const, createdAt: at(4) },
    { id: "c5", itemId: "c", setId: "sc", modelId: "m15", status: "WITHDRAWN" as const, createdAt: at(5) },
  ];
  const plan = planCompatibilityCopies(["c", "a", "b", "d"], rows);
  assert.deepEqual(plan.copies.map(copy => `${copy.itemId}:${copy.source.id}`), ["a:c3", "c:c2", "d:c2", "d:c3"]);
  assert.deepEqual(plan.conflicts, [{ itemId: "c", modelId: "m14", status: "REJECTED", sourceCompatibilityId: "c3" }]);
  assert.ok(!plan.copies.some(copy => copy.source.status === "REJECTED" || copy.source.status === "WITHDRAWN"), "only active compatibilities are copied");
});

test("I-4 buckets: each action of section 4 balances its rows against their own bucket; write-offs copy the loss", () => {
  const counters = { stock: 10, damagedStock: 3, atSupplierStock: 2 };
  const damage = planBucketAction(counters, "DAMAGE", 2, 12000n);
  assert.ok(!("error" in damage));
  assert.deepEqual(damage.rows, [{ bucket: "AVAILABLE", type: "TRANSFER", previousStock: 10, resultingStock: 8 }, { bucket: "DAMAGED", type: "TRANSFER", previousStock: 3, resultingStock: 5 }]);
  assert.deepEqual([damage.counters, damage.loss, damage.writeOff], [{ stock: 8, damagedStock: 5, atSupplierStock: 2 }, null, false], "a transfer has no loss");
  const send = planBucketAction(counters, "SEND_TO_SUPPLIER", 3, null);
  assert.ok(!("error" in send) && send.counters.damagedStock === 0 && send.counters.atSupplierStock === 5);
  const back = planBucketAction(counters, "RETURN_FROM_SUPPLIER", 2, null);
  assert.ok(!("error" in back) && back.counters.stock === 12 && back.counters.atSupplierStock === 0);
  const repair = planBucketAction(counters, "REPAIR", 1, null);
  assert.ok(!("error" in repair) && repair.counters.stock === 11 && repair.counters.damagedStock === 2);
  const writeOff = planBucketAction(counters, "WRITE_OFF", 3, 12000n);
  assert.ok(!("error" in writeOff));
  assert.deepEqual(writeOff.rows, [{ bucket: "DAMAGED", type: "OUT", previousStock: 3, resultingStock: 0 }]);
  assert.deepEqual(writeOff.loss, { unitCost: 12000n, total: 36000n });
  const noCost = planBucketAction(counters, "SUPPLIER_WRITE_OFF", 1, null);
  assert.ok(!("error" in noCost) && noCost.loss === null && noCost.writeOff, "without a cost: a write-off without loss");
  assert.deepEqual(planBucketAction(counters, "WRITE_OFF", 4, null), { error: "INSUFFICIENT_BUCKET_STOCK", bucket: "DAMAGED", available: 3 });
  assert.deepEqual(planBucketAction(counters, "DAMAGE", 11, null), { error: "INSUFFICIENT_BUCKET_STOCK", bucket: "AVAILABLE", available: 10 });
  assert.deepEqual(planBucketAction({ stock: 1, damagedStock: 2147483647, atSupplierStock: 0 }, "DAMAGE", 1, null), { error: "BUCKET_LIMIT", bucket: "DAMAGED", available: 2147483647 });
  const operationId = crypto.randomUUID();
  assert.equal(bucketActionSchema.safeParse({ operationId, action: "DAMAGE", quantity: 1, reason: "ok" }).success, false, "reason of 3 or more");
  assert.equal(bucketActionSchema.safeParse({ operationId, action: "DAMAGE", quantity: 0, reason: "Golpe" }).success, false);
  assert.equal(bucketActionSchema.safeParse({ operationId, action: "DAMAGE", quantity: 1, reason: "Golpe", supplierName: "Proveedor" }).success, false, "supplier only to or from the supplier");
  assert.equal(bucketActionSchema.safeParse({ operationId, action: "SEND_TO_SUPPLIER", quantity: 1, reason: "Garantía", supplierName: "Distribuidora X", supplierNote: "Guía 123" }).success, true);
  assert.equal(bucketActionSchema.safeParse({ operationId, action: "MOVE", quantity: 1, reason: "Golpe" }).success, false);
});
