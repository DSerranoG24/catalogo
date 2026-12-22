// Inventario I-10c (docs/inventory-v2-contract.md, 9.17): the pure rules of «Compatibilidades por modelo».
import assert from "node:assert/strict";
import { makeOwnModelPlan, OWN_MODEL_PATH, ownCheckBody, ownModelsLine, parseOwnCheck, parseOwnModels } from "../lib/model-compatibility-ui.mjs";
import { inventoryFailure } from "../lib/inventory-v2-ui.mjs";
import { applySummary, batchBody, batchKey, candidatesPath, categoriesOf, doubtful, filterRows, finished, groupByProduct, keepPlan, makePlan, makeRemovalPlan, mergeCandidates, overLimitText, parseBatch, parseCandidates, parseRemoval, removalBody, removalLine, removedLine, removes, planDone, planResult, planSize, readPlan, resultLine, rowState,
  summaryLine, withBatch } from "../lib/model-compatibility-ui.mjs";
import { applyResolved, dropModel, knownModel, namedModel, pastedModels } from "../lib/quick-models-ui.mjs";

const model = (modelId, name, pending = false) => ({ modelId, name, brand: "Samsung", pending });
const raw = (id, extra = {}) => ({ id, name: `Forro · ${id}`, sku: id.toUpperCase(), stock: 1, attributes: [{ name: "Modelo", value: `A36 ${id}` }], reasons: ["NAME"], product: { id: "p1", name: "Forros Silicona" }, category: { id: "c1", name: "Forros" }, compatibleModels: [], ...extra });
const page = (variants, extra = {}) => ({ result: { model: { modelId: null, name: "A36", brand: "Samsung" }, variants, total: variants.length, page: 1, pageSize: 200, hasMore: false, ...extra } });

assert.equal(candidatesPath({ brandName: "Samsung", modelName: "A36 & más" }, 2), "/inventory/compatibilities/candidates?brandName=Samsung&modelName=A36+%26+m%C3%A1s&page=2");
const parsed = parseCandidates(page([raw("a"), raw("b", { attributes: [], reasons: ["COMPATIBLE", "X"], category: null, product: { id: "p2", name: "Vidrio" } })]));
assert.deepEqual(parsed.variants.map(row => [row.label, row.reasons, row.category?.name ?? null]), [["A36 a", ["NAME"], "Forros"], ["Forro · b", ["COMPATIBLE"], null]]);
assert.deepEqual([["NAME"], ["NAME_5G"], ["NAME_5G", "COMPATIBLE"], ["COMPATIBLE"]].map(reasons => doubtful(parseCandidates(page([raw("x", { reasons })])).variants[0])), [false, true, false, false], "«5G» only by the name starts unticked");
for (const bad of [null, {}, page([{ id: "x" }]), page([], { hasMore: 1 })]) assert.throws(() => parseCandidates(bad), /No se pudo validar/);
assert.deepEqual(mergeCandidates(parsed.variants, parseCandidates(page([raw("b"), raw("c")])).variants).map(row => row.id), ["a", "b", "c"]);
assert.deepEqual(groupByProduct(parsed.variants).map(group => [group.name, group.rows.length]), [["Forros Silicona", 1], ["Vidrio", 1]]);
assert.deepEqual(categoriesOf(parsed.variants), [{ id: "c1", name: "Forros" }, { id: "none", name: "Sin categoría" }]);
assert.deepEqual([filterRows(parsed.variants, "", "none"), filterRows(parsed.variants, "p1", ""), filterRows(parsed.variants, "p1", "none")].map(rows => rows.map(row => row.id)), [["b"], ["a"], []]);

// What each variant gets: already there, «sin confirmar» (adding confirms it) and the limit of 30 (10 before I-14), with the ones it has.
const a37 = knownModel(model("m37", "A37")), a57 = namedModel("Samsung", "A57");
const rows = parseCandidates(page([raw("a"), raw("has", { compatibleModels: [model("m37", "A37")] }), raw("pending", { product: { id: "p2", name: "Mariposa" }, compatibleModels: [model("m37", "A37", true)] }),
  raw("almost", { compatibleModels: Array.from({ length: 29 }, (_, n) => model(`x${n}`, `X${n}`)) }), raw("full", { compatibleModels: Array.from({ length: 30 }, (_, n) => model(`x${n}`, `X${n}`)) }), raw("fullHas", { compatibleModels: [model("m37", "A37"), ...Array.from({ length: 29 }, (_, n) => model(`x${n}`, `X${n}`))] })])).variants;
