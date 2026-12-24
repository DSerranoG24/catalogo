import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import type { SaveBusinessProfile } from "../schemas/business-profile.schema";
import { BUSINESS_FIELDS, makeBusinessProfileRepository } from "./business-profile.repository";
import { makeOwnerStoreRepository } from "./owner-store.repository";
import { assertStoreReceipt, STORE_OPERATION_KINDS } from "./store-operations";

// C-7b (docs/catalog-contract.md, 7): the receipts of the store and «Mi negocio» keep ids, states and counts. A repeated operation answers
// the same and writes nothing; no receipt carries a field of the ficha nor a value written in it.
const owner = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b", storeId = "5e5e5e5e-5e5e-4e5e-8e5e-5e5e5e5e5e5e";
const categoryIds = ["1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c", "2c2c2c2c-2c2c-4c2c-8c2c-2c2c2c2c2c2c"];
const productId = "3d3d3d3d-3d3d-4d3d-8d3d-3d3d3d3d3d3d";
const operation = (digit: string) => `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;
/** Every field of the ficha with a value nobody else writes, so it is found in any receipt that kept it. */
const MARK = "dato-de-la-ficha";
const ficha = Object.fromEntries(BUSINESS_FIELDS.filter(field => field !== "logoUrl").map(field => [field, `${MARK}-${field}`])) as Record<string, string>;

/** Strict in-memory double of one owner: transactions roll back, and a delegate or a query that is not expected fails. */
function fake() {
  type Row = Record<string, unknown>;
  let state = {
    catalog: null as Row | null, profile: null as Row | null, receipts: [] as Row[], featured: null as Date | null,
    categories: categoryIds.map((id, index) => ({ id, name: `${MARK}-categoría-${index}`, icon: null, position: index, ownerId: owner })),
    settings: new Map<string, { hidden: boolean; position: number }>(),
  };
  let active = false;
  const pick = (row: Row | null, select?: Record<string, unknown>) => !row ? null : select ? Object.fromEntries(Object.keys(select).filter(key => key in row).map(key => [key, row[key]])) : { ...row };
  const writing = () => assert.ok(active, "every write is inside the transaction");
  const delegates: Record<string, object> = {
    storeOperation: {
      findUnique: async ({ where }: any) => structuredClone(state.receipts.find(row => row.ownerId === where.ownerId_operationId.ownerId && row.operationId === where.ownerId_operationId.operationId) ?? null),
      create: async ({ data }: any) => { writing(); assert.ok(!state.receipts.some(row => row.operationId === data.operationId)); state.receipts.push(structuredClone(data)); },
    },
    businessProfile: {
      findUnique: async ({ where, select }: any) => { assert.equal(where.ownerId, owner); return pick(state.profile, select); },
      findFirst: async () => null,
      create: async ({ data }: any) => { writing(); assert.equal(state.profile, null); state.profile = { country: "CO", version: 1, ...Object.fromEntries(BUSINESS_FIELDS.map(field => [field, null])), businessName: null, ...data }; },
      update: async ({ data }: any) => { writing(); const { version, ...rest } = data; state.profile = { ...state.profile!, ...rest, version: (state.profile!.version as number) + (version?.increment ?? 0) }; },
    },
    catalog: {
      findFirst: async ({ where, select }: any) => { assert.equal(where.userId, owner); return pick(state.catalog, select); },
      findUnique: async ({ where }: any) => state.catalog && where.publicId === state.catalog.publicId ? { id: state.catalog.id } : null,
      create: async ({ data }: any) => { writing(); state.catalog = { id: storeId, ...Object.fromEntries(BUSINESS_FIELDS.map(field => [field, null])), description: null, themePreset: null, layoutPreset: null, archivedAt: null, ...data }; return { id: storeId }; },
      update: async ({ where, data }: any) => { writing(); assert.equal(where.id, storeId); state.catalog = { ...state.catalog!, ...data }; },
    },
    inventoryCategory: { findMany: async ({ where }: any) => { assert.equal(where.ownerId, owner); return state.categories.map(category => ({ ...category, storeSettings: state.settings.has(category.id) ? [state.settings.get(category.id)] : [] })); } },
    storeCategorySettings: { upsert: async ({ where, create }: any) => { writing(); state.settings.set(where.ownerId_categoryId.categoryId, { hidden: create.hidden, position: create.position }); } },
    inventoryProduct: {
      findMany: async () => [],
      count: async () => state.featured ? 1 : 0,
      update: async ({ data }: any) => { writing(); state.featured = data.featuredAt; },
    },
    inventoryItem: { findMany: async () => [] }, itemCommercialTerms: { findMany: async () => [] }, inventoryItemImage: { findMany: async () => [] }, inventoryProductImage: { findMany: async () => [] },
  };
  const database: typeof prisma = new Proxy(prisma, { get(_target, key) {
    if (key === "$transaction") return async (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
      const before = { ...structuredClone({ ...state, settings: [...state.settings] }), settings: new Map(state.settings) };
      active = true;
      try { return await work(database); } catch (error) { state = before as typeof state; throw error; } finally { active = false; }
    };
    if (key === "$executeRaw") return async (sql: TemplateStringsArray) => { assert.match(sql.join(""), /pg_advisory_xact_lock/); return 0; };
    if (key === "$queryRaw") return async (sql: TemplateStringsArray) => {
      const text = sql.join("?");
      if (text.includes("FROM businesses")) return [{ id: owner }];
      if (text.includes("AS published FROM catalogs")) return state.catalog ? [{ published: Boolean(state.catalog.active) }] : [];
      if (text.includes("FROM catalogs")) return state.catalog ? [{ id: storeId }] : [];
      if (text.includes("FROM business_profiles")) return state.profile ? [{ ownerId: owner }] : [];
      if (text.includes("FROM inventory_categories")) return state.categories.map(({ id }) => ({ id }));
      if (text.includes("FROM inventory_products")) return [{ status: "ACTIVE", kind: "QUANTITY", featuredAt: state.featured }];
      // I-10: the compatible models of the store (none here).
      if (text.includes("FROM compatibility_sets")) return [];
      throw new Error(`Unexpected query ${text.slice(0, 80)}`);
    };
    if (typeof key === "string" && delegates[key]) return delegates[key];
    throw new Error(`Unexpected delegate ${String(key)}`);
  } });
  return { database, get receipts() { return state.receipts; } };
}

/** Fails if a receipt has a field of the ficha, the name of the business, or any value written in the ficha or the store. */
function withoutPersonalData(receipts: Record<string, unknown>[], written: string[]) {
  assert.ok(receipts.length > 0);
  for (const receipt of receipts) {
    assert.deepEqual(Object.keys(receipt).sort(), ["kind", "operationId", "ownerId", "requestHash", "result"], "a receipt has only its columns");
    assertStoreReceipt(receipt.result);
    const keys = Object.keys(receipt.result as object), text = JSON.stringify(receipt);
    for (const field of [...BUSINESS_FIELDS, "businessName", "name", "store", "categories", "slug", "publicId"]) assert.ok(!keys.includes(field), `the receipt ${receipt.kind} keeps «${field}»`);
    for (const value of [MARK, ...written]) assert.ok(!text.includes(value), `the receipt ${receipt.kind} keeps «${value}»`);
  }
}

test("the rule of the receipts: flat, numbers and booleans, identifiers only under «…Id»", () => {
  for (const ok of [{ storeId }, { published: true }, { productId, featured: false, count: 3 }, { version: 2 }, { products: 1, photos: 0, files: 5 }, {}]) assert.doesNotThrow(() => assertStoreReceipt(ok));
  for (const bad of [{ name: "Tienda" }, { storeId: "Mi Tienda" }, { storeId: "a".repeat(65) }, { whatsappPhone: "+573001234567" }, { store: { id: storeId } }, { categories: [] },
    { count: Number.NaN }, { published: null }, [], null, "texto"]) assert.throws(() => assertStoreReceipt(bad), /STORE_RECEIPT_NOT_ALLOWED/, JSON.stringify(bad));
  assert.deepEqual(STORE_OPERATION_KINDS, ["CATALOG_DELETE", "STORE_CREATE", "STORE_PUBLICATION", "STORE_FEATURED", "STORE_CATEGORIES", "STORE_BRAND", "BUSINESS_PROFILE", "BUSINESS_LOGO"]);
});

test("«Mi negocio»: the receipt keeps the version; repeating answers the same and writes nothing", async () => {
  const f = fake(), profiles = makeBusinessProfileRepository(f.database);
  const input = { operationId: operation("a"), requestId: operation("b"), expectedVersion: 0, businessName: `${MARK}-nombre`, country: "CO", ...ficha, whatsappPhone: "+573001112233" } as unknown as SaveBusinessProfile;
  const first = await profiles.save(owner, input);
  assert.equal(first.idempotent, false); assert.equal(first.result.name, `${MARK}-nombre`);
  const again = await profiles.save(owner, { ...input, requestId: operation("c") });
  assert.deepEqual(again, { ...first, idempotent: true });
  assert.equal(f.receipts.length, 1);
  assert.deepEqual(f.receipts[0]!.result, { version: 1 });
  const logo = await profiles.setLogo(owner, { operationId: operation("d"), expectedVersion: 1 }, null, null);
  assert.deepEqual(await profiles.setLogo(owner, { operationId: operation("d"), expectedVersion: 1 }, null, null), { ...logo, idempotent: true });
  await assert.rejects(profiles.save(owner, { ...input, businessName: "Otro" } as SaveBusinessProfile), /IDEMPOTENCY_CONFLICT/);
  withoutPersonalData(f.receipts, ["+573001112233", "3001112233"]);
});

test("the store: create, publish, highlight and order the categories keep ids, states and counts; repeating answers the same", async () => {
  const f = fake(), store = makeOwnerStoreRepository(f.database, () => "2026-12-09");
  const create = { operationId: operation("1"), link: "mi-tienda-ficha", template: "GRID", name: `${MARK}-tienda`, whatsappPhone: "+573004445566" } as const;
  const created = await store.create(owner, create as never);
  assert.equal(created.result.store.name, `${MARK}-tienda`, "the answer reads the ficha again");
  assert.deepEqual(await store.create(owner, create as never), { ...created, idempotent: true });

  const publication = { operationId: operation("2"), published: true };
  const published = await store.publish(owner, publication);
  assert.equal(published.result.store.published, true);
  assert.deepEqual(await store.publish(owner, publication), { ...published, idempotent: true });

  const highlight = { operationId: operation("3"), productId, featured: true };
  const featured = await store.setFeatured(owner, highlight);
  assert.deepEqual(await store.setFeatured(owner, highlight), { ...featured, idempotent: true });

  const order = { operationId: operation("4"), categories: [{ id: categoryIds[1]!, hidden: true }, { id: categoryIds[0]!, hidden: false }] };
  const ordered = await store.setCategories(owner, order);
  assert.deepEqual(ordered.result.categories.map(category => [category.id, category.hidden]), [[categoryIds[1], true], [categoryIds[0], false]]);
  assert.deepEqual(await store.setCategories(owner, order), { ...ordered, idempotent: true }, "the list is read again, the same as the first answer");

  assert.deepEqual(f.receipts.map(row => [row.kind, row.result]), [
    ["STORE_CREATE", { storeId }], ["STORE_PUBLICATION", { published: true }], ["STORE_FEATURED", { productId, featured: true, count: 1 }], ["STORE_CATEGORIES", { count: 2 }],
  ]);
  withoutPersonalData(f.receipts, ["mi-tienda-ficha", "+573004445566", "3004445566"]);
});
