// Inventario I-10 (docs/inventory-v2-contract.md, 9.15): «También sirve para». The owner adds a model to one or many variants (it is
// VERIFIED with the seller's test as evidence) or takes it out (WITHDRAWN). Rows are never deleted: the history stays in
// compatibility_events. The search key of each variant is recomputed by the database (trigger item_compatibilities_search_keys).
import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { deviceNameKey } from "../schemas/compatibility.schema";
import type { addCompatibilitySchema, removeCompatibilitySchema } from "../schemas/inventory-v2.schema";
import { compatibleView, SIMPLE_EVIDENCE, SIMPLE_REMOVAL_REASON, splitDeviceName, type CompatibleModel } from "../services/item-compatibilities";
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

export function makeItemCompatibilityMethods(write: Write, read: Read, fail: Fail) {
  async function variantsOf(tx: Tx, ownerId: string, itemIds: string[]) {
    const items = await tx.inventoryItem.findMany({ where: { userId: ownerId, id: { in: itemIds } }, select: { id: true } });
    if (items.length !== itemIds.length) fail("VARIANT_NOT_FOUND");
  }
  async function modelName(tx: Tx, ownerId: string, modelId: string) {
    const model = await tx.deviceModel.findFirst({ where: { id: modelId, ownerId }, select: {
      id: true, retiredAt: true,
      names: { where: { ownerId, isCanonical: true, retiredAt: null }, take: 1, select: { label: true } },
      brand: { select: { retiredAt: true, names: { where: { ownerId, isCanonical: true, retiredAt: null }, take: 1, select: { label: true } } } },
    } });
    if (!model) return fail("MODEL_NOT_FOUND");
    if (model.retiredAt || model.brand.retiredAt) fail("DEVICE_RETIRED");
    return { modelId: model.id, name: model.names[0]?.label ?? "", brand: model.brand.names[0]?.label ?? "" };
  }
  /** The brand and the model by name: an existing name (canonical or alias) is reused, a new one is created with its events. */
  async function resolveByName(tx: Tx, ownerId: string, brandName: string, modelLabel: string, events: EventDraft[]) {
    const created = { brand: false, model: false };
    const brandKey = deviceNameKey(brandName);
    let brandId = (await tx.deviceBrandName.findFirst({ where: { ownerId, normalizedKey: brandKey }, select: { brandId: true } }))?.brandId;
    if (!brandId) {
      const brand = await tx.deviceBrand.create({ data: { ownerId, createdById: ownerId, updatedById: ownerId } });
      const name = await tx.deviceBrandName.create({ data: { ownerId, brandId: brand.id, label: brandName, normalizedKey: brandKey, isCanonical: true } });
      events.push({ entityKind: "BRAND", entityId: brand.id, eventType: "CREATED", after: { id: brand.id, name: brandName, version: brand.version, retiredAt: null } },
        { entityKind: "BRAND_NAME", entityId: name.id, eventType: "CANONICAL_CREATED", after: { id: name.id, label: name.label, isCanonical: true, retiredAt: null } });
      brandId = brand.id; created.brand = true;
    }
    const modelKey = deviceNameKey(modelLabel);
    const existing = await tx.deviceModelName.findFirst({ where: { ownerId, brandId, normalizedKey: modelKey }, select: { modelId: true } });
    if (existing) return { model: await modelName(tx, ownerId, existing.modelId), created };
    const model = await tx.deviceModel.create({ data: { ownerId, brandId, createdById: ownerId, updatedById: ownerId } });
    const name = await tx.deviceModelName.create({ data: { ownerId, brandId, modelId: model.id, label: modelLabel, normalizedKey: modelKey, isCanonical: true } });
    const view = await modelName(tx, ownerId, model.id);
    events.push({ entityKind: "MODEL", entityId: model.id, eventType: "CREATED", after: { id: model.id, name: view.name, version: model.version, retiredAt: null, brandId, brandName: view.brand, brandRetiredAt: null, manufacturerCode: null } },
      { entityKind: "MODEL_NAME", entityId: name.id, eventType: "CANONICAL_CREATED", after: { id: name.id, label: name.label, isCanonical: true, retiredAt: null } });
    created.model = true;
    return { model: view, created };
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
        const brand = proposal.brand ? await tx.deviceBrandName.findFirst({ where: { ownerId, normalizedKey: deviceNameKey(proposal.brand) },
          select: { brand: { select: { retiredAt: true, names: { where: { ownerId, isCanonical: true, retiredAt: null }, take: 1, select: { label: true } } } } } }) : null;
        const brandName = brand && !brand.brand.retiredAt ? brand.brand.names[0]?.label : undefined;
        return {
          models: models.filter(model => model.name).map(model => ({ modelId: model.modelId, name: model.name!, brand: model.brand ?? "", alias: model.alias })),
          proposal: { brand: brandName ?? proposal.brand, model: proposal.model, brandExists: Boolean(brandName) },
        };
      });
    },
    /** One model to 1..100 variants: one idempotent operation. VERIFIED with the seller's test; a removed one comes back VERIFIED. */
    addCompatibility(ownerId: string, input: z.infer<typeof addCompatibilitySchema>) {
      return write(ownerId, input.operationId, "COMPATIBILITY_SIMPLE_ADD", ownerId, input, "group", async tx => {
        await variantsOf(tx, ownerId, input.itemIds);
        const events: EventDraft[] = [];
        const { model, created } = "modelId" in input.model
          ? { model: await modelName(tx, ownerId, input.model.modelId), created: { brand: false, model: false } }
          : await resolveByName(tx, ownerId, input.model.brandName, input.model.modelName, events);
        const now = new Date();
        const verified = { status: "VERIFIED" as const, evidenceType: SIMPLE_EVIDENCE.evidenceType, evidenceReference: null, note: SIMPLE_EVIDENCE.note, reviewReason: null, verifiedAt: now, verifiedById: ownerId, updatedById: ownerId };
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