assert.deepEqual(rows.map(row => { const state = rowState(row, [a37]); return [state.missing.length, state.overLimit]; }), [[1, false], [0, false], [1, false], [1, false], [1, true], [0, false]]);
let summary = applySummary(rows, [a37]);
assert.equal(summaryLine(summary.models[0]), "Se agregará Samsung A37 a 3 variantes de 2 productos. 2 ya lo tienen.");
assert.deepEqual(summary.overLimit.map(row => row.id), ["full"]);
assert.deepEqual([rowState(rows[3], [a37]).total, rowState(rows[4], [a37]).total], [30, 31], "29 + 1 fit; 30 + 1 is the 31st");
assert.equal(overLimitText(1), "1 variante queda fuera: con esto pasaría de 30 modelos en «También sirve para». Máximo 30 modelos por variante."); assert.ok(overLimitText(3, true).startsWith("3 variantes quedaron fuera: con esto pasarían"));
summary = applySummary(rows, [a37, a57]);
assert.deepEqual([summary.models.map(entry => entry.rows.map(row => row.id)), summary.overLimit.map(row => row.id)], [[["a", "pending"], ["a", "has", "pending"]], ["almost", "full", "fullHas"]], "with two models, one that does not fit leaves the variant out");
assert.equal(summaryLine(applySummary(rows.slice(1, 2), [a37]).models[0]), "No hay variantes a las que agregar Samsung A37. 1 ya lo tiene.");

// The batches: 100 variants each, keys from one base, always the same ones.
const base = "11111111-2222-4333-8444-abcdefabcdef";
assert.deepEqual([batchKey(base, 0), batchKey(base, 258)], ["11111111-2222-4333-8444-abcdefab0000", "11111111-2222-4333-8444-abcdefab0102"]);
for (const bad of [[base, -1], [base, 65536], ["x", 1]]) assert.throws(() => batchKey(...bad));
const many = parseCandidates(page(Array.from({ length: 250 }, (_, n) => raw(`v${n}`, { product: { id: `p${n % 5}`, name: `Forro ${n % 5}` } })))).variants;
let plan = makePlan({ base, account: "u1", source: "Samsung A36", summary: applySummary([...many, rows[1], rows[4]], [a37]) });
assert.deepEqual([plan.batches.map(batch => batch.itemIds.length), new Set(plan.batches.map(batch => batch.key)).size, planSize(plan), planDone(plan)], [[100, 100, 50], 3, 250, 0]);
assert.deepEqual(Object.keys(batchBody(plan.batches[0])), ["operationId", "itemIds", "model", "skipOverLimit"]); assert.deepEqual(batchBody(plan.batches[0]).model, { modelId: "m37" });
const answer = (added, already, overLimit = []) => parseBatch({ result: { result: { added, alreadyThere: already, overLimit, created: { model: false } } } });
assert.throws(() => parseBatch({ result: { result: { added: 1, alreadyThere: 0 } } }));

