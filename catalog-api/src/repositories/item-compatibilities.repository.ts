// Inventario I-10 (docs/inventory-v2-contract.md, 9.15): «También sirve para». The owner adds a model to one or many variants (it is
// VERIFIED with the seller's test as evidence) or takes it out (WITHDRAWN). Rows are never deleted: the history stays in
// compatibility_events. The search key of each variant is recomputed by the database (trigger item_compatibilities_search_keys).
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { deviceNameKey } from "../schemas/compatibility.schema";
import type { addCompatibilitySchema, candidatesSchema, CompatibleModelInput, ownModelCheckSchema, removeCompatibilitiesSchema, removeCompatibilitySchema } from "../schemas/inventory-v2.schema";
import { CANDIDATES_PAGE, compatibleView, deviceNameFold, findKnownName, resolveDeviceNames, SIMPLE_EVIDENCE, SIMPLE_REMOVAL_REASON, splitDeviceName, VARIANT_MODELS_MAX, type CompatibleModel } from "../services/item-compatibilities";
import { attributesOf, searchNormalize } from "../services/inventory-v2";
import { modelMatcher, ownModelRule } from "../services/model-match";
import { sectionSql } from "../services/spare-parts";
import { authorIn } from "../config/business-context";

type Tx = Prisma.TransactionClient;
export type EventDraft = { setId?: string; entityKind: string; entityId: string; eventType: string; before?: unknown; after: unknown };
type Write = <T extends object>(ownerId: string, operationId: string, resourceKind: string, resourceId: string, input: unknown, locks: "group",
  work: (tx: Tx) => Promise<{ result: T; events?: EventDraft[] }>) => Promise<{ result: T; idempotent: boolean }>;
type Read = <T>(work: (tx: Tx) => Promise<T>) => Promise<T>;
type Fail = (code: string, details?: Record<string, unknown>) => never;

/**
 * The compatible models of the given variants (all of the account's with null), as the search key counts them: PENDING or
 * VERIFIED, set and model not retired, names not retired (the canonical first). In the order they were added. One query, also for
 * the public store (which shows only the names: public-store.ts).
 */
export async function compatibleModelsFor(db: Pick<Tx, "$queryRaw">, ownerId: string, itemIds: string[] | null) {
  const byItem = new Map<string, CompatibleModel[]>();
  if (itemIds && !itemIds.length) return byItem;
  // I-11: one table at a time and joined here. Right after a large import PostgreSQL still believes that these tables are almost empty, and
  // one query with all of them compared every row with every other one (26 s with 4,000 compatibilities instead of 0.1 s).
  const sets = await db.$queryRaw<{ id: string; itemId: string }[]>`SELECT id, "inventoryItemId" AS "itemId" FROM compatibility_sets WHERE "ownerId" = ${ownerId} AND "retiredAt" IS NULL
    ${itemIds ? Prisma.sql`AND "inventoryItemId" = ANY(${itemIds})` : Prisma.empty}`;
  if (!sets.length) return byItem;
  const rows = await db.$queryRaw<{ setId: string; modelId: string; pending: boolean }[]>`SELECT "setId", "modelId", (status::text = 'PENDING') AS pending FROM item_compatibilities
     WHERE "ownerId" = ${ownerId} AND status::text IN ('PENDING', 'VERIFIED') ${itemIds ? Prisma.sql`AND "setId" = ANY(${sets.map(set => set.id)})` : Prisma.empty} ORDER BY "createdAt", id`;
  if (!rows.length) return byItem;
  const modelIds = [...new Set(rows.map(row => row.modelId))], itemOf = new Map(sets.map(set => [set.id, set.itemId]));
  const names = await db.$queryRaw<{ modelId: string; label: string }[]>`SELECT "modelId", label FROM device_model_names WHERE "ownerId" = ${ownerId} AND "modelId" = ANY(${modelIds}) AND "retiredAt" IS NULL ORDER BY "isCanonical" DESC, "createdAt", id`;
  const models = await db.$queryRaw<{ id: string; brandId: string }[]>`SELECT id, "brandId" FROM device_models WHERE "ownerId" = ${ownerId} AND id = ANY(${modelIds}) AND "retiredAt" IS NULL`;
  const brands = await db.$queryRaw<{ brandId: string; label: string }[]>`SELECT "brandId", label FROM device_brand_names WHERE "ownerId" = ${ownerId} AND "brandId" = ANY(${[...new Set(models.map(model => model.brandId))]}) AND "isCanonical" AND "retiredAt" IS NULL`;
  const labels = new Map<string, string[]>(), brandOf = new Map(brands.map(brand => [brand.brandId, brand.label])), modelBrand = new Map(models.map(model => [model.id, brandOf.get(model.brandId) ?? ""]));
  for (const name of names) { const list = labels.get(name.modelId); if (list) list.push(name.label); else labels.set(name.modelId, [name.label]); }
  for (const row of rows) {
    const itemId = itemOf.get(row.setId), known = labels.get(row.modelId), brand = modelBrand.get(row.modelId);
    if (!itemId || !known || brand === undefined) continue;
    const model = { modelId: row.modelId, name: known[0]!, brand, labels: [...known], pending: row.pending }, list = byItem.get(itemId);
    if (list) list.push(model); else byItem.set(itemId, [model]);
  }
  return byItem;
}

/** What an event keeps of a compatibility: ids, status and the model's name (never personal data). */
const rowView = (row: { id: string; version: number; status: string; modelId: string; evidenceType: string | null; note: string | null; reviewReason: string | null; verifiedAt: Date | null }, model: { name: string; brand: string }) => ({
  id: row.id, version: row.version, status: row.status, modelId: row.modelId, model: { name: model.name, brand: model.brand },
  evidenceType: row.evidenceType, note: row.note, reviewReason: row.reviewReason, verifiedAt: row.verifiedAt?.toISOString() ?? null,
});
const brandOf = (event: unknown) => event && typeof event === "object" ? event as Record<string, unknown> : {};
/** The model's name inside an event of either API (the old one keeps model.name; this one too). */
function eventModelName(after: unknown) {
  const model = brandOf(brandOf(after).model);
  return typeof model.name === "string" ? model.name : null;
}

