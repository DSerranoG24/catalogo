// Inventario I-10 (docs/inventory-v2-contract.md, 9.15): «También sirve para». The owner adds a model to one or many variants (it is
// VERIFIED with the seller's test as evidence) or takes it out (WITHDRAWN). Rows are never deleted: the history stays in
// compatibility_events. The search key of each variant is recomputed by the database (trigger item_compatibilities_search_keys).
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { deviceNameKey } from "../schemas/compatibility.schema";
import type { addCompatibilitySchema, CompatibleModelInput, removeCompatibilitySchema } from "../schemas/inventory-v2.schema";
import { compatibleView, findKnownName, resolveDeviceNames, SIMPLE_EVIDENCE, SIMPLE_REMOVAL_REASON, splitDeviceName, VARIANT_MODELS_MAX, type CompatibleModel } from "../services/item-compatibilities";
import { searchNormalize } from "../services/inventory-v2";

type Tx = Prisma.TransactionClient;
type EventDraft = { setId?: string; entityKind: string; entityId: string; eventType: string; before?: unknown; after: unknown };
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
  const rows = await db.$queryRaw<{ itemId: string; modelId: string; label: string; brand: string | null; pending: boolean }[]>`
    SELECT s."inventoryItemId" AS "itemId", c."modelId", n.label, (c.status::text = 'PENDING') AS pending,
           (SELECT b.label FROM device_brand_names b WHERE b."brandId" = m."brandId" AND b."ownerId" = m."ownerId" AND b."isCanonical" AND b."retiredAt" IS NULL LIMIT 1) AS brand
      FROM item_compatibilities c
      JOIN compatibility_sets s ON s.id = c."setId" AND s."ownerId" = c."ownerId" AND s."retiredAt" IS NULL
      JOIN device_models m ON m.id = c."modelId" AND m."ownerId" = c."ownerId" AND m."retiredAt" IS NULL
      JOIN device_model_names n ON n."modelId" = m.id AND n."ownerId" = m."ownerId" AND n."retiredAt" IS NULL
     WHERE c."ownerId" = ${ownerId} AND c.status::text IN ('PENDING', 'VERIFIED')
       ${itemIds ? Prisma.sql`AND s."inventoryItemId" = ANY(${itemIds})` : Prisma.empty}
     ORDER BY c."createdAt", c.id, n."isCanonical" DESC, n."createdAt", n.id`;
  const byKey = new Map<string, CompatibleModel>();
  for (const row of rows) {
    const key = `${row.itemId}|${row.modelId}`;
    const known = byKey.get(key);
    if (known) { known.labels.push(row.label); continue; }
    const model = { modelId: row.modelId, name: row.label, brand: row.brand ?? "", labels: [row.label], pending: row.pending };
    byKey.set(key, model);
    const list = byItem.get(row.itemId) ?? [];
    list.push(model);
    byItem.set(row.itemId, list);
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
    const by = { createdById: ownerId, updatedById: ownerId };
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
/** What a compatibility added by the owner keeps: VERIFIED with the seller's test. */
const verifiedBy = (ownerId: string, now: Date) => ({ status: "VERIFIED" as const, evidenceType: SIMPLE_EVIDENCE.evidenceType, evidenceReference: null, note: SIMPLE_EVIDENCE.note, reviewReason: null, verifiedAt: now, verifiedById: ownerId, updatedById: ownerId });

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
  const now = new Date(), verified = verifiedBy(ownerId, now);
  const sets = variantIds.flatMap((itemId, index) => perVariant[index]!.length ? [{ id: randomUUID(), itemId, models: perVariant[index]! }] : []);
  // The database recomputes the search key of a variant on every compatibility. While its set is retired the key does not change, so
  // the sets are put in use after their rows: one rewrite per variant, not one per model (this same transaction: nobody sees them retired).
  await tx.compatibilitySet.createMany({ data: sets.map(set => ({ id: set.id, ownerId, inventoryItemId: set.itemId, createdById: ownerId, updatedById: ownerId, retiredAt: now })) });
  for (const set of sets) events.push({ setId: set.id, entityKind: "SET", entityId: set.id, eventType: "CREATED", after: { id: set.id, version: 1, inventoryItemId: set.itemId } });
  // One millisecond apart, so the ficha lists them in the order they were written.
  const rows = sets.flatMap(set => set.models.map((model, index) => ({ model, data: { id: randomUUID(), ownerId, setId: set.id, modelId: model.modelId, createdById: ownerId, createdAt: new Date(now.getTime() + index), ...verified } })));
  for (let start = 0; start < rows.length; start += 500) await tx.itemCompatibility.createMany({ data: rows.slice(start, start + 500).map(row => row.data) });
  if (sets.length) await tx.compatibilitySet.updateMany({ where: { ownerId, id: { in: sets.map(set => set.id) } }, data: { retiredAt: null } });
  for (const { model, data } of rows) events.push({ setId: data.setId, entityKind: "COMPATIBILITY", entityId: data.id, eventType: "CREATED", after: rowView({ ...data, version: 1 }, model) });
  return { events, compatibilities: { added: rows.length, models: new Set(rows.map(row => row.data.modelId)).size, createdModels, createdBrands } };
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
      ? await tx.compatibilitySet.update({ where: { id_ownerId: { id: set.id, ownerId } }, data: { version: { increment: 1 }, updatedById: ownerId } })
      : await tx.compatibilitySet.create({ data: { ownerId, inventoryItemId: itemId, createdById: ownerId, updatedById: ownerId } });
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
        const brands = await tx.deviceBrand.findMany({ where: { ownerId, retiredAt: null }, select: { id: true, names: namesInUse(ownerId) } });
        const models = await tx.deviceModel.findMany({ where: { ownerId, retiredAt: null, brand: { retiredAt: null } }, select: { id: true, brandId: true, names: namesInUse(ownerId) } });
        const labels = new Map(brands.map(brand => [brand.id, brand.names.map(name => name.label)]));
        return { rows: resolveDeviceNames(names, models.filter(model => model.names.length).map(model => ({ modelId: model.id, brandId: model.brandId, names: model.names.map(name => name.label), brandNames: labels.get(model.brandId) ?? [] })),
          [...labels.values()].map(names => ({ names }))) };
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
        for (const itemId of input.itemIds) {
          const current = await tx.compatibilitySet.findFirst({ where: { ownerId, inventoryItemId: itemId }, select: { id: true } });
          const row = current ? await tx.itemCompatibility.findFirst({ where: { ownerId, setId: current.id, modelId: model.modelId } }) : null;
          if (row?.status === "VERIFIED") { already++; continue; }
          const set = await touchSet(tx, ownerId, itemId, events);
          if (row) {
            // PENDING (from the old screen), WITHDRAWN or REJECTED: straight to VERIFIED, one STATUS_CHANGED event (contract 9.15).
            const updated = await tx.itemCompatibility.update({ where: { id_ownerId: { id: row.id, ownerId } }, data: { ...verified, version: { increment: 1 } } });
            events.push({ setId: set.id, entityKind: "COMPATIBILITY", entityId: row.id, eventType: "STATUS_CHANGED", before: rowView(row, model), after: rowView(updated, model) });
          } else {
            const createdRow = await tx.itemCompatibility.create({ data: { ownerId, setId: set.id, modelId: model.modelId, createdById: ownerId, ...verified } });
            events.push({ setId: set.id, entityKind: "COMPATIBILITY", entityId: createdRow.id, eventType: "CREATED", after: rowView(createdRow, model) });
          }
          added++;
        }
        return { result: { model: compatibleView({ ...model, pending: false }), created, added, alreadyThere: already, variants: await variantResult(tx, ownerId, input.itemIds) }, events };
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
            status: "WITHDRAWN", reviewReason: SIMPLE_REMOVAL_REASON, verifiedAt: null, verifiedById: null, updatedById: ownerId, version: { increment: 1 } } });
          events.push({ setId: set.id, entityKind: "COMPATIBILITY", entityId: row!.id, eventType: "STATUS_CHANGED", before: rowView(row!, names), after: rowView(updated, names) });
          removed = true;
        }
        return { result: { removed, variant: (await variantResult(tx, ownerId, [itemId]))[0]! }, events };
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