// Kept in the tab for its account; gone when it ends.
const store = new Map(), storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) };
plan = withBatch(withBatch(plan, answer(100, 0)), answer(98, 2)); keepPlan(storage, plan);
assert.deepEqual([planDone(plan), finished(plan)], [200, false]);
assert.deepEqual(readPlan(storage, "u1"), plan); assert.equal(readPlan(storage, "u2"), null, "not for another account");
assert.ok(!/fixture@|email/i.test([...store.values()].join()), "only ids and names of products");
plan = withBatch(plan, answer(49, 0, ["v249"])); keepPlan(storage, plan); assert.deepEqual([finished(plan), store.size], [true, 0]);
const result = planResult(plan);
assert.equal(resultLine(result.models[0]), "Se agregó Samsung A37 a 247 variantes de 5 productos. 3 ya lo tenían.");
assert.deepEqual([result.products.map(product => product.variants), result.left.map(row => row.id).sort()], [[50, 50, 50, 50, 49], ["full", "v249"]]);
for (const broken of ["{", "[]", JSON.stringify({ ...plan, done: [], batches: [{ key: "k" }] })]) { store.set("catalogo-model-compatibility-v1", broken); assert.equal(readPlan(storage, "u1"), null); }
// I-10d: the same plan to take a model out, with its own version, body and texts.
assert.equal(candidatesPath({ modelId: "m37" }, 1, true), "/inventory/compatibilities/candidates?modelId=m37&page=1&having=true");
assert.deepEqual(parseCandidates(page([raw("a", { product: { id: "p9", name: "Viejo", archived: true } }), raw("b")])).variants.map(row => row.archived), [true, false]);
let removal = makeRemovalPlan({ base, account: "u1", source: "Samsung A37", modelId: "m37", rows: many });
assert.deepEqual([removes(removal), removes(plan), removal.version, removal.batches.map(batch => batch.itemIds.length)], [true, false, 2, [100, 100, 50]]);
assert.deepEqual(removalBody(removal.batches[1]), { operationId: batchKey(base, 1), itemIds: many.slice(100, 200).map(row => row.id), modelId: "m37" });
assert.equal(removalLine("Samsung A37", many), "Se quitará Samsung A37 de 250 variantes de 5 productos."); assert.equal(removalLine("Samsung A37", many.slice(0, 1)), "Se quitará Samsung A37 de 1 variante de 1 producto."); assert.equal(removalLine("Samsung A37", []), "No hay variantes marcadas.");
const out = (removed, notThere = []) => parseRemoval({ result: { result: { removed, notThere } } });
for (const bad of [null, { result: { result: { removed: 1 } } }, { result: { result: { added: 1, alreadyThere: 0, overLimit: [] } } }]) assert.throws(() => parseRemoval(bad), /No se pudo validar/);
removal = withBatch(removal, out(100)); keepPlan(storage, removal); assert.deepEqual(readPlan(storage, "u1"), removal, "resumed after reloading");
removal = withBatch(withBatch(removal, out(99, ["v100"])), out(50)); keepPlan(storage, removal); assert.equal(readPlan(storage, "u1"), null);
assert.equal(removedLine(planResult(removal).models[0]), "Se quitó Samsung A37 de 249 variantes de 5 productos. 1 ya no lo tenía.");
assert.deepEqual([planResult(removal).products.map(product => product.variants), planResult(removal).left], [[49, 50, 50, 50, 50], []], "one that no longer had it is not counted in its product");
assert.equal(removedLine(planResult(withBatch(makeRemovalPlan({ base, account: "u1", source: "Samsung A37", modelId: "m37", rows: many.slice(0, 2) }), out(0, ["v0", "v1"]))).models[0]), "Samsung A37 no se quitó de ninguna variante. 2 ya no lo tenían.");

// The × of a chip pressed just when its check ends: the chip shown had the earlier key.
const [shown, stays] = pastedModels("Samsung A37, Tope M0"), resolved = applyResolved([shown, stays], new Map([["samsung a37", { model: { modelId: "m37", name: "A37", brand: "Samsung" }, proposal: { brand: "Samsung", model: "A37" } }], ["tope m0", { model: null, proposal: { brand: "Tope", model: "M0" } }]]));
assert.deepEqual(dropModel(resolved, shown.key).map(entry => entry.label), ["Tope M0"]); assert.deepEqual(dropModel(resolved, "m37").map(entry => entry.label), ["Tope M0"]); assert.equal(dropModel(resolved, "otro").length, 2);
keepPlan({ setItem() { throw new Error("full"); }, removeItem() { throw new Error("denied"); } }, { ...plan, done: [] });

