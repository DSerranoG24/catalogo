// Inventario I-10 (docs/inventory-v2-contract.md, 9.15): the pure rules of «También sirve para» in the panel.
import assert from "node:assert/strict";
import { COMPATIBILITY_MAX, addedText, compactKey, confirmedText, storeNote, createBody, historyText, limitText, modelLabel, parseCompatibilityAdd, parseCompatibilityHistory, parseCompatibilityRemove,
  parseCompatibleModels, parseDeviceSuggest, parseMatchedModels, servesForText, suggestionOptions } from "../lib/item-compatibilities-ui.mjs";
import { parseProduct } from "../lib/inventory-v2-ui.mjs";

const a37 = { modelId: "m1", name: "Galaxy A37", brand: "Samsung", pending: false }, a37b = { modelId: "m2", name: "A37", brand: "Samsung", pending: false };

// Labels and «sirve para».
assert.deepEqual([modelLabel(a37), modelLabel(a37b), modelLabel({ name: "Samsung A16", brand: "samsung" }), modelLabel({ name: "X", brand: "" })], ["Samsung Galaxy A37", "Samsung A37", "Samsung A16", "X"]);
assert.deepEqual([servesForText([]), servesForText(["A37"]), servesForText(["A37", "A37", "A57"]), servesForText(["A16", "A37", "A57"])], ["", "Sirve para A37", "Sirve para A37 y A57", "Sirve para A16, A37 y A57"]);

// An old PENDING one: «sin confirmar», out of the store until «Confirmar»; an API without `pending` means confirmed.
assert.deepEqual(parseCompatibleModels([{ ...a37, pending: true }, { modelId: "m3", name: "A16" }]).map(model => model.pending), [true, false]);
assert.deepEqual([storeNote([]), storeNote([a37]), storeNote([a37, { ...a37b, pending: true }]), storeNote([{ ...a37, pending: true }])],
  ["", "Se ve en la tienda: la encuentran por estos modelos y sus otros nombres.", "Se ve en la tienda, salvo los modelos sin confirmar.", "Los modelos sin confirmar no se ven en la tienda: confírmalos para que se vean."]);
assert.equal(confirmedText("Samsung Galaxy A37"), "Samsung Galaxy A37 confirmado: ya se ve en la tienda.");

// Parsers: an API before I-10 sends none (empty lists); bad entries are dropped.
assert.deepEqual([parseCompatibleModels(undefined), parseMatchedModels(null), parseCompatibleModels([a37, { name: "x" }, 3]), parseMatchedModels(["A37", 4])], [[], [], [{ ...a37 }], ["A37"]]);
const variant = { id: "v", productId: "p", name: "Forro · Negro", sku: "F-N", barcode: null, attributes: [], condition: "NEW", warrantyDays: 0, stock: 1, minimumStock: 0, dataVersion: 1, stockVersion: 1, price: null, cost: null, termsVersion: null };
const product = { id: "p", name: "Forro", kind: "QUANTITY", status: "ACTIVE", version: 1, brand: null, description: null, category: null, primaryImage: null, summary: { variantCount: 1, stock: 1, minPrice: null, maxPrice: null, withoutPrice: 1 } };
assert.deepEqual(parseProduct({ ...product, variants: [variant] }).variants[0].compatibleModels, [], "an API before I-10");
const parsed = parseProduct({ ...product, variants: [{ ...variant, compatibleModels: [a37], matchedModels: ["Galaxy A37"] }] }).variants[0];
assert.deepEqual([parsed.compatibleModels, parsed.matchedModels], [[a37], ["Galaxy A37"]]);

// Suggestions: the account's models first, «Crear» only when none has exactly that name (by name, alias or with the brand).
const suggest = parseDeviceSuggest({ result: { models: [{ ...a37, alias: "A37" }], proposal: { brand: "Samsung", model: "A37", brandExists: true } } });
assert.deepEqual(suggestionOptions("Samsung A37", suggest).create, null, "the alias is the same model");
assert.deepEqual(suggestionOptions("galaxy a37", suggest).create, null);
assert.deepEqual(suggestionOptions("A3", suggest), { models: [{ ...a37, alias: "A37" }], create: { brand: "Samsung", model: "A37", brandExists: true } });
assert.deepEqual(suggestionOptions("A37", suggest, ["m1"]).models, [], "the ones the variant has are not offered");
const empty = parseDeviceSuggest({ result: { models: [], proposal: { brand: "Samsung", model: "A99", brandExists: false } } });
assert.deepEqual(suggestionOptions("Samsung A99", empty).create, { brand: "Samsung", model: "A99", brandExists: false });
assert.equal(suggestionOptions("  ", empty).create, null);
assert.throws(() => parseDeviceSuggest({ result: { models: [{ name: "x" }], proposal: { brand: "", model: "" } } }), /No se pudo validar/);
assert.equal(compactKey("Gálaxy  A-37"), "galaxya37");

// Creating: brand and model on one line, both needed.
assert.deepEqual([createBody(" Samsung ", " Galaxy  A37 "), createBody("", "A37"), createBody("Samsung", " "), createBody("x".repeat(101), "A")], [{ brandName: "Samsung", modelName: "Galaxy A37" }, null, null, null]);

// Answers and messages.
const added = parseCompatibilityAdd({ result: { idempotent: false, result: { model: a37, created: { brand: false, model: true }, added: 12, alreadyThere: 2, variants: [{ id: "v", compatibleModels: [a37] }] } } });
assert.equal(addedText(added), "12 variantes ahora sirven para Samsung Galaxy A37. Creamos el modelo Samsung Galaxy A37. 2 ya lo tenían.");
assert.equal(addedText({ ...added, added: 1, alreadyThere: 0, created: { brand: false, model: false } }, "Samsung A37"), "Una variante ahora sirve para Samsung A37.");
assert.equal(addedText({ ...added, added: 0, alreadyThere: 1 }), "Esa variante ya servía para Samsung Galaxy A37.");
assert.deepEqual(parseCompatibilityRemove({ result: { result: { removed: true, variant: { id: "v", compatibleModels: [] } } } }), { removed: true, variant: { id: "v", compatibleModels: [] } });
const history = parseCompatibilityHistory({ result: { items: [{ id: "e1", occurredAt: "2026-12-11T10:00:00.000Z", action: "REMOVED", model: "Galaxy A37" }, { id: "e2", occurredAt: "2026-12-10T10:00:00.000Z", action: "ADDED", model: "Galaxy A37" }], hasMore: false } });
assert.deepEqual(history.items.map(historyText), ["Quitaste Galaxy A37", "Agregaste Galaxy A37"]);
assert.throws(() => parseCompatibilityHistory({ result: { items: [{ id: "e", occurredAt: "x", action: "VERIFIED", model: "A" }], hasMore: false } }), /historial/);
assert.equal(COMPATIBILITY_MAX, 100);
assert.equal(limitText(101), "Elegiste 101 variantes. Puedes agregar un modelo a hasta 100 a la vez.");
console.log("I-10 «También sirve para» (panel): ok");
