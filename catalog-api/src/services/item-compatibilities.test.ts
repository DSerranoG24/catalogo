import assert from "node:assert/strict";
import test from "node:test";
import { compatibleView, matchedModels, modelMatches, SIMPLE_EVIDENCE, SIMPLE_REMOVAL_REASON, splitDeviceName, storeLabels } from "./item-compatibilities";

// I-10 (docs/inventory-v2-contract.md, 9.15): «También sirve para».
test("I-10: «Samsung A37» proposes brand Samsung and model A37; one word has no brand", () => {
  assert.deepEqual(splitDeviceName("  Samsung   Galaxy  A37 "), { brand: "Samsung", model: "Galaxy A37" });
  assert.deepEqual(splitDeviceName("Samsung A37"), { brand: "Samsung", model: "A37" });
  assert.deepEqual(splitDeviceName("A37"), { brand: "", model: "A37" });
  assert.deepEqual(splitDeviceName("   "), { brand: "", model: "" });
});

test("I-10: a search names a model by its name or an alias, without accents nor spaces, with or without the brand", () => {
  const a37 = { modelId: "m", name: "Galaxy A37", brand: "Samsung", labels: ["Galaxy A37", "A37 5G"], pending: false };
  for (const q of ["A37", "a 37", "galaxy a37", "samsung a37", "A37 5g", "Gálaxy"]) assert.equal(modelMatches(a37, q), true, q);
  for (const q of ["A36", "iphone", "", "  "]) assert.equal(modelMatches(a37, q), false, q);
  const a36 = { ...a37, modelId: "n", name: "Galaxy A36", labels: ["Galaxy A36"] };
  assert.deepEqual(matchedModels([a36, a37], "A37"), ["Galaxy A37"]);
  assert.deepEqual(matchedModels([a36, a37], "galaxy"), ["Galaxy A36", "Galaxy A37"]);
  assert.deepEqual(matchedModels([a36, a37], undefined), []);
  assert.deepEqual(compatibleView(a37), { modelId: "m", name: "Galaxy A37", brand: "Samsung", pending: false });
  assert.deepEqual(compatibleView({ ...a37, pending: true }).pending, true);
});

test("I-10: the store searches a model by its names and also with the brand before them, once", () => {
  assert.deepEqual(storeLabels({ brand: "Samsung", labels: ["Galaxy A37", "A37"] }), ["Galaxy A37", "A37", "Samsung Galaxy A37", "Samsung A37"]);
  assert.deepEqual(storeLabels({ brand: "Samsung", labels: ["Samsung Galaxy A37", "samsung a37"] }), ["Samsung Galaxy A37", "samsung a37"]);
  assert.deepEqual(storeLabels({ brand: "", labels: ["A37"] }), ["A37"]);
});

test("I-10: the evidence and the reason fit the rules of the base (verified needs a note; a withdrawal, 3 characters or more)", () => {
  assert.equal(SIMPLE_EVIDENCE.evidenceType, "SELLER_TEST");
  assert.ok(SIMPLE_EVIDENCE.note.trim().length > 0 && SIMPLE_EVIDENCE.note.length <= 1000);
  assert.ok(SIMPLE_REMOVAL_REASON.trim().length >= 3 && SIMPLE_REMOVAL_REASON.length <= 500);
});