// I-12 (contract 9.21): the variants already of a model to add are left out, said before and after; the ones there today are taken out in bulk.
const k37 = knownModel(model("m37", "A37")), typed37 = namedModel("Samsung", "A38", "new"), noBrand = pastedModels("Tope")[0], few = many.slice(0, 3);
assert.deepEqual(ownCheckBody(few, [k37, typed37, noBrand]), { itemIds: ["v0", "v1", "v2"], models: [{ modelId: "m37" }, { brandName: "Samsung", modelName: "A38" }] }, "only the models the API can look up");
const mine = parseOwnCheck({ result: { models: [{ itemIds: ["v1"] }, { itemIds: [] }] } }, [k37, typed37, noBrand]);
assert.deepEqual([...mine].map(([key, ids]) => [key, [...ids]]), [["m37", ["v1"]], [typed37.key, []]]);
for (const bad of [null, { result: { models: [{ itemIds: [] }] } }, { result: { models: [{}, {}] } }]) assert.throws(() => parseOwnCheck(bad, [k37, typed37]), /No se pudo validar/);
assert.deepEqual([rowState(few[1], [k37, typed37], mine).own.map(entry => entry.key), rowState(few[1], [k37, typed37], mine).missing.map(entry => entry.key)], [["m37"], [typed37.key]]);
const ownSummary = applySummary(few, [k37], mine);
assert.deepEqual([ownSummary.models[0].rows.map(row => row.id), ownSummary.models[0].own], [["v0", "v2"], 1]);
assert.equal(summaryLine(ownSummary.models[0]), "Se agregará Samsung A37 a 2 variantes de 2 productos. 1 ya es de ese modelo: no se le agrega.");
assert.equal(summaryLine(applySummary(few.slice(1, 2), [k37], mine).models[0]), "No hay variantes a las que agregar Samsung A37. 1 ya es de ese modelo: no se le agrega.");
assert.equal(applySummary(few, [k37]).models[0].rows.length, 3, "without the check the API decides");
const skipped = withBatch(makePlan({ base, account: "u1", source: "Samsung A36", summary: applySummary(few, [k37]) }), parseBatch({ result: { result: { added: 2, alreadyThere: 0, overLimit: [], ownModel: ["v1"], created: { model: false } } } }));
assert.equal(resultLine(planResult(skipped).models[0]), "Se agregó Samsung A37 a 2 variantes de 2 productos. 1 ya era de ese modelo: no se le agregó.");
assert.deepEqual(parseBatch({ result: { result: { added: 1, alreadyThere: 0, overLimit: [] } } }).ownModel, [], "an API before I-12");
assert.equal(OWN_MODEL_PATH, "/inventory/compatibilities/own-model");
const ownList = parseOwnModels({ result: { total: 3, models: [{ modelId: "m14", label: "Apple iPhone 14 Pro", variants: [{ id: "x1", name: "Forro · IP 14 Pro", sku: "F-1", product: { id: "p1", name: "Forro" } }, { id: "x2", name: "Vidrio · IP 14 Pro", sku: "V-1", product: { id: "p2", name: "Vidrio" } }] },
  { modelId: "m36", label: "Samsung Galaxy A36", variants: [{ id: "x3", name: "Forro Samsung A36 · Negro", sku: "A36-N", product: { id: "p3", name: "Forro Samsung A36" } }] }] } });
for (const bad of [null, { result: { total: 1 } }, { result: { total: 1, models: [{ modelId: "m", label: "x", variants: [{ id: "x" }] }] } }]) assert.throws(() => parseOwnModels(bad), /No se pudo validar/);
assert.deepEqual([ownModelsLine(1), ownModelsLine(3)], ["1 variante tiene su propio modelo en «También sirve para».", "3 variantes tienen su propio modelo en «También sirve para»."]);
let ownPlan = makeOwnModelPlan({ base, account: "u1", models: ownList.models });
assert.deepEqual([removes(ownPlan), ownPlan.batches.map(batch => [batch.label, batch.itemIds])], [true, [["Apple iPhone 14 Pro", ["x1", "x2"]], ["Samsung Galaxy A36", ["x3"]]]]);
assert.deepEqual(removalBody(ownPlan.batches[1]), { operationId: batchKey(base, 1), itemIds: ["x3"], modelId: "m36" });
ownPlan = withBatch(withBatch(ownPlan, out(2)), out(0, ["x3"]));
assert.deepEqual(planResult(ownPlan).models.map(removedLine), ["Se quitó Apple iPhone 14 Pro de 2 variantes de 2 productos.", "Samsung Galaxy A36 no se quitó de ninguna variante. 1 ya no lo tenía."]);
const refused = inventoryFailure({ status: 409, code: "COMPATIBILITY_OWN_MODEL", details: { count: 4, variants: [{ name: "Forro · IP 14 Pro", model: "Apple iPhone 14 Pro" }, { name: "Vidrio · IP 14 Pro", model: "Apple iPhone 14 Pro" }, { name: "B", model: "C" }, { name: "D", model: "E" }] } });
assert.deepEqual(refused, { title: "Esta variante ya es de ese modelo; no hace falta agregarlo", detail: "«Forro · IP 14 Pro» ya es de Apple iPhone 14 Pro; «Vidrio · IP 14 Pro» ya es de Apple iPhone 14 Pro; «B» ya es de C y 1 más. Quítalo de su «También sirve para». No se guardó nada.", action: null });
assert.equal(inventoryFailure({ status: 409, code: "COMPATIBILITY_OWN_MODEL", details: {} }).detail, "Quítalo de «También sirve para». No se guardó nada.");
console.log("PASS I-10c: candidates, limit of 30 (I-14), batches of 100 with derived keys, the plan to resume and the result; I-10d: taking a model out with the same plan; I-12: the own model left out and taken out in bulk");
