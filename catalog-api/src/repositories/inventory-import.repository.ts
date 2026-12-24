import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { IMPORT_PART_SIZE, importRowSchema, type ImportRow } from "../schemas/inventory-import.schema";
import { precioVigente } from "../services/current-price";
import { bogotaToday } from "../services/expense-dates";
import { inventoryHash } from "../services/inventory-batch-plan";
import { categoryOf, importSummary, planImport, type ImportState, type ImportSummary, type PlanRow } from "../services/inventory-import-plan";
import { exportFiles, exportXlsx, pendingXlsx, previousSheetXlsx, type ExportProduct } from "../services/inventory-import-sheet";
import { keepDraftsOnCostChange, lockDraftSales, onlyCostChanged } from "../services/draft-cost";
import { attributeColumns, attributesOf } from "../services/inventory-v2";
import { deviceNameFold } from "../services/item-compatibilities";
import { entryAverage, type EntryAverage } from "../services/purchases";
import { lockInventoryOwner } from "./account-lock";
import { applyInventoryBatchMovements } from "./inventory.repository";
import { InventoryV2Error, lockInventoryWrite } from "./inventory-v2.repository";
import { addModelsToVariants, compatibleModelsFor, modelsInUse } from "./item-compatibilities.repository";
import { authorIn } from "../config/business-context";
import { recordActivity } from "./business-activity";

/**
 * Inventario I-11 (docs/inventory-v2-contract.md, 9.19): an imported file is kept in the tables of the batches, in parts of up to 200 rows.
 * Each part is one transaction with its own receipt, in order; a part applied answers its receipt again and never repeats. The parts of the
 * import carry `inputHash` = "IMP2:<import>:<file>", which tells them apart from the batches of the published panel (INV1).
 */
export const IMPORT_PREFIX = "IMP2:";
/** For the routes of the batches of before: the parts of an import are not theirs. */
export const notAnImport = { OR: [{ inputHash: null }, { NOT: { inputHash: { startsWith: IMPORT_PREFIX } } }] } satisfies Prisma.InventoryBatchWhereInput;

type Tx = Prisma.TransactionClient;
const fail = (code: string, details?: Record<string, unknown>): never => { throw new InventoryV2Error(code, details); };
type Plan = { format: "IMP2"; importId: string; part: number; parts: number; file: { rows: number; unchanged: number }; repeated: { appliedAt: string } | null; updateDetails: boolean; moveSections?: boolean; newCategories: string[]; rows: (PlanRow & { rowId: string })[] };
const receiptSchema = z.object({ appliedAt: z.string(), counts: z.object({ products: z.number(), variants: z.number(), updates: z.number(), details: z.number(), entries: z.number(), units: z.number(), compatibilities: z.number(), /** F4-3: only when there are some. */ moves: z.number().optional() }) });
export type ImportCounts = z.infer<typeof receiptSchema>["counts"];
type Batch = Prisma.InventoryBatchGetPayload<object>;
const planOf = (batch: Batch) => batch.plan as unknown as Plan;
const asJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonObject;
const importsOf = (userId: string, importId?: string) => ({ userId, inputHash: { startsWith: importId ? `${IMPORT_PREFIX}${importId}:` : IMPORT_PREFIX } });

