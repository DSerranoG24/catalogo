// Inventario I-10 (docs/inventory-v2-contract.md, 9.15): the pure rules of «También sirve para» in the panel.
import assert from "node:assert/strict";
import { COMPATIBILITY_MAX, addedText, compactKey, confirmedText, storeNote, createBody, historyText, limitText, modelLabel, parseCompatibilityAdd, parseCompatibilityHistory, parseCompatibilityRemove,
  parseCompatibleModels, parseDeviceSuggest, parseMatchedModels, servesForText, suggestionOptions } from "../lib/item-compatibilities-ui.mjs";
import { applyResolved, foldName, isModelList, knownModel, localProposal, modelsProblem, modelsSummary, modelsSummaryText, MODELS_MAX, namedModel, newModelsText, parseResolvedModels, pastedModels, pickedModel, replaceModel,
  splitModelNames, textsToCheck } from "../lib/quick-models-ui.mjs";
import { blankRow, createdMessage, listRequest, listRow, quickRequest } from "../lib/inventory-quick-ui.mjs";
import { inventoryFailure } from "../lib/inventory-v2-ui.mjs";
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

// ---- I-10b (contract 9.16): the models in «Nuevo producto» and «Agregar variantes» ----
const samsung = { modelId: "a37", name: "Galaxy A37", brand: "Samsung" };
assert.deepEqual(splitModelNames(" Samsung A37,  samsung  á37 ;iPhone 13\n,"), ["Samsung A37", "iPhone 13"], "commas, semicolons and lines; a repeat without capitals nor accents once");
assert.notEqual(foldName("Galaxy S20"), foldName("Galaxy S20+"), "signs count");
assert.deepEqual([isModelList("Samsung A37"), isModelList("A37, A57"), isModelList("A37\n")], [false, true, false]);
assert.deepEqual(localProposal("Motorola Moto G54"), { brand: "Motorola", model: "Moto G54" });
// Pasted: checked against the account's models; known, new (first word = brand) or without brand.
let chips = pastedModels("samsung a37, Motorola G54, A99");
assert.deepEqual(chips.map(model => model.state), ["checking", "checking", "checking"]);
const texts = textsToCheck([chips, pastedModels("SAMSUNG A37")]);
assert.deepEqual(texts.map(foldName), ["samsung a37", "motorola g54", "a99"], "each text once");
const answers = parseResolvedModels({ result: { rows: [{ name: texts[0], model: samsung, proposal: { brand: "Samsung", model: "a37" } }, { name: texts[1], model: null, proposal: { brand: "Motorola", model: "G54" } }, { name: texts[2], model: null, proposal: { brand: "", model: "A99" } }] } }, texts);
chips = applyResolved(chips, answers);
assert.deepEqual(chips.map(model => [model.label, model.state, model.model]), [["Samsung Galaxy A37", "known", { modelId: "a37" }], ["Motorola G54", "new", { brandName: "Motorola", modelName: "G54" }], ["A99", "noBrand", null]]);
assert.equal(applyResolved(chips, answers), chips, "nothing to check: the same list");
assert.throws(() => parseResolvedModels({ result: { rows: [] } }, texts), /modelos/);
assert.equal(modelsProblem(chips), "Escribe la marca de «A99».");
// The brand, written once, goes wherever that model is; a model named by the owner that exists becomes the account's.
const fixed = replaceModel(chips, chips[2].key, namedModel("Samsung", "A99", "checking"));
assert.deepEqual([fixed[2].label, fixed[2].state, replaceModel(chips, "otro", fixed[2]) === chips], ["Samsung A99", "checking", true]);
assert.deepEqual(applyResolved(fixed, new Map([["samsung a99", { model: samsung, proposal: { brand: "Samsung", model: "A99" } }]])).map(model => model.label), ["Samsung Galaxy A37", "Motorola G54"], "the same model once");
assert.equal(applyResolved(fixed, new Map([["samsung a99", { model: null, proposal: { brand: "x", model: "y" } }]]))[2].label, "Samsung A99", "the brand and model written by the owner stay");
assert.equal(pickedModel({ model: { modelId: "a37" }, label: "Samsung Galaxy A37" }).state, "known");
assert.equal(pickedModel({ model: { brandName: "Samsung", modelName: "A99" }, label: "Samsung A99" }).state, "checking");
// What is created: row and common together, the same model once.
const ready = chips.slice(0, 2), all = [namedModel("MOTOROLA", "g54"), namedModel("Xiaomi", "Note 13")];
const summary = modelsSummary([ready, [], [ready[0]]], all);
assert.deepEqual(summary, { added: 3 + 2 + 3, models: 3, created: ["Motorola G54", "Xiaomi Note 13"], checking: false });
assert.equal(modelsSummaryText(summary), "8 compatibilidades con 3 modelos.");
assert.equal(newModelsText(summary.created), "2 modelos nuevos: Motorola G54, Xiaomi Note 13.");
assert.equal(modelsSummaryText(modelsSummary([[knownModel(samsung)]])), "1 compatibilidad con 1 modelo que ya tienes.");
assert.equal(modelsSummaryText(modelsSummary([[]])), "");
const some = (count, letter) => Array.from({ length: count }, (_, i) => namedModel("M", `${letter}${i}`));
// I-14: 30 per variant (10 before).
assert.equal(MODELS_MAX, 30);
assert.equal(modelsProblem(some(27, "a"), some(5, "b")), "Máximo 30 modelos por variante: son 32, contando los que van para todas. Quita 2.");
assert.equal(modelsProblem(some(31, "a")), "Máximo 30 modelos por variante: son 31. Quita 1.");
assert.deepEqual([modelsProblem(some(27, "a"), some(3, "b")), modelsProblem(some(30, "a")), modelsProblem(some(30, "a"), some(30, "a"))], [null, null, null], "30, or the same ones in both places, fit");
// The bodies: only what is used; what is missing stops the creation with its text in the row.
const common = { price: "25.000", cost: "", minimumStock: "0", initialStock: "0", warrantyDays: "0", condition: "NEW" };
const form = { mode: "new", kind: "QUANTITY", name: "Forro", attributeName: "Modelo", common };
let request = listRequest({ ...form, rows: [listRow(common, { name: "A36", sku: "A", models: ready }), listRow(common, { name: "A56", sku: "B" })], forAll: all.slice(1) });
assert.deepEqual([request.body.variants[0].compatibleModels, "compatibleModels" in request.body.variants[1], request.body.compatibleModelsForAll], [[{ modelId: "a37" }, { brandName: "Motorola", modelName: "G54" }], false, [{ brandName: "Xiaomi", modelName: "Note 13" }]]);
request = listRequest({ ...form, rows: [listRow(common, { name: "A36", sku: "A" })] });
assert.deepEqual(Object.keys(request.body), ["product", "variants"], "without models, the body of always");
request = listRequest({ ...form, rows: [listRow(common, { name: "A36", sku: "A", models: chips })] });
assert.deepEqual([request.body, Object.values(request.rowErrors)], [null, [["Escribe la marca de «A99»."]]]);
request = listRequest({ ...form, rows: [listRow(common, { name: "A36", sku: "A", models: pastedModels("X 1") })] });
assert.deepEqual([request.body, Object.values(request.pending)], [null, [["Espera un momento: se están comprobando los modelos."]]]);
assert.equal(listRequest({ ...form, rows: [listRow(common, { name: "A36", sku: "A" })], forAll: chips.slice(2) }).errors[0], "Todas sirven también para: Escribe la marca de «A99».");
assert.equal(blankRow(listRow(common, { models: ready })), false, "a row with only models is not empty");
const combined = quickRequest({ mode: "add", kind: "QUANTITY", attributes: [], common, rows: [{ key: "k", attributes: [], price: "1.000", cost: "", minimumStock: "0", initialStock: "0", sku: "A", barcode: "", touched: [], skuEdited: true, skuState: null }], forAll: all });
assert.deepEqual([combined.body.compatibleModelsForAll.length, "product" in combined.body], [2, false], "also with the combinations");
assert.match(createdMessage("QUANTITY", { variants: 2, stock: 3 }, "new", { added: 8 }), /en existencia\. Quedaron 8 compatibilidades en «También sirve para»\.$/);
assert.match(inventoryFailure({ status: 400, code: "MODEL_LIMIT" }).detail, /^Máximo 30 modelos por variante.*contando/);
console.log("I-10b «También sirve para» al crear: ok");
