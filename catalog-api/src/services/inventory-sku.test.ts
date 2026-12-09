import assert from "node:assert/strict";
import test from "node:test";
import { freeSku, nameCode, skuBase, skuBases, suggestSkus, valueCode } from "./inventory-sku";

test("SKU: short forms of the name and of each value, without accents, in capitals", () => {
  assert.equal(nameCode("Forro iPhone 13 Pro"), "FORIP13PR");
  assert.equal(nameCode("Cargador  rápido 20W"), "CARRA20W");
  assert.equal(nameCode("¡¿?!"), "SKU");
  assert.equal(valueCode("Mármol negro"), "MARN");
  assert.equal(valueCode("Transparente"), "TRAN");
  assert.equal(valueCode("128 GB"), "128G");
  assert.equal(valueCode("Silicona azul cielo"), "SILAC");
  assert.equal(skuBase("Forro iPhone 13 Pro", [{ value: "Mármol negro" }]), "FORIP13PR-MARN");
  assert.equal(skuBase("Samsung A15", [{ value: "Negro" }, { value: "128 GB" }]), "SAMA15-NEGR-128G");
  assert.equal(skuBase("Vidrio", []), "VID");
  assert.ok(skuBase("x".repeat(200), Array.from({ length: 3 }, () => ({ value: "y".repeat(80) }))).length <= 80);
});

test("SKU: a taken base gets -2, -3…, ignoring case, and never passes 80 characters", () => {
  assert.equal(freeSku("FOR-MARN", new Set()), "FOR-MARN");
  assert.equal(freeSku("FOR-MARN", new Set(["FOR-MARN"])), "FOR-MARN-2");
  assert.equal(freeSku("for-marn", new Set(["FOR-MARN", "FOR-MARN-2"])), "for-marn-3");
  const long = "A".repeat(80);
  assert.equal(freeSku(long, new Set([long])), `${"A".repeat(78)}-2`);
});

test("SKU suggestions: the account and the list itself are collisions; written SKUs are checked, not replaced", () => {
  const rows = [
    { attributes: [{ value: "Negro" }] }, { attributes: [{ value: "Negro" }] }, // the same base twice in the list
    { attributes: [{ value: "Azul" }] },                                         // taken in the account
    { attributes: [{ value: "Rojo" }], sku: "MIO-1" },                            // written and free
    { attributes: [{ value: "Verde" }], sku: "forro-azul" },                      // written and taken (case does not matter)
    { attributes: [{ value: "Gris" }], sku: "DOBLE" }, { attributes: [{ value: "Gris claro" }], sku: "doble" }, // written twice
    { attributes: [{ value: "Rosa" }] },                                         // its base was written by hand above: avoided
  ];
  const taken = new Set(["FOR-AZUL", "FORRO-AZUL", "FOR-NEGR"]);
  const result = suggestSkus("Forro", [...rows.slice(0, 7), { attributes: [{ value: "Rosa" }] }], taken);
  assert.deepEqual(result.map(row => row.sku), ["FOR-NEGR-2", "FOR-NEGR-3", "FOR-AZUL-2", "MIO-1", "FORRO-AZUL", "DOBLE", "DOBLE", "FOR-ROSA"]);
  assert.deepEqual(result.map(row => [row.generated, row.available, row.reason]), [
    [true, true, null], [true, true, null], [true, true, null], [false, true, null], [false, false, "TAKEN"], [false, false, "REPEATED"], [false, false, "REPEATED"], [true, true, null]]);
  assert.deepEqual(suggestSkus("Forro", [{ attributes: [{ value: "Rosa" }] }, { attributes: [], sku: "FOR-ROSA" }], new Set()).map(row => row.sku), ["FOR-ROSA-2", "FOR-ROSA"]);
  assert.deepEqual(skuBases("Forro", rows.slice(0, 3)), ["FOR-NEGR", "FOR-AZUL"]);
});