export function makeInventoryImportRepository(database = prisma) {
  const transaction = <T>(work: (tx: Tx) => Promise<T>) => database.$transaction(work, { timeout: 30000, maxWait: 5000 });

  /** What the account has now, for the plan of a file. `importId`: its own entries are not «already imported». */
  async function loadState(tx: Tx, userId: string, importId: string, moveSections = false): Promise<ImportState> {
    const products = await tx.inventoryProduct.findMany({ where: { ownerId: userId }, select: { id: true, name: true, kind: true, status: true, brand: true, description: true, internalUse: true, category: { select: { name: true } } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    const sold = new Set(moveSections ? (await tx.$queryRaw<{ id: string }[]>`SELECT DISTINCT i."productId" AS id FROM "SaleLine" l JOIN "Sale" s ON s.id = l."saleId" JOIN inventory_items i ON i.id = l."inventoryItemId" WHERE s."userId" = ${userId} AND s.status <> 'DRAFT'`).map(row => row.id) : []);
    const items = await tx.inventoryItem.findMany({ where: { userId }, include: { commercialTerms: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    const fits = await compatibleModelsFor(tx, userId, null), { models, brands } = await modelsInUse(tx, userId), day = bogotaToday();
    const [retiredBrands, retiredModels] = [await tx.deviceBrandName.findMany({ where: { ownerId: userId, OR: [{ retiredAt: { not: null } }, { brand: { retiredAt: { not: null } } }] }, select: { normalizedKey: true } }),
      await tx.deviceModelName.findMany({ where: { ownerId: userId, OR: [{ retiredAt: { not: null } }, { model: { retiredAt: { not: null } } }] }, select: { normalizedKey: true, model: { select: { brand: { select: { names: { where: { ownerId: userId }, select: { normalizedKey: true } } } } } } } })];
    const recent = await tx.$queryRaw<{ itemId: string; quantity: number }[]>`SELECT m."itemId", m.quantity FROM inventory_movements m JOIN inventory_batches b ON b.id = m."batchId"
      WHERE b."userId" = ${userId} AND b."inputHash" LIKE ${`${IMPORT_PREFIX}%`} AND b."inputHash" NOT LIKE ${`${IMPORT_PREFIX}${importId}:%`} AND m.type = 'IN' AND m."createdAt" > now() AT TIME ZONE 'UTC' - interval '24 hours'`;
    return {
      products: products.map(product => ({ id: product.id, name: product.name, kind: product.kind, archived: product.status === "ARCHIVED", category: product.category?.name ?? null, brand: product.brand, description: product.description, internalUse: product.internalUse, sold: sold.has(product.id) })),
      items: items.map(item => {
        const terms = item.commercialTerms, offer = terms ? precioVigente(terms, day).offer : null;
        return { id: item.id, productId: item.productId, name: item.name, sku: item.sku, barcode: item.barcode, attributes: attributesOf(item), condition: item.condition, warrantyDays: item.warrantyDays, minimumStock: item.minimumStock, stock: item.stock, otherStock: item.damagedStock + item.atSupplierStock, dataVersion: item.dataVersion,
          price: terms?.unitSalePrice.toString() ?? null, cost: terms?.referenceUnitCost?.toString() ?? null, termsVersion: terms?.version ?? null, offerPrice: offer && (offer.status === "ACTIVE" || offer.status === "SCHEDULED") ? offer.price.toString() : null,
          models: (fits.get(item.id) ?? []).map(model => ({ modelId: model.modelId, pending: model.pending })), archived: item.archivedAt !== null };
      }),
      categories: await tx.inventoryCategory.findMany({ where: { ownerId: userId }, select: { id: true, name: true } }), models, brands,
      retired: new Set([...retiredBrands.map(row => row.normalizedKey), ...retiredModels.flatMap(row => row.model.brand.names.map(name => `${name.normalizedKey}|${row.normalizedKey}`))]),
      recentEntries: new Set(recent.map(row => `${row.itemId}|${row.quantity}`)),
    };
  }

  const batchesOf = async (tx: Tx, userId: string, importId: string) => (await tx.inventoryBatch.findMany({ where: importsOf(userId, importId) })).sort((a, b) => planOf(a).part - planOf(b).part);
  /** The import not finished, if any. `started`: some part is already applied. Only the light columns: there may be many applied ones. */
  async function pendingImport(tx: Tx, userId: string) {
    const open = await tx.inventoryBatch.findFirst({ where: { ...importsOf(userId), status: { notIn: ["APPLIED", "CANCELLED"] } }, select: { inputHash: true }, orderBy: { createdAt: "desc" } });
    if (!open) return null;
    const importId = open.inputHash!.split(":")[1]!;
    return { importId, started: await tx.inventoryBatch.count({ where: { ...importsOf(userId, importId), status: "APPLIED" } }) > 0 };
  }
  /** Previews never started: nothing points at their rows, so they go. */
  async function dropUnstarted(tx: Tx, userId: string, importId: string) {
    const ids = (await tx.inventoryBatch.findMany({ where: { ...importsOf(userId, importId), status: { not: "APPLIED" } }, select: { id: true } })).map(batch => batch.id);
    await tx.inventoryBatchRow.deleteMany({ where: { batchId: { in: ids } } });
    await tx.inventoryBatch.deleteMany({ where: { userId, id: { in: ids } } });
  }

  const rowView = (row: PlanRow, part: number | null, done: boolean) => {
    const { write, models, ...rest } = row;
    return { ...rest, part, done, isNew: Boolean(write?.variant), models: models.map(model => ({ label: model.label, isNew: "brandName" in model.input })) };
  };
  type View = { importId: string | null; status: "ERRORS" | "NOTHING" | "READY" | "PARTIAL" | "APPLIED"; rows: ReturnType<typeof rowView>[]; summary: ImportSummary; updateDetails: boolean; moveSections: boolean; repeatedFile: { appliedAt: string } | null; needsRepeatConfirmation: boolean;
    parts: { part: number; rows: number; planHash: string; status: "PENDING" | "APPLIED"; counts: ImportCounts | null }[] };
  /** A stored import as the panel shows it: the applied parts with their receipt and the ones still to do. */
  function viewOf(batches: Batch[]): View {
    const plans = batches.map(planOf), first = plans[0]!, rows = plans.flatMap(plan => plan.rows), applied = batches.filter(batch => batch.status === "APPLIED").length;
    const summary = importSummary(rows, []);
    return { importId: first.importId, status: applied === batches.length ? "APPLIED" : rows.some(row => row.errors.length) ? "ERRORS" : applied ? "PARTIAL" : "READY",
      rows: batches.flatMap(batch => planOf(batch).rows.map(({ rowId: _rowId, ...row }) => rowView(row, planOf(batch).part, batch.status === "APPLIED"))),
      summary: { ...summary, rows: first.file.rows, unchanged: first.file.unchanged + summary.unchanged, newCategories: [...new Set(plans.flatMap(plan => plan.newCategories))] }, updateDetails: first.updateDetails, moveSections: first.moveSections === true, repeatedFile: first.repeated,
      needsRepeatConfirmation: batches.some(batch => batch.status !== "APPLIED" && needsAccept(planOf(batch))),
      parts: batches.map(batch => ({ part: planOf(batch).part, rows: planOf(batch).rows.length, planHash: batch.planHash ?? "", status: batch.status === "APPLIED" ? "APPLIED" : "PENDING", counts: batch.status === "APPLIED" ? receiptSchema.parse(batch.receipt).counts : null })) };
  }
  const needsAccept = (plan: Plan) => plan.rows.some(row => row.repeat || (plan.repeated && row.entry));

  return {
    /** «Revisar»: what the file will do. With errors, or with nothing to do, nothing is kept. */
    preview(userId: string, importId: string, rows: ImportRow[], updateDetails = false, moveSections = false) {
      return transaction(async tx => {
        await lockInventoryWrite(tx, userId, "standard");
        const pending = await pendingImport(tx, userId);
        if (pending?.started) fail("IMPORT_IN_PROGRESS", { importId: pending.importId });
        if (pending) await dropUnstarted(tx, userId, pending.importId);
        if (await tx.inventoryBatch.count({ where: importsOf(userId, importId) })) fail("IMPORT_DONE");
        const ordered = [...rows].sort((a, b) => a.row - b.row), state = await loadState(tx, userId, importId, moveSections), plan = planImport(ordered, state, randomUUID, updateDetails, moveSections), summary = importSummary(plan, state.categories.map(category => category.name));
        // The same content, whatever its row numbers: an empty cell and one left out are the same.
        const fileHash = inventoryHash(ordered.map(row => Object.fromEntries(Object.entries(row.values).filter(([, value]) => value?.trim()))));
        const prior = summary.entries ? await tx.inventoryBatch.findFirst({ where: { ...importsOf(userId), status: "APPLIED", inputHash: { startsWith: IMPORT_PREFIX, endsWith: `:${fileHash}` } }, orderBy: { updatedAt: "desc" }, select: { updatedAt: true } }) : null;
        const repeated = prior ? { appliedAt: prior.updatedAt.toISOString() } : null, work = plan.flatMap((row, index) => row.actions.length ? [{ row, source: ordered[index]! }] : []);
        if (summary.withErrors || !work.length) return { importId: null, status: summary.withErrors ? "ERRORS" as const : "NOTHING" as const, rows: plan.map(row => rowView(row, null, false)), summary, updateDetails, moveSections, repeatedFile: repeated, needsRepeatConfirmation: false, parts: [] } satisfies View;
        const parts = Math.ceil(work.length / IMPORT_PART_SIZE), created = Date.now(), newCategories = new Set(summary.newCategories);
        const batches: Prisma.InventoryBatchCreateManyInput[] = [], batchRows: Prisma.InventoryBatchRowCreateManyInput[] = [];
        for (let part = 1; part <= parts; part++) {
          const id = randomUUID(), slice = work.slice((part - 1) * IMPORT_PART_SIZE, part * IMPORT_PART_SIZE).map(entry => ({ ...entry, rowId: randomUUID() }));
          const own = slice.flatMap(({ row }) => { const category = categoryOf(row); return category && newCategories.delete(category) ? [category] : []; });
          const stored: Plan = { format: "IMP2", importId, part, parts, file: { rows: summary.rows, unchanged: summary.unchanged }, repeated, updateDetails, ...(moveSections ? { moveSections } : {}), newCategories: own, rows: slice.map(({ row, rowId }) => ({ ...row, rowId })) };
          batches.push({ id, userId, source: "XLSX", status: "READY", previewRevision: 1, totalRows: slice.length, reason: null, inputHash: `${IMPORT_PREFIX}${importId}:${fileHash}`, planHash: inventoryHash(stored), applyOperationId: randomUUID(), plan: asJson(stored), createdAt: new Date(created + part) });
          batchRows.push(...slice.map(({ row, source, rowId }) => ({ batchId: id, rowId, rowNumber: row.row, reservedItemId: row.write!.itemId, values: asJson(source) })));
        }
        await tx.inventoryBatch.createMany({ data: batches });
        for (let start = 0; start < batchRows.length; start += 500) await tx.inventoryBatchRow.createMany({ data: batchRows.slice(start, start + 500) });
        const view = viewOf(await batchesOf(tx, userId, importId)), partOf = new Map(view.rows.map(row => [row.row, row.part]));
        return { ...view, summary, rows: plan.map(row => rowView(row, partOf.get(row.row) ?? null, false)) };
      });
    },

    /** The parts still to do, planned again with what the account has now (after a 409 IMPORT_STALE). The applied ones stay. */
    review(userId: string, importId: string) {
      return transaction(async tx => {
        await lockInventoryWrite(tx, userId, "standard");
        const batches = await batchesOf(tx, userId, importId), open = batches.filter(batch => !["APPLIED", "CANCELLED"].includes(batch.status));
        if (!open.length) fail("IMPORT_NOT_FOUND");
        const stored = await tx.inventoryBatchRow.findMany({ where: { batchId: { in: open.map(batch => batch.id) } }, orderBy: { rowNumber: "asc" } });
        const moveSections = planOf(open[0]!).moveSections === true, state = await loadState(tx, userId, importId, moveSections), plan = planImport(stored.map(row => importRowSchema.parse(row.values)), state, randomUUID, planOf(open[0]!).updateDetails, moveSections), byRow = new Map(plan.map(row => [row.row, row]));
        const known = new Set(state.categories.map(category => category.name)), summary = importSummary(plan, [...known]), newCategories = new Set(summary.newCategories);
        for (const batch of open) {
          const before = planOf(batch), rows = before.rows.map(row => ({ ...byRow.get(row.row)!, rowId: row.rowId }));
          const own = rows.flatMap(row => { const category = categoryOf(row); return category && newCategories.delete(category) ? [category] : []; }), next: Plan = { ...before, newCategories: own, rows };
          // With an error anywhere nothing else is applied: the parts go in order and the file is confirmed as a whole.
          await tx.inventoryBatch.update({ where: { id: batch.id }, data: { status: summary.withErrors ? "INVALID" : "READY", plan: asJson(next), planHash: inventoryHash(next), previewRevision: { increment: 1 }, applyOperationId: randomUUID() } });
        }
        return viewOf(await batchesOf(tx, userId, importId));
      });
    },

    /**
     * One part: account money lock → users → identity → models (lockInventoryWrite), the batch (its receipt), then references and variants
     * FOR UPDATE by id. Whatever changed since the preview refuses the whole part (IMPORT_STALE); the stock does not, because it is added, unless the
     * average cost that the owner confirmed would be another one (F2c-2b).
     */
    async apply(userId: string, importId: string, part: number, input: { planHash: string; acceptRepeat: boolean }) {
      try {
        return await transaction(async tx => {
          await lockInventoryWrite(tx, userId, "money-group");
          const batches = await batchesOf(tx, userId, importId), batch = batches.find(row => planOf(row).part === part);
          if (!batch) fail("IMPORT_NOT_FOUND");
          // F2c-2b: a new cost keeps the sales in draft. They go before the batch and the variants (Agents.md, lock order).
          const drafts = batch!.status === "READY" ? await lockDraftSales(tx, userId, planOf(batch!).rows.flatMap(row => row.write?.terms && !row.write.variant ? [row.write.itemId] : [])) : [];
          await tx.$queryRaw`SELECT id FROM inventory_batches WHERE id = ${batch!.id} AND "userId" = ${userId} FOR UPDATE`;
          const answer = (receipt: unknown, idempotent: boolean) => ({ importId, part, parts: batches.length, ...receiptSchema.parse(receipt), idempotent, finished: batches.every(row => row.id === batch!.id || row.status === "APPLIED") });
          if (batch!.status === "APPLIED") return answer(batch!.receipt, true);
          if (batch!.status === "CANCELLED") fail("IMPORT_DISCARDED");
          if (batches.some(row => planOf(row).part < part && row.status !== "APPLIED")) fail("IMPORT_PART_ORDER");
          if (batch!.status !== "READY" || batch!.planHash !== input.planHash) fail("IMPORT_STALE");
          const plan = planOf(batch!);
          if (needsAccept(plan) && !input.acceptRepeat) fail("IMPORT_REPEATED");
          const receipt = await writePart(tx, userId, batch!, plan, drafts);
          await tx.inventoryBatch.update({ where: { id: batch!.id }, data: { status: "APPLIED", receipt: asJson(receipt) } });
          return answer(receipt, false);
        });
      } catch (error) {
        // A SKU, barcode or category created between the check and the write by something that does not take these locks.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return fail("IMPORT_STALE");
        throw error;
      }
    },

    /** Forgets what is still to do. What was applied stays, with its receipt. */
    discard(userId: string, importId: string) {
      return transaction(async tx => {
        await lockInventoryWrite(tx, userId, "standard");
        const batches = await tx.inventoryBatch.findMany({ where: importsOf(userId, importId), select: { id: true, status: true } });
        if (!batches.length) return { discarded: 0 };
        const open = batches.filter(batch => !["APPLIED", "CANCELLED"].includes(batch.status));
        if (batches.some(batch => batch.status === "APPLIED")) await tx.inventoryBatch.updateMany({ where: { userId, id: { in: open.map(batch => batch.id) } }, data: { status: "CANCELLED" } });
        else await dropUnstarted(tx, userId, importId);
        return { discarded: open.length };
      });
    },

    /** What the screen needs to open: an import not finished, whether there is a document of the old sheet, and how many files the export is. */
    overview(userId: string) {
      return database.$transaction(async tx => {
        await lockInventoryOwner(tx, userId);
        const pending = await pendingImport(tx, userId), variants = await tx.inventoryProduct.findMany({ where: { ownerId: userId, status: "ACTIVE" }, orderBy: [{ internalUse: "asc" }, { name: "asc" }, { id: "asc" }], select: { _count: { select: { variants: { where: { archivedAt: null } } } } } });
        const files = exportFiles(variants.map(product => ({ items: Array.from({ length: product._count.variants }) }) as unknown as ExportProduct));
        return { current: pending ? viewOf(await batchesOf(tx, userId, pending.importId)) : null, previousSheet: await tx.inventoryWorkbook.count({ where: { userId } }) > 0,
          export: { products: variants.length, variants: variants.reduce((total, product) => total + product._count.variants, 0), files: files.length } };
      }, { isolationLevel: "RepeatableRead", timeout: 15000 });
    },
    /** «Exportar mi inventario»: the active references of the account in the format of the template. */
    exportFile(userId: string, file: number) {
      return database.$transaction(async tx => {
        await lockInventoryOwner(tx, userId);
        const products = await tx.inventoryProduct.findMany({ where: { ownerId: userId, status: "ACTIVE" }, orderBy: [{ internalUse: "asc" }, { name: "asc" }, { id: "asc" }],
          select: { id: true, name: true, kind: true, internalUse: true, brand: true, description: true, category: { select: { name: true } }, variants: { where: { archivedAt: null }, include: { commercialTerms: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } });
        const files = exportFiles(products.map(product => ({ ...product, archived: false, category: product.category?.name ?? null, items: product.variants })) as unknown as ExportProduct[]), chosen = files[file - 1];
        if (!chosen) return fail("IMPORT_FILE_NOT_FOUND");
        const items = chosen.flatMap(product => product.items as unknown as (typeof products)[number]["variants"]), fits = await compatibleModelsFor(tx, userId, items.map(item => item.id));
        // A name with the separators of the column could not be read back: it is left out, and coming back empty changes nothing.
        const labels = (id: string) => (fits.get(id) ?? []).filter(model => !model.pending).map(model => `${model.brand} ${model.name}`.trim()).filter(label => !/[,;\n]/.test(label));
        const bytes = exportXlsx(chosen.map(product => ({ ...product, items: (product.items as unknown as (typeof products)[number]["variants"]).map(item => ({ id: item.id, productId: item.productId, name: item.name, sku: item.sku, barcode: item.barcode, attributes: attributesOf(item), condition: item.condition,
          warrantyDays: item.warrantyDays, minimumStock: item.minimumStock, stock: item.stock, dataVersion: item.dataVersion, price: item.commercialTerms?.unitSalePrice.toString() ?? null, cost: item.commercialTerms?.referenceUnitCost?.toString() ?? null, termsVersion: null, offerPrice: null,
          models: labels(item.id).map(label => ({ label })) })) })));
        await recordActivity(tx, userId, "INVENTORY_EXPORTED", "INVENTORY");
        return { bytes, files: files.length };
      }, { isolationLevel: "RepeatableRead", timeout: 30000 });
    },
    /** The rows still to import, to correct them in Excel. */
    async pendingFile(userId: string, importId: string) {
      const rows = await database.inventoryBatchRow.findMany({ where: { batch: { ...importsOf(userId, importId), status: { notIn: ["APPLIED", "CANCELLED"] }, user: { closedAt: null } } }, orderBy: { rowNumber: "asc" } });
      if (!rows.length) fail("IMPORT_NOT_FOUND");
      return pendingXlsx(rows.map(row => importRowSchema.parse(row.values)));
    },
    /** The document of the free sheet retired in I-3, read only. Its tables go in a later migration (docs/estado.md). */
    async previousSheet(userId: string) {
      const saved = await database.inventoryWorkbook.findFirst({ where: { userId, user: { closedAt: null } }, select: { snapshot: true } }), bytes = saved && previousSheetXlsx(saved.snapshot);
      return bytes ?? fail("PREVIOUS_SHEET_NOT_FOUND");
    },
  };

  /** The writes of a part, in sets and not row by row. The caller holds every lock. */
  async function writePart(tx: Tx, userId: string, batch: Batch, plan: Plan, drafts: string[]) {
    const stale = (): never => fail("IMPORT_STALE"), rows = plan.rows.flatMap(row => row.write ? [{ ...row, write: row.write }] : []);
    const fresh = rows.filter(row => row.write.variant), known = rows.filter(row => !row.write.variant), newProducts = fresh.flatMap(row => row.write.product ? [{ id: row.write.productId, ...row.write.product }] : []);
    const createdHere = new Set(newProducts.map(product => product.id)), productIds = [...new Set(rows.map(row => row.write.productId))].filter(id => !createdHere.has(id)).sort(), itemIds = known.map(row => row.write.itemId).sort();
    const products = productIds.length ? await tx.$queryRaw<{ id: string; status: string; kind: string; internalUse: boolean; brand: string | null; description: string | null; category: string | null }[]>`SELECT id, status::text AS status, kind::text AS kind, "internalUse", brand, description, (SELECT c.name FROM inventory_categories c WHERE c.id = "categoryId") AS category FROM inventory_products WHERE "ownerId" = ${userId} AND id = ANY(${productIds}) ORDER BY id FOR UPDATE` : [];
    if (products.length !== productIds.length || products.some(product => product.status !== "ACTIVE")) stale();
    const items = itemIds.length ? await tx.$queryRaw<{ id: string; productId: string; dataVersion: number; archived: boolean }[]>`SELECT id, "productId", "dataVersion", "archivedAt" IS NOT NULL AS archived FROM inventory_items WHERE "userId" = ${userId} AND id = ANY(${itemIds}) ORDER BY id FOR UPDATE` : [];
    // I-12: a variant archived with «Quitar variante» since the preview.
    if (items.some(item => item.archived)) stale();
    // F2c-2b: the entries with a cost, averaged again under the locks: what is written is what the preview showed. A preview of the API before has no average.
    const averages = new Map<string, EntryAverage>(), current = new Map((await tx.inventoryItem.findMany({ where: { userId, id: { in: itemIds } }, include: { commercialTerms: { select: { referenceUnitCost: true } } } })).map(item => [item.id, item]));
    for (const row of rows) if (row.entry) {
      if (row.entry.average === undefined) stale();
      if (row.entry.average === null) continue;
      const item = current.get(row.write.itemId), average = entryAverage(item ? item.stock + item.damagedStock + item.atSupplierStock : 0, item?.commercialTerms?.referenceUnitCost ?? null, BigInt(row.entry.unitCost), row.entry.quantity);
      if (!average || average.costAfter.toString() !== row.entry.average.costAfter || (average.costBefore?.toString() ?? null) !== row.entry.average.costBefore) stale();
      averages.set(row.write.itemId, average!);
    }
    const itemById = new Map(items.map(item => [item.id, item])), versions = new Map((await tx.itemCommercialTerms.findMany({ where: { userId, itemId: { in: itemIds } }, select: { itemId: true, version: true } })).map(row => [row.itemId, row.version]));
    for (const { write } of known) {
      const item = itemById.get(write.itemId);
      if (!item || item.productId !== write.productId || (write.minimumStock && write.minimumStock.expectedDataVersion !== item.dataVersion) || (write.itemDetails && write.itemDetails.expectedDataVersion !== item.dataVersion) || (write.terms && write.terms.expectedVersion !== (versions.get(item.id) ?? null))) stale();
    }
    // The ficha of a reference: each value must replace the one of the preview (its version also rises with a variant of an earlier part).
    const productDetails = rows.flatMap(({ write }) => write.productDetails.map(change => ({ ...change, productId: write.productId }))), productById = new Map(products.map(product => [product.id, product]));
    if (productDetails.some(change => productById.get(change.productId)?.[change.field] !== change.before)) stale();
    const sections = rows.flatMap(({ write }) => write.section ? [{ ...write.section, productId: write.productId }] : []);
    if (sections.some(change => productById.get(change.productId)?.internalUse !== change.before)) stale();
    if (sections.some(change => change.after && productById.get(change.productId)!.kind !== "QUANTITY")) stale();
    const itemDetails = known.flatMap(({ write }) => write.itemDetails ? [{ id: write.itemId, ...write.itemDetails }] : []);
    const newBarcodes = itemDetails.flatMap(change => change.barcode ?? []);
    if (newBarcodes.length && await tx.inventoryItem.count({ where: { userId, barcode: { in: newBarcodes } } })) stale();
    // The kind of a reference may have changed (to units with IMEI) since the preview.
    const kindById = new Map([...products, ...newProducts].map(product => [product.id, product.kind]));
    if (rows.some(row => row.entry && kindById.get(row.write.productId) !== "QUANTITY")) stale();
    if (newProducts.length) {
      const names = new Set((await tx.inventoryProduct.findMany({ where: { ownerId: userId, status: "ACTIVE" }, select: { name: true } })).map(product => deviceNameFold(product.name)));
      if (newProducts.some(product => names.has(deviceNameFold(product.name)))) stale();
    }
    if (fresh.length) {
      const skus = fresh.map(row => row.write.variant!.sku.toUpperCase()), barcodes = fresh.flatMap(row => row.write.variant!.barcode ?? []);
      const [taken] = await tx.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM inventory_items WHERE "userId" = ${userId} AND (upper(sku) = ANY(${skus}::text[]) OR barcode = ANY(${barcodes}::text[]))`;
      if (taken!.total) stale();
      const siblings = await tx.inventoryItem.findMany({ where: { userId, productId: { in: productIds } }, select: { productId: true, name: true } }), names = new Set(siblings.map(item => `${item.productId}|${deviceNameFold(item.name)}`));
      if (fresh.some(row => names.has(`${row.write.productId}|${deviceNameFold(row.write.variant!.name)}`))) stale();
    }

    // Categories and references.
    const categoryIds = new Map((await tx.inventoryCategory.findMany({ where: { ownerId: userId }, orderBy: { position: "desc" } })).map(category => [deviceNameFold(category.name), category.id]));
    const wanted = [...new Map(rows.flatMap(row => categoryOf(row) ?? []).filter(name => !categoryIds.has(deviceNameFold(name))).map(name => [deviceNameFold(name), name]))];
    if (wanted.length) {
      const last = await tx.inventoryCategory.aggregate({ where: { ownerId: userId }, _max: { position: true } }), data = wanted.map(([key, name], index) => ({ key, row: { id: randomUUID(), ownerId: userId, name, position: (last._max.position ?? -1) + 1 + index } }));
      await tx.inventoryCategory.createMany({ data: data.map(entry => entry.row) });
      for (const entry of data) categoryIds.set(entry.key, entry.row.id);
    }
    // One millisecond apart, so the lists keep the order of the file.
    const now = Date.now(), at = (index: number) => new Date(now + index);
    if (newProducts.length) await tx.inventoryProduct.createMany({ data: newProducts.map((product, index) => ({ id: product.id, ownerId: userId, name: product.name, kind: product.kind, internalUse: product.internalUse ?? false, brand: product.brand, description: product.description, categoryId: product.category ? categoryIds.get(deviceNameFold(product.category))! : null, createdAt: at(index) })) });
    if (fresh.length) {
      await tx.inventoryItem.createMany({ data: fresh.map(({ write }, index) => { const variant = write.variant!;
        return { id: write.itemId, userId, productId: write.productId, name: variant.name, sku: variant.sku, barcode: variant.barcode, minimumStock: variant.minimumStock, condition: variant.condition, warrantyDays: variant.warrantyDays, ...attributeColumns(variant.attributes), createdAt: at(index) }; }) });
      const grown = [...new Set(fresh.map(row => row.write.productId))].filter(id => !createdHere.has(id));
      if (grown.length) await tx.inventoryProduct.updateMany({ where: { ownerId: userId, id: { in: grown } }, data: { version: { increment: 1 } } });
    }
    // The ficha, with «Actualizar también los datos de la ficha»: one write per reference. The triggers keep the search and the versions.
    const changesByProduct = new Map<string, Prisma.InventoryProductUncheckedUpdateManyInput>();
    for (const change of productDetails) changesByProduct.set(change.productId, { ...changesByProduct.get(change.productId), ...(change.field === "category" ? { categoryId: categoryIds.get(deviceNameFold(change.after))! } : { [change.field]: change.after }) });
    for (const [id, data] of changesByProduct) await tx.inventoryProduct.updateMany({ where: { ownerId: userId, id }, data: { ...data, version: { increment: 1 } } });
    // F4-3: between Inventario and Repuestos; a part gives back its place among the featured ones of the store.
    for (const change of sections) await tx.inventoryProduct.updateMany({ where: { ownerId: userId, id: change.productId }, data: { internalUse: change.after, ...(change.after ? { featuredAt: null } : {}), version: { increment: 1 } } });
    if (itemDetails.length) await tx.$executeRaw`UPDATE inventory_items i SET barcode = COALESCE(x.barcode, i.barcode), "warrantyDays" = COALESCE(x."warrantyDays", i."warrantyDays"), condition = COALESCE(x.condition::"InventoryItemCondition", i.condition), "updatedAt" = CURRENT_TIMESTAMP
      FROM jsonb_to_recordset(${JSON.stringify(itemDetails)}::jsonb) AS x(id text, barcode text, "warrantyDays" integer, condition text) WHERE i.id = x.id AND i."userId" = ${userId}`;
    const minimums = known.flatMap(({ write }) => write.minimumStock ? [{ id: write.itemId, minimum: write.minimumStock.value }] : []);
    if (minimums.length) await tx.$executeRaw`UPDATE inventory_items i SET "minimumStock" = x.minimum, "updatedAt" = CURRENT_TIMESTAMP FROM jsonb_to_recordset(${JSON.stringify(minimums)}::jsonb) AS x(id text, minimum integer) WHERE i.id = x.id AND i."userId" = ${userId}`;
    // Prices and costs: a new version of the terms (trigger inventory_terms_version); an offer stays and the one price function pauses it.
    const terms = rows.flatMap(({ write }) => write.terms ? [{ itemId: write.itemId, price: write.terms.price, cost: write.terms.cost }] : []);
    const oldTerms = drafts.length ? new Map((await tx.itemCommercialTerms.findMany({ where: { userId, itemId: { in: terms.map(row => row.itemId) } } })).map(row => [row.itemId, row])) : new Map<string, never>();
    if (terms.length) await tx.$executeRaw`INSERT INTO item_commercial_terms ("itemId", "userId", "unitSalePrice", "referenceUnitCost", "updatedAt") SELECT x."itemId", ${userId}, x.price, x.cost, CURRENT_TIMESTAMP FROM jsonb_to_recordset(${JSON.stringify(terms)}::jsonb) AS x("itemId" text, price bigint, cost bigint)
      ON CONFLICT ("itemId") DO UPDATE SET "unitSalePrice" = EXCLUDED."unitSalePrice", "referenceUnitCost" = EXCLUDED."referenceUnitCost", "updatedAt" = CURRENT_TIMESTAMP`;
    // Section 18 of the contract of Ventas: a change of only the cost keeps the sales in draft.
    if (oldTerms.size) for (const saved of await tx.itemCommercialTerms.findMany({ where: { userId, itemId: { in: [...oldTerms.keys()] } } })) {
      const old = oldTerms.get(saved.itemId)!;
      if (onlyCostChanged(old, saved)) await keepDraftsOnCostChange(tx, drafts, saved.itemId, old.version, saved.version, saved.referenceUnitCost);
    }
    // The stock: always an entry, never a value.
    const operationId = batch.applyOperationId!, [, month, day] = bogotaToday().split("-"), reason = `Importación del ${day}/${month}`;
    const entries = rows.flatMap(row => row.entry ? [{ itemId: row.write.itemId, input: { key: operationId, type: "IN" as const, quantity: row.entry.quantity, reason }, batch: { id: batch.id, rowId: row.rowId, operationId }, average: averages.get(row.write.itemId) }] : []);
    const movements = new Map((await applyInventoryBatchMovements(tx, userId, entries)).map(movement => [movement.itemId, movement.id]));
    // «También sirve para», with its receipt and its events.
    const withModels = rows.filter(row => row.models.length); let compatibilities = 0;
    if (withModels.length) {
      const result = await addModelsToVariants(tx, userId, withModels.map(row => ({ itemId: row.write.itemId, models: row.models.map(model => model.input) })), code => code === "MODEL_LIMIT" || code === "MODEL_NOT_FOUND" || code === "DEVICE_RETIRED" || code === "COMPATIBILITY_OWN_MODEL" ? stale() : fail(code));
      compatibilities = result.added;
      await tx.compatibilityOperation.create({ data: { ownerId: userId, operationId, resourceKind: "INVENTORY_IMPORT", resourceId: batch.id, requestHash: batch.planHash!, responseSnapshot: { added: result.added, createdModels: result.createdModels.length, createdBrands: result.createdBrands.length } } });
      for (let start = 0; start < result.events.length; start += 500) await tx.compatibilityEvent.createMany({ data: result.events.slice(start, start + 500).map(event => ({ ownerId: userId, operationId, setId: event.setId, actorId: authorIn(userId), entityKind: event.entityKind, entityId: event.entityId, eventType: event.eventType,
        before: event.before === undefined ? Prisma.DbNull : asJson(event.before), after: asJson(event.after) })) });
    }
    // S-2: ids, states and amounts only.
    const counts: ImportCounts = { products: newProducts.length, variants: fresh.length, updates: rows.filter(row => row.actions.includes("UPDATE")).length, details: rows.filter(row => row.actions.includes("DETAILS")).length, entries: entries.length, units: entries.reduce((total, entry) => total + entry.input.quantity, 0), compatibilities, ...(sections.length ? { moves: sections.length } : {}) };
    return { format: "IMP2", operationId, part: plan.part, appliedAt: new Date().toISOString(), counts, rows: rows.map(row => ({ rowId: row.rowId, itemId: row.write.itemId, actions: row.actions, movementId: movements.get(row.write.itemId) ?? null })) };
  }
}
export type InventoryImportRepository = ReturnType<typeof makeInventoryImportRepository>;