const namesInUse = (ownerId: string) => ({ where: { ownerId, retiredAt: null }, orderBy: [{ isCanonical: "desc" as const }, { createdAt: "asc" as const }, { id: "asc" as const }], select: { label: true } });
/** The brand names of the account, retired ones too: their key stays taken. */
async function brandNamesOf(tx: Tx, ownerId: string) {
  const rows = await tx.deviceBrandName.findMany({ where: { ownerId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { brandId: true, label: true, normalizedKey: true, isCanonical: true, retiredAt: true, brand: { select: { retiredAt: true } } } });
  return rows.map(row => ({ brandId: row.brandId, label: row.label, normalizedKey: row.normalizedKey, isCanonical: row.isCanonical, retired: Boolean(row.retiredAt || row.brand.retiredAt) }));
}
/** The models in use of the account with all their names, and the names of their brands (the canonical first). */
export async function modelsInUse(tx: Tx, ownerId: string) {
  const brands = await tx.deviceBrand.findMany({ where: { ownerId, retiredAt: null }, select: { id: true, names: namesInUse(ownerId) } });
  const models = await tx.deviceModel.findMany({ where: { ownerId, retiredAt: null, brand: { retiredAt: null } }, select: { id: true, brandId: true, names: namesInUse(ownerId) } });
  const labels = new Map(brands.map(brand => [brand.id, brand.names.map(name => name.label)]));
  return { brands: [...labels.values()].map(names => ({ names })),
    models: models.filter(model => model.names.length).map(model => ({ modelId: model.id, brandId: model.brandId, names: model.names.map(name => name.label), brandNames: labels.get(model.brandId) ?? [] })) };
}

export type OwnModelHit = { itemId: string; modelId: string; variant: string; model: string };
/**
 * I-12 (contract 9.21): of these pairs, the ones whose variant is already of that model by its name (model-match.ts, the rule of the candidates of
 * I-10c): adding the model to them is refused. The models must exist (they may have been created in this same transaction).
 */
export async function ownModelPairs(tx: Tx, ownerId: string, pairs: { itemId: string; modelId: string }[]): Promise<OwnModelHit[]> {
  if (!pairs.length) return [];
  const { models } = await modelsInUse(tx, ownerId), byModel = new Map(models.map(model => [model.modelId, model])), isOwn = ownModelRule(models);
  const items = await tx.inventoryItem.findMany({ where: { userId: ownerId, id: { in: [...new Set(pairs.map(pair => pair.itemId))] } }, select: { id: true, name: true,
    attribute1Name: true, attribute1Value: true, attribute2Name: true, attribute2Value: true, attribute3Name: true, attribute3Value: true, product: { select: { name: true, brand: true } } } });
  const byItem = new Map(items.map(item => [item.id, item]));
  return pairs.flatMap(pair => {
    const model = byModel.get(pair.modelId), item = byItem.get(pair.itemId);
    if (!model || !item || !isOwn(model, { name: item.name, productName: item.product.name, productBrand: item.product.brand, attributes: attributesOf(item) })) return [];
    return [{ itemId: pair.itemId, modelId: pair.modelId, variant: item.name, model: [model.brandNames[0], model.names[0]].filter(Boolean).join(" ") }];
  });
}
/** «Esta variante ya es de ese modelo; no hace falta agregarlo», with the first ones named (names of products and models only). */
const failOwnModel = (fail: Fail, hits: OwnModelHit[]) => fail("COMPATIBILITY_OWN_MODEL", { count: hits.length, variants: hits.slice(0, 20).map(hit => ({ id: hit.itemId, name: hit.variant, model: hit.model })) });
/** I-12: the compatibilities of the account with the model of their own variant, today: what the bulk action takes out. */
export async function ownModelCompatibilities(tx: Tx, ownerId: string) {
  const fits = await compatibleModelsFor(tx, ownerId, null);
  return ownModelPairs(tx, ownerId, [...fits].flatMap(([itemId, list]) => list.map(model => ({ itemId, modelId: model.modelId }))));
}
type ModelView = { modelId: string; name: string; brand: string };
/**
 * The models of a request, by id or by brand and name: an existing name (canonical or alias, without capitals nor accents) is reused; a
 * new one is created with its events. One answer per input, in order. The caller holds the compatibility lock, so nobody else
 * creates the same name meanwhile. The number of queries does not grow with the models (I-10b: up to 100 rows in one transaction).
 */
async function resolveModels(tx: Tx, ownerId: string, inputs: CompatibleModelInput[], events: EventDraft[], fail: Fail) {
  const views = new Map<string, ModelView>(), createdBrands: string[] = [], createdModels: ModelView[] = [];
  const load = async (ids: string[]) => {
    const rows = await tx.deviceModel.findMany({ where: { ownerId, id: { in: ids } }, select: { id: true, retiredAt: true,
      names: { where: { ownerId, isCanonical: true, retiredAt: null }, take: 1, select: { label: true } },
      brand: { select: { retiredAt: true, names: { where: { ownerId, isCanonical: true, retiredAt: null }, take: 1, select: { label: true } } } } } });
    const missing = ids.filter(id => !rows.some(row => row.id === id));
    if (missing.length) fail("MODEL_NOT_FOUND", { modelIds: missing });
    const retired = rows.filter(row => row.retiredAt || row.brand.retiredAt).map(row => row.id);
    if (retired.length) fail("DEVICE_RETIRED", { modelIds: retired });
    for (const row of rows) views.set(row.id, { modelId: row.id, name: row.names[0]?.label ?? "", brand: row.brand.names[0]?.label ?? "" });
  };
  const named = inputs.flatMap(input => "modelId" in input ? [] : [input]);
  const idOf = new Map<CompatibleModelInput, string>();
  for (const input of inputs) if ("modelId" in input) idOf.set(input, input.modelId);
  if (named.length) {
    const brands = await brandNamesOf(tx, ownerId);
    const newBrands: { id: string; nameId: string; label: string; key: string }[] = [];
    const brandIds = named.map(input => {
      const key = deviceNameKey(input.brandName), known = findKnownName(brands, input.brandName, key);
      if (known) { if (known.retired) fail("DEVICE_RETIRED", { brands: [input.brandName] }); return known.brandId; }
      const brand = { id: randomUUID(), nameId: randomUUID(), label: input.brandName, key };
      newBrands.push(brand); brands.push({ brandId: brand.id, label: brand.label, normalizedKey: key, isCanonical: true, retired: false });
      return brand.id;
    });
    const brandLabel = new Map<string, string>();
    for (const row of brands) if (row.isCanonical && !row.retired) brandLabel.set(row.brandId, row.label);
    const rows = await tx.deviceModelName.findMany({ where: { ownerId, brandId: { in: [...new Set(brandIds)] } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { brandId: true, modelId: true, label: true, normalizedKey: true, isCanonical: true, retiredAt: true, model: { select: { retiredAt: true } } } });
    const names = rows.map(row => ({ brandId: row.brandId, modelId: row.modelId, label: row.label, normalizedKey: row.normalizedKey, isCanonical: row.isCanonical, retired: Boolean(row.retiredAt || row.model.retiredAt) }));
    const newModels: { id: string; nameId: string; brandId: string; label: string; key: string }[] = [];
    for (const [index, input] of named.entries()) {
      const brandId = brandIds[index]!, key = deviceNameKey(input.modelName);
      const known = findKnownName(names.filter(row => row.brandId === brandId), input.modelName, key);
      if (known) { idOf.set(input, known.modelId); continue; }
      const model = { id: randomUUID(), nameId: randomUUID(), brandId, label: input.modelName, key };
      newModels.push(model); names.push({ brandId, modelId: model.id, label: model.label, normalizedKey: key, isCanonical: true, retired: false });
      const view = { modelId: model.id, name: model.label, brand: brandLabel.get(brandId) ?? "" };
      views.set(model.id, view); createdModels.push(view); idOf.set(input, model.id);
    }
    const by = { createdById: authorIn(ownerId), updatedById: authorIn(ownerId) };
    if (newBrands.length) {
      await tx.deviceBrand.createMany({ data: newBrands.map(brand => ({ id: brand.id, ownerId, ...by })) });
      await tx.deviceBrandName.createMany({ data: newBrands.map(brand => ({ id: brand.nameId, ownerId, brandId: brand.id, label: brand.label, normalizedKey: brand.key, isCanonical: true })) });
    }
    for (const brand of newBrands) {
      createdBrands.push(brand.label);
      events.push({ entityKind: "BRAND", entityId: brand.id, eventType: "CREATED", after: { id: brand.id, name: brand.label, version: 1, retiredAt: null } },
        { entityKind: "BRAND_NAME", entityId: brand.nameId, eventType: "CANONICAL_CREATED", after: { id: brand.nameId, label: brand.label, isCanonical: true, retiredAt: null } });
    }
    if (newModels.length) {
      await tx.deviceModel.createMany({ data: newModels.map(model => ({ id: model.id, ownerId, brandId: model.brandId, ...by })) });
      await tx.deviceModelName.createMany({ data: newModels.map(model => ({ id: model.nameId, ownerId, brandId: model.brandId, modelId: model.id, label: model.label, normalizedKey: model.key, isCanonical: true })) });
    }
    for (const model of newModels) events.push(
      { entityKind: "MODEL", entityId: model.id, eventType: "CREATED", after: { id: model.id, name: model.label, version: 1, retiredAt: null, brandId: model.brandId, brandName: brandLabel.get(model.brandId) ?? "", brandRetiredAt: null, manufacturerCode: null } },
      { entityKind: "MODEL_NAME", entityId: model.nameId, eventType: "CANONICAL_CREATED", after: { id: model.nameId, label: model.label, isCanonical: true, retiredAt: null } });
  }
  const pending = [...new Set(idOf.values())].filter(id => !views.has(id));
  if (pending.length) await load(pending);
  return { models: inputs.map(input => views.get(idOf.get(input)!)!), createdBrands, createdModels };
}
/** F4-2: the model of a device received for repair, by brand and name, reused or created as in I-10b. The caller holds the compatibility lock and writes the events after its receipt. */
export async function findOrCreateModel(tx: Tx, ownerId: string, input: { brandName: string; modelName: string }, fail: Fail) {
  const events: EventDraft[] = [], { models } = await resolveModels(tx, ownerId, [input], events, fail);
  return { modelId: models[0]!.modelId, events };
}
/** What a compatibility added by the owner keeps: VERIFIED with the seller's test. */
const verifiedBy = (ownerId: string, now: Date) => ({ status: "VERIFIED" as const, evidenceType: SIMPLE_EVIDENCE.evidenceType, evidenceReference: null, note: SIMPLE_EVIDENCE.note, reviewReason: null, verifiedAt: now, verifiedById: authorIn(ownerId), updatedById: authorIn(ownerId) });

/**
 * I-10b (contract 9.16): the models of variants just created in this same transaction. `own` goes with `variantIds` by position and
 * `forAll` is added to each; the same model twice counts once. Anything wrong throws, so the whole creation is undone.
 */
export async function addModelsToNewVariants(tx: Tx, ownerId: string, variantIds: string[], own: (CompatibleModelInput[] | undefined)[], forAll: CompatibleModelInput[] | undefined, fail: Fail) {
  const events: EventDraft[] = [], common = forAll ?? [];
  const inputs = [...own.flatMap(list => list ?? []), ...common];
  const { models, createdBrands, createdModels } = await resolveModels(tx, ownerId, inputs, events, fail);
  const commonModels = models.slice(inputs.length - common.length);
  let at = 0;
  const perVariant = variantIds.map((_, index) => {
    const mine = models.slice(at, at += own[index]?.length ?? 0);
    const unique = [...new Map([...mine, ...commonModels].map(model => [model.modelId, model])).values()];
    if (unique.length > VARIANT_MODELS_MAX) fail("MODEL_LIMIT", { max: VARIANT_MODELS_MAX });
    return unique;
  });
  // I-12: «Forro IP 14 Pro» does not «also fit» the IP 14 Pro: it is of it.
  const ownHits = await ownModelPairs(tx, ownerId, variantIds.flatMap((itemId, index) => perVariant[index]!.map(model => ({ itemId, modelId: model.modelId }))));
  if (ownHits.length) failOwnModel(fail, ownHits);
  const now = new Date(), verified = verifiedBy(ownerId, now);
  const sets = variantIds.flatMap((itemId, index) => perVariant[index]!.length ? [{ id: randomUUID(), itemId, models: perVariant[index]! }] : []);
  // The database recomputes the search key of a variant on every compatibility. While its set is retired the key does not change, so
  // the sets are put in use after their rows: one rewrite per variant, not one per model (this same transaction: nobody sees them retired).
  await tx.compatibilitySet.createMany({ data: sets.map(set => ({ id: set.id, ownerId, inventoryItemId: set.itemId, createdById: authorIn(ownerId), updatedById: authorIn(ownerId), retiredAt: now })) });
  for (const set of sets) events.push({ setId: set.id, entityKind: "SET", entityId: set.id, eventType: "CREATED", after: { id: set.id, version: 1, inventoryItemId: set.itemId } });
  // One millisecond apart, so the ficha lists them in the order they were written.
  const rows = sets.flatMap(set => set.models.map((model, index) => ({ model, data: { id: randomUUID(), ownerId, setId: set.id, modelId: model.modelId, createdById: authorIn(ownerId), createdAt: new Date(now.getTime() + index), ...verified } })));
  for (let start = 0; start < rows.length; start += 500) await tx.itemCompatibility.createMany({ data: rows.slice(start, start + 500).map(row => row.data) });
  if (sets.length) await tx.compatibilitySet.updateMany({ where: { ownerId, id: { in: sets.map(set => set.id) } }, data: { retiredAt: null } });
  for (const { model, data } of rows) events.push({ setId: data.setId, entityKind: "COMPATIBILITY", entityId: data.id, eventType: "CREATED", after: rowView({ ...data, version: 1 }, model) });
  return { events, compatibilities: { added: rows.length, models: new Set(rows.map(row => row.data.modelId)).size, createdModels, createdBrands } };
}

/**
 * I-11 (contract 9.19): the models of the variants of an imported file, old and new, in one set of queries whatever their number. As
 * `addCompatibility`: one that the variant already has VERIFIED stays as it was; PENDING, WITHDRAWN or REJECTED becomes VERIFIED.
 */
export async function addModelsToVariants(tx: Tx, ownerId: string, variants: { itemId: string; models: CompatibleModelInput[] }[], fail: Fail) {
  const events: EventDraft[] = [], inputs = variants.flatMap(variant => variant.models);
  const { models, createdBrands, createdModels } = await resolveModels(tx, ownerId, inputs, events, fail);
  let at = 0;
  const wanted = new Map(variants.map(variant => [variant.itemId, [...new Map(models.slice(at, at += variant.models.length).map(model => [model.modelId, model])).values()]]));
  const itemIds = [...wanted.keys()], now = new Date(), verified = verifiedBy(ownerId, now);
  const sets = new Map((await tx.compatibilitySet.findMany({ where: { ownerId, inventoryItemId: { in: itemIds } } })).map(set => [set.inventoryItemId, set]));
  if ([...sets.values()].some(set => set.retiredAt)) fail("DEVICE_RETIRED");
  const rows = new Map((await tx.itemCompatibility.findMany({ where: { ownerId, setId: { in: [...sets.values()].map(set => set.id) } } })).map(row => [`${row.setId}|${row.modelId}`, row]));
  const inUse = await compatibleModelsFor(tx, ownerId, itemIds);
  // I-12: the plan of the file already refused these rows; a name changed since then is caught here.
  const own = await ownModelPairs(tx, ownerId, [...wanted].flatMap(([itemId, list]) => list.filter(model => rows.get(`${sets.get(itemId)?.id}|${model.modelId}`)?.status !== "VERIFIED").map(model => ({ itemId, modelId: model.modelId }))));
  if (own.length) failOwnModel(fail, own);
  const freshSets: { id: string; itemId: string }[] = [], touched: string[] = [], changed: string[] = [], created: Prisma.ItemCompatibilityCreateManyInput[] = [];
  let added = 0;
  for (const [itemId, list] of wanted) {
    const known = sets.get(itemId), setId = known?.id ?? randomUUID(), missing = list.filter(model => rows.get(`${setId}|${model.modelId}`)?.status !== "VERIFIED");
    if (!missing.length) continue;
    if (new Set([...(inUse.get(itemId) ?? []).map(model => model.modelId), ...list.map(model => model.modelId)]).size > VARIANT_MODELS_MAX) fail("MODEL_LIMIT", { max: VARIANT_MODELS_MAX });
    if (known) { touched.push(setId); events.push({ setId, entityKind: "SET", entityId: setId, eventType: "UPDATED", before: { id: setId, version: known.version }, after: { id: setId, version: known.version + 1, inventoryItemId: itemId } }); }
    else { freshSets.push({ id: setId, itemId }); events.push({ setId, entityKind: "SET", entityId: setId, eventType: "CREATED", after: { id: setId, version: 1, inventoryItemId: itemId } }); }
    for (const [index, model] of missing.entries()) {
      const row = rows.get(`${setId}|${model.modelId}`); added++;
      if (row) { changed.push(row.id); events.push({ setId, entityKind: "COMPATIBILITY", entityId: row.id, eventType: "STATUS_CHANGED", before: rowView(row, model), after: rowView({ ...row, ...verified, version: row.version + 1 }, model) }); continue; }
      const data = { id: randomUUID(), ownerId, setId, modelId: model.modelId, createdById: authorIn(ownerId), createdAt: new Date(now.getTime() + index), ...verified };
      created.push(data); events.push({ setId, entityKind: "COMPATIBILITY", entityId: data.id, eventType: "CREATED", after: rowView({ ...data, version: 1 }, model) });
    }
  }
  // A new set is put in use after its rows, so the search key of its variant is computed once (see addModelsToNewVariants).
  if (freshSets.length) await tx.compatibilitySet.createMany({ data: freshSets.map(set => ({ id: set.id, ownerId, inventoryItemId: set.itemId, createdById: authorIn(ownerId), updatedById: authorIn(ownerId), retiredAt: now })) });
  if (touched.length) await tx.compatibilitySet.updateMany({ where: { ownerId, id: { in: touched } }, data: { version: { increment: 1 }, updatedById: authorIn(ownerId) } });
  if (changed.length) await tx.itemCompatibility.updateMany({ where: { ownerId, id: { in: changed } }, data: { ...verified, version: { increment: 1 } } });
  for (let start = 0; start < created.length; start += 500) await tx.itemCompatibility.createMany({ data: created.slice(start, start + 500) });
  if (freshSets.length) await tx.compatibilitySet.updateMany({ where: { ownerId, id: { in: freshSets.map(set => set.id) } }, data: { retiredAt: null } });
  return { events, added, createdModels, createdBrands };
}

type ModelQuery = ({ modelId: string } | { brandName: string; modelName: string }) & { having?: "true" | undefined };
/**
 * I-10c: the variants of a model, by their name or because they have it VERIFIED; with `having`, the ones that have it in «También sirve para».
 * `parts` (F4-3): only spare parts, the ones that fit the device of a service order.
 */
export async function variantsOfModel(tx: Tx, ownerId: string, query: ModelQuery, fail: Fail, parts = false) {
    const { models, brands } = await modelsInUse(tx, ownerId);
    let known: (typeof models)[number] | undefined;
    if ("modelId" in query) { known = models.find(model => model.modelId === query.modelId); if (!known) fail("MODEL_NOT_FOUND"); }
    else {
      const found = resolveDeviceNames([`${query.brandName} ${query.modelName}`], models, brands)[0]!.model;
      known = models.find(model => model.modelId === found?.modelId);
    }
    // A model that the account does not have yet is looked for by the name written, with the other names of its brand.
    const typed = "modelId" in query ? null : query;
    const brandNames = known?.brandNames ?? brands.find(brand => brand.names.some(name => deviceNameFold(name) === deviceNameFold(typed!.brandName)))?.names ?? [typed!.brandName];
    const matcher = modelMatcher({ names: known?.names ?? [typed!.modelName], brandNames }, models.filter(model => model !== known));
    const has = (status: Prisma.Sql) => known ? Prisma.sql`EXISTS (SELECT 1 FROM compatibility_sets s JOIN item_compatibilities c ON c."setId" = s.id AND c."ownerId" = s."ownerId"
      WHERE s."inventoryItemId" = i.id AND s."ownerId" = i."userId" AND s."retiredAt" IS NULL AND c."modelId" = ${known.modelId} AND c.status::text IN (${status}))` : Prisma.sql`false`;
    const verified = has(Prisma.sql`'VERIFIED'`), having = query.having === "true";
    const byKey = matcher.keys.map(key => Prisma.sql`i."searchKey" LIKE ${`%${key}%`}`);
    const rows = await tx.$queryRaw<{ id: string; name: string; sku: string; stock: number; productId: string; archived: boolean; productName: string; productBrand: string | null; categoryId: string | null; categoryName: string | null; compatible: boolean;
      attribute1Name: string | null; attribute1Value: string | null; attribute2Name: string | null; attribute2Value: string | null; attribute3Name: string | null; attribute3Value: string | null }[]>`
      SELECT i.id, i.name, i.sku, i.stock, i."attribute1Name", i."attribute1Value", i."attribute2Name", i."attribute2Value", i."attribute3Name", i."attribute3Value",
             p.id AS "productId", p.name AS "productName", p.brand AS "productBrand", (p.status <> 'ACTIVE' OR i."archivedAt" IS NOT NULL) AS archived, g.id AS "categoryId", g.name AS "categoryName", ${verified} AS compatible
        FROM inventory_items i
        JOIN inventory_products p ON p.id = i."productId" AND p."ownerId" = i."userId"
        LEFT JOIN inventory_categories g ON g.id = p."categoryId" AND g."ownerId" = p."ownerId"
       WHERE i."userId" = ${ownerId} AND ${having ? has(Prisma.sql`'PENDING', 'VERIFIED'`) : Prisma.sql`p.status = 'ACTIVE' AND i."archivedAt" IS NULL AND p.kind = 'QUANTITY' AND ${parts ? sectionSql("p", true) : Prisma.sql`true`} AND (${Prisma.join([...byKey, verified], " OR ")})`}
       ORDER BY p.name, p.id, i."createdAt", i.id`;
    const all = rows.flatMap(row => {
      const attributes = attributesOf(row), named = matcher.reason({ name: row.name, productName: row.productName, productBrand: row.productBrand, attributes });
      return having || named || row.compatible ? [{ row, attributes, reasons: [...(named ? [named] : []), ...(row.compatible ? ["COMPATIBLE" as const] : [])] }] : [];
    });
    return { known, typed, brandNames, all };
}

export function makeItemCompatibilityMethods(write: Write, read: Read, fail: Fail) {
  async function variantsOf(tx: Tx, ownerId: string, itemIds: string[]) {
    const items = await tx.inventoryItem.findMany({ where: { userId: ownerId, id: { in: itemIds } }, select: { id: true } });
    if (items.length !== itemIds.length) fail("VARIANT_NOT_FOUND");
  }
  async function variantResult(tx: Tx, ownerId: string, itemIds: string[]) {
    const models = await compatibleModelsFor(tx, ownerId, itemIds);
    return itemIds.map(id => ({ id, compatibleModels: (models.get(id) ?? []).map(compatibleView) }));
  }
  /** The set of a variant (created when missing) one version up, with its event. */
  async function touchSet(tx: Tx, ownerId: string, itemId: string, events: EventDraft[]) {
    const set = await tx.compatibilitySet.findFirst({ where: { ownerId, inventoryItemId: itemId } });
    if (set?.retiredAt) fail("DEVICE_RETIRED");
    const next = set
      ? await tx.compatibilitySet.update({ where: { id_ownerId: { id: set.id, ownerId } }, data: { version: { increment: 1 }, updatedById: authorIn(ownerId) } })
      : await tx.compatibilitySet.create({ data: { ownerId, inventoryItemId: itemId, createdById: authorIn(ownerId), updatedById: authorIn(ownerId) } });
    events.push({ setId: next.id, entityKind: "SET", entityId: next.id, eventType: set ? "UPDATED" : "CREATED", before: set ? { id: set.id, version: set.version } : undefined, after: { id: next.id, version: next.version, inventoryItemId: itemId } });
    return next;
  }

  return {
    /** Models and brands of the account for «Agregar modelo»: by name or alias, without accents nor spaces; and the proposal to create one. */
    suggestDeviceModels(ownerId: string, q: string) {
      return read(async tx => {
        const compact = searchNormalize(q);
        const proposal = splitDeviceName(q);
        if (!compact) return { models: [], proposal: { ...proposal, brandExists: false } };
        const like = `%${compact}%`;
        const models = await tx.$queryRaw<{ modelId: string; name: string | null; brand: string | null; alias: string | null }[]>`
          SELECT m.id AS "modelId",
                 (SELECT c.label FROM device_model_names c WHERE c."modelId" = m.id AND c."ownerId" = m."ownerId" AND c."isCanonical" AND c."retiredAt" IS NULL LIMIT 1) AS name,
                 (SELECT b.label FROM device_brand_names b WHERE b."brandId" = m."brandId" AND b."ownerId" = m."ownerId" AND b."isCanonical" AND b."retiredAt" IS NULL LIMIT 1) AS brand,
                 (array_agg(n.label ORDER BY n."isCanonical" DESC, n.label) FILTER (WHERE NOT n."isCanonical"))[1] AS alias
            FROM device_models m
            JOIN device_brands d ON d.id = m."brandId" AND d."ownerId" = m."ownerId" AND d."retiredAt" IS NULL
            JOIN device_model_names n ON n."modelId" = m.id AND n."ownerId" = m."ownerId" AND n."retiredAt" IS NULL
           WHERE m."ownerId" = ${ownerId} AND m."retiredAt" IS NULL
             AND (inventory_search_normalize(n.label) LIKE ${like}
                  OR EXISTS (SELECT 1 FROM device_brand_names bn WHERE bn."brandId" = m."brandId" AND bn."ownerId" = m."ownerId" AND bn."retiredAt" IS NULL
                              AND inventory_search_normalize(bn.label || n.label) LIKE ${like}))
           GROUP BY m.id
           ORDER BY min(CASE WHEN inventory_search_normalize(n.label) = ${compact} THEN 0 WHEN inventory_search_normalize(n.label) LIKE ${`${compact}%`} THEN 1 ELSE 2 END), name, m.id
           LIMIT 10`;
        // The brand of the proposal is reused when its name (or an alias of it) exists: the panel shows the canonical one.
        const names = proposal.brand ? await brandNamesOf(tx, ownerId) : [];
        const known = findKnownName(names, proposal.brand, deviceNameKey(proposal.brand));
        const brandName = known && !known.retired ? names.find(row => row.brandId === known.brandId && row.isCanonical && !row.retired)?.label : undefined;
        return {
          models: models.filter(model => model.name).map(model => ({ modelId: model.modelId, name: model.name!, brand: model.brand ?? "", alias: model.alias })),
          proposal: { brand: brandName ?? proposal.brand, model: proposal.model, brandExists: Boolean(brandName) },
        };
      });
    },
    /** I-10b: which models of the account are the names written or pasted in the form (a read); for the others, what would be created. */
    resolveDeviceModels(ownerId: string, names: string[]) {
      return read(async tx => {
        const { models, brands } = await modelsInUse(tx, ownerId);
        return { rows: resolveDeviceNames(names, models, brands) };
      });
    },
    /**
     * I-10c (contract 9.17): the variants of the account that are of a model, by their name (model-match.ts) or because they already have it
     * VERIFIED, in order of product. Only active products by quantity: a phone with IMEI or a service is not something that «fits».
     * I-10d (9.18), `having`: the ones that have it in «También sirve para», «sin confirmar» too, in any product: what can be taken out.
     */
    compatibilityCandidates(ownerId: string, query: z.infer<typeof candidatesSchema>) {
      return read(async tx => {
        const { known, typed, brandNames, all } = await variantsOfModel(tx, ownerId, query, fail);
        const page = all.slice((query.page - 1) * CANDIDATES_PAGE, query.page * CANDIDATES_PAGE), fits = await compatibleModelsFor(tx, ownerId, page.map(({ row }) => row.id));
        return {
          model: { modelId: known?.modelId ?? null, name: known?.names[0] ?? typed!.modelName, brand: brandNames[0] ?? "" },
          variants: page.map(({ row, attributes, reasons }) => ({ id: row.id, name: row.name, sku: row.sku, stock: row.stock, attributes, reasons, product: { id: row.productId, name: row.productName, archived: row.archived },
            category: row.categoryId ? { id: row.categoryId, name: row.categoryName } : null, compatibleModels: (fits.get(row.id) ?? []).map(compatibleView) })),
          total: all.length, page: query.page, pageSize: CANDIDATES_PAGE, hasMore: all.length > query.page * CANDIDATES_PAGE,
        };
      });
    },
    /**
     * I-12 (contract 9.21): of these variants, the ones that are already of each model by their name, for «Compatibilidades por modelo» to leave
     * them out before confirming. A model that the account does not have yet is looked for by the name written, as the candidates do. A read.
     */
    ownModelCheck(ownerId: string, input: z.infer<typeof ownModelCheckSchema>) {
      return read(async tx => {
        await variantsOf(tx, ownerId, input.itemIds);
        const { models, brands } = await modelsInUse(tx, ownerId), isOwn = ownModelRule(models);
        const items = await tx.inventoryItem.findMany({ where: { userId: ownerId, id: { in: input.itemIds } }, select: { id: true, name: true,
          attribute1Name: true, attribute1Value: true, attribute2Name: true, attribute2Value: true, attribute3Name: true, attribute3Value: true, product: { select: { name: true, brand: true } } } });
        return { models: input.models.map(query => {
          let known: (typeof models)[number] | undefined;
          if ("modelId" in query) known = models.find(model => model.modelId === query.modelId);
          else known = models.find(model => model.modelId === resolveDeviceNames([`${query.brandName} ${query.modelName}`], models, brands)[0]!.model?.modelId);
          if (!known && "modelId" in query) return { itemIds: [] };
          const match = known ?? { names: [(query as { modelName: string }).modelName], brandNames: brands.find(brand => brand.names.some(name => deviceNameFold(name) === deviceNameFold((query as { brandName: string }).brandName)))?.names ?? [(query as { brandName: string }).brandName] };
          return { itemIds: items.filter(item => isOwn(match, { name: item.name, productName: item.product.name, productBrand: item.product.brand, attributes: attributesOf(item) })).map(item => item.id) };
        }) };
      });
    },
    /** I-12: the compatibilities with the model of their own variant, by model, for the bulk action (which takes them out with POST /compatibilities/remove). */
    ownModelCompatibilities(ownerId: string) {
      return read(async tx => {
        const hits = await ownModelCompatibilities(tx, ownerId), byModel = new Map<string, { modelId: string; model: string; itemIds: string[] }>();
        for (const hit of hits) { const entry = byModel.get(hit.modelId) ?? { modelId: hit.modelId, model: hit.model, itemIds: [] }; entry.itemIds.push(hit.itemId); byModel.set(hit.modelId, entry); }
        const items = await tx.inventoryItem.findMany({ where: { userId: ownerId, id: { in: [...new Set(hits.map(hit => hit.itemId))] } }, select: { id: true, name: true, sku: true, productId: true, product: { select: { name: true } } } });
        const byItem = new Map(items.map(item => [item.id, item]));
        return { total: hits.length, models: [...byModel.values()].sort((a, b) => a.model.localeCompare(b.model, "es")).map(entry => ({ modelId: entry.modelId, label: entry.model,
          variants: entry.itemIds.map(id => { const item = byItem.get(id)!; return { id, name: item.name, sku: item.sku, product: { id: item.productId, name: item.product.name } }; }) })) };
      });
    },
    /** One model to 1..100 variants: one idempotent operation. VERIFIED with the seller's test; a removed one comes back VERIFIED. */
    addCompatibility(ownerId: string, input: z.infer<typeof addCompatibilitySchema>) {
      return write(ownerId, input.operationId, "COMPATIBILITY_SIMPLE_ADD", ownerId, input, "group", async tx => {
        await variantsOf(tx, ownerId, input.itemIds);
        const events: EventDraft[] = [];
        const resolved = await resolveModels(tx, ownerId, [input.model], events, fail);
        const model = resolved.models[0]!, created = { brand: resolved.createdBrands.length > 0, model: resolved.createdModels.length > 0 };
        const verified = verifiedBy(ownerId, new Date());
        let added = 0, already = 0;
        // I-10c: checked here, under the lock: another tab may have added models since the list was read.
        const inUse = await compatibleModelsFor(tx, ownerId, input.itemIds), fits = input.skipOverLimit ? inUse : null, overLimit: string[] = [];
        // I-12: a variant that is of this model by its name is refused; «Compatibilidades por modelo» (skipOverLimit) leaves it as it was and names it.
        const hits = await ownModelPairs(tx, ownerId, input.itemIds.map(itemId => ({ itemId, modelId: model.modelId }))), own = new Set(hits.map(hit => hit.itemId)), ownModel: string[] = [];
        if (hits.length && !fits) failOwnModel(fail, hits);
        // I-14: the ficha too (owner's decision of 22/12/2026; before, no limit there): a variant with VARIANT_MODELS_MAX models refuses one more and
        // nothing is written. Confirming one it has («sin confirmar») is not one more. «Compatibilidades por modelo» (skipOverLimit) leaves it out instead.
        if (!fits) {
          const full = input.itemIds.filter(itemId => { const has = inUse.get(itemId) ?? []; return has.length >= VARIANT_MODELS_MAX && !has.some(row => row.modelId === model.modelId); });
          if (full.length) fail("VARIANT_MODELS_FULL", { max: VARIANT_MODELS_MAX, itemIds: full });
        }
        for (const itemId of input.itemIds) {
          if (own.has(itemId)) { ownModel.push(itemId); continue; }
          const has = fits?.get(itemId) ?? [];
          if (has.length >= VARIANT_MODELS_MAX && !has.some(row => row.modelId === model.modelId)) { overLimit.push(itemId); continue; }
          const current = await tx.compatibilitySet.findFirst({ where: { ownerId, inventoryItemId: itemId }, select: { id: true } });
          const row = current ? await tx.itemCompatibility.findFirst({ where: { ownerId, setId: current.id, modelId: model.modelId } }) : null;
          if (row?.status === "VERIFIED") { already++; continue; }
          const set = await touchSet(tx, ownerId, itemId, events);
          if (row) {
            // PENDING (from the old screen), WITHDRAWN or REJECTED: straight to VERIFIED, one STATUS_CHANGED event (contract 9.15).
            const updated = await tx.itemCompatibility.update({ where: { id_ownerId: { id: row.id, ownerId } }, data: { ...verified, version: { increment: 1 } } });
            events.push({ setId: set.id, entityKind: "COMPATIBILITY", entityId: row.id, eventType: "STATUS_CHANGED", before: rowView(row, model), after: rowView(updated, model) });
          } else {
            const createdRow = await tx.itemCompatibility.create({ data: { ownerId, setId: set.id, modelId: model.modelId, createdById: authorIn(ownerId), ...verified } });
            events.push({ setId: set.id, entityKind: "COMPATIBILITY", entityId: createdRow.id, eventType: "CREATED", after: rowView(createdRow, model) });
          }
          added++;
        }
        return { result: { model: compatibleView({ ...model, pending: false }), created, added, alreadyThere: already, ...(fits ? { overLimit, ownModel } : {}), variants: await variantResult(tx, ownerId, input.itemIds) }, events };
      });
    },
    /** Takes a model out of a variant: WITHDRAWN. Out already (or never there and the model exists): nothing changes. */
    removeCompatibility(ownerId: string, itemId: string, input: z.infer<typeof removeCompatibilitySchema>) {
      return write(ownerId, input.operationId, "COMPATIBILITY_SIMPLE_REMOVE", itemId, input, "group", async tx => {
        await variantsOf(tx, ownerId, [itemId]);
        const current = await tx.compatibilitySet.findFirst({ where: { ownerId, inventoryItemId: itemId }, select: { id: true } });
        const row = current ? await tx.itemCompatibility.findFirst({ where: { ownerId, setId: current.id, modelId: input.modelId } }) : null;
        if (!row) fail("COMPATIBILITY_NOT_FOUND");
        const events: EventDraft[] = [];
        let removed = false;
        if (row!.status === "PENDING" || row!.status === "VERIFIED") {
          const model = await tx.deviceModel.findFirstOrThrow({ where: { id: row!.modelId, ownerId }, select: {
            names: { where: { ownerId, isCanonical: true }, take: 1, select: { label: true } },
            brand: { select: { names: { where: { ownerId, isCanonical: true }, take: 1, select: { label: true } } } } } });
          const names = { name: model.names[0]?.label ?? "", brand: model.brand.names[0]?.label ?? "" };
          const set = await touchSet(tx, ownerId, itemId, events);
          const updated = await tx.itemCompatibility.update({ where: { id_ownerId: { id: row!.id, ownerId } }, data: {
            status: "WITHDRAWN", reviewReason: SIMPLE_REMOVAL_REASON, verifiedAt: null, verifiedById: null, updatedById: authorIn(ownerId), version: { increment: 1 } } });
          events.push({ setId: set.id, entityKind: "COMPATIBILITY", entityId: row!.id, eventType: "STATUS_CHANGED", before: rowView(row!, names), after: rowView(updated, names) });
          removed = true;
        }
        return { result: { removed, variant: (await variantResult(tx, ownerId, [itemId]))[0]! }, events };
      });
    },
    /**
     * I-10d (contract 9.18): one model out of 1..100 variants, as `removeCompatibility` and in one idempotent operation. A variant that no
     * longer has it stays as it was and is named in `notThere`; one of another account refuses the whole operation.
     */
    removeCompatibilities(ownerId: string, input: z.infer<typeof removeCompatibilitiesSchema>) {
      return write(ownerId, input.operationId, "COMPATIBILITY_SIMPLE_REMOVE", ownerId, input, "group", async tx => {
        await variantsOf(tx, ownerId, input.itemIds);
        const model = await tx.deviceModel.findFirst({ where: { id: input.modelId, ownerId }, select: {
          names: { where: { ownerId, isCanonical: true }, take: 1, select: { label: true } },
          brand: { select: { names: { where: { ownerId, isCanonical: true }, take: 1, select: { label: true } } } } } });
        if (!model) fail("MODEL_NOT_FOUND", { modelIds: [input.modelId] });
        const names = { name: model!.names[0]?.label ?? "", brand: model!.brand.names[0]?.label ?? "" };
        const rows = await tx.itemCompatibility.findMany({ where: { ownerId, modelId: input.modelId, status: { in: ["PENDING", "VERIFIED"] }, set: { ownerId, retiredAt: null, inventoryItemId: { in: input.itemIds } } }, include: { set: { select: { inventoryItemId: true } } } });
        const byItem = new Map(rows.map(({ set, ...row }) => [set.inventoryItemId, row])), events: EventDraft[] = [], notThere: string[] = [];
        for (const itemId of input.itemIds) {
          const row = byItem.get(itemId);
          if (!row) { notThere.push(itemId); continue; }
          const set = await touchSet(tx, ownerId, itemId, events);
          const updated = await tx.itemCompatibility.update({ where: { id_ownerId: { id: row.id, ownerId } }, data: {
            status: "WITHDRAWN", reviewReason: SIMPLE_REMOVAL_REASON, verifiedAt: null, verifiedById: null, updatedById: authorIn(ownerId), version: { increment: 1 } } });
          events.push({ setId: set.id, entityKind: "COMPATIBILITY", entityId: row.id, eventType: "STATUS_CHANGED", before: rowView(row, names), after: rowView(updated, names) });
        }
        return { result: { model: { modelId: input.modelId, ...names }, removed: input.itemIds.length - notThere.length, notThere }, events };
      });
    },
    /** «Historial»: what was added and taken out, newest first. Only dates, the action and the model's name. */
    compatibilityHistory(ownerId: string, itemId: string, page: number) {
      return read(async tx => {
        await variantsOf(tx, ownerId, [itemId]);
        const size = 25;
        const rows = await tx.compatibilityEvent.findMany({ where: { ownerId, entityKind: "COMPATIBILITY", eventType: { in: ["CREATED", "STATUS_CHANGED"] }, set: { ownerId, inventoryItemId: itemId } },
          orderBy: [{ occurredAt: "desc" }, { id: "desc" }], skip: (page - 1) * size, take: size + 1, select: { id: true, occurredAt: true, before: true, after: true } });
        const items = rows.slice(0, size).map(row => {
          const status = brandOf(row.after).status;
          return { id: row.id, occurredAt: row.occurredAt.toISOString(), action: status === "WITHDRAWN" || status === "REJECTED" ? "REMOVED" as const : "ADDED" as const,
            model: eventModelName(row.after) ?? eventModelName(row.before) ?? "" };
        });
        return { items, page, pageSize: size, hasMore: rows.length > size };
      });
    },
  };
}
