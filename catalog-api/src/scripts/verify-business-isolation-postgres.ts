import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import { Prisma } from "@prisma/client";
import { createMigratedSchema } from "./local-migrated-schema";
import { storageDouble } from "./local-storage-double";
import { json, markedValues, op, privacyServices, seedPrivacyAccount } from "./privacy-fixture";

/**
 * A-1a (docs/business-contract.md, 16): no data of a business reaches another one, in EVERY endpoint of the real application.
 * Two businesses full of data (privacy-fixture, plus store, orders, photos and an open batch). The routes come from the application, not
 * from a list: a new route with a parameter, or a new read, fails here until it is covered. For each one:
 *   - B asks with the ids of A and a valid body: 404, never 400 (a body refused before looking at the owner would prove nothing);
 *   - no answer to B carries an id nor a text of A;
 *   - afterwards not one row of A changed, and no row of B points at A;
 *   - then A asks the same: it does not get a 404, so the ids and the body were good.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-business-isolation-postgres.js. Never production.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers and the router of Express, which has no public types.
type Any = any;

/** Not of a business: public, or of the person. Each one with its own suites. */
const NOT_OF_A_BUSINESS = [/^GET $/, / \/health$/, / \/auth\//, / \/me$/, / \/public\//, / \/admin\//];

async function routesOf() {
  // Express 5 does not tell where a router was mounted: it is written down while the application mounts them.
  const Router = createRequire(createRequire(__filename).resolve("express"))("router") as Any, mounts = new WeakMap<object, [string, Any][]>(), use = Router.prototype.use;
  Router.prototype.use = function (this: Any, first: Any, ...rest: Any[]) {
    const at = typeof first === "string" ? first : "";
    for (const handler of [first, ...rest].flat()) if (typeof handler === "function" && handler.stack) mounts.set(this, [...(mounts.get(this) ?? []), [at, handler]]);
    return use.call(this, first, ...rest);
  };
  const loaded = (await import("../app.js") as Any).default, app = loaded.default ?? loaded;
  Router.prototype.use = use;
  const out: string[] = [];
  const walk = (router: Any, base: string) => {
    for (const layer of router.stack) if (layer.route) for (const method of Object.keys(layer.route.methods)) out.push(`${method.toUpperCase()} ${base}${layer.route.path === "/" ? "" : layer.route.path}`.replace(" /api", " "));
    for (const [at, child] of mounts.get(router) ?? []) walk(child, base + (at === "/" ? "" : at));
  };
  walk(app.router, "");
  return { app, routes: [...new Set(out)] };
}

async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("business_isolation").catch(error => { storage.server.close(); throw error; });
  process.env.SUPABASE_URL = storage.url; process.env.SUPABASE_SECRET_KEY ||= "integration-test-key"; process.env.JWT_SECRET = "test-only-integration-secret-with-32-bytes-minimum";
  process.env.SERVICE_SECRET_KEYS = `k1:${Buffer.alloc(32, 7).toString("base64")}`;
  let api: Server | undefined, disconnect = async () => {};
  let failed = 0;
  const passed: string[] = [], observations: Record<string, unknown> = {};
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { failed += 1; console.error(`FAIL ${name}`, error); } };
  try {
    const { app, routes } = await routesOf();
    const { prisma } = await import("../config/prisma.js"); disconnect = () => prisma.$disconnect();
    const { generateToken } = await import("../utils/jwt.js");
    api = app.listen(0, "127.0.0.1") as Server; await once(api, "listening");
    const address = api.address(); assert.ok(address && typeof address !== "string"); const base = `http://127.0.0.1:${address.port}/api`;
    const services = await privacyServices(db);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

    let calls = 0;
    const call = async (who: { token: string }, route: string, url: string, body?: object | FormData) => {
      calls += 1; const method = route.split(" ")[0]!, form = body instanceof FormData;
      const answer = await fetch(`${base}${url}`, { method, headers: { authorization: `Bearer ${who.token}`, "x-forwarded-for": `10.0.${calls >> 8}.${calls & 255}`, ...(body && !form ? { "content-type": "application/json" } : {}) }, ...(body ? { body: form ? body as FormData : JSON.stringify(body) } : {}) });
      return { status: answer.status, text: Buffer.from(await answer.arrayBuffer()).toString("utf8") };
    };
    /** One business with something of everything, and the ids that the routes take. */
    const business = async (label: string) => {
      const marked = markedValues(label, services.imeiCheckDigitValid), s = await seedPrivacyAccount(db, services, marked), owner = s.owner;
      const user = await db.user.update({ where: { id: owner }, data: { emailVerifiedAt: new Date(), name: `Dueña ${marked.sheet}` } });
      const store = await db.catalog.create({ data: { userId: owner, name: `Tienda ${marked.sheet}`, slug: `t-${owner}`, whatsappPhone: "+573001234567" } });
      const banner = await db.catalogBanner.create({ data: { catalogId: store.id, imagePath: `${store.id}/b.webp`, title: `Banner ${marked.sheet}`, linkType: "EXTERNAL", linkValue: "https://example.invalid" } });
      const order = (status: "PENDING" | "CONFIRMED") => db.order.create({ data: { catalogId: store.id, customerName: marked.name, customerPhone: marked.phone, total: 45000, status, items: { create: { inventoryItemId: s.charger, productName: "Cargador", quantity: 1, unitPrice: 45000, subtotal: 45000 } as Any } } });
      const [pending, confirmed] = [await order("PENDING"), await order("CONFIRMED")];
      const product = (await db.inventoryItem.findUniqueOrThrow({ where: { id: s.charger } })).productId!, phoneProduct = (await db.inventoryItem.findUniqueOrThrow({ where: { id: s.phone } })).productId!;
      const category = await db.inventoryCategory.create({ data: { ownerId: owner, name: `Categoría ${marked.sheet}` } });
      await db.inventoryProduct.update({ where: { id: product }, data: { categoryId: category.id } });
      const image = await db.inventoryProductImage.create({ data: { ownerId: owner, productId: product, storagePath: `${owner}/inventory/${product}/${randomUUID()}.png`, isPrimary: true } });
      const photos: string[] = [];
      for (let n = 0; n < 4; n++) photos.push((await db.inventoryItemImage.create({ data: { inventoryItemId: s.charger, storagePath: `${owner}/inventory/${s.charger}/${randomUUID()}.png`, isPrimary: n === 0, position: n } })).id);
      await db.businessProfile.create({ data: { ownerId: owner, businessName: `Negocio ${marked.sheet}`, whatsappPhone: marked.phone } });
      // The plan of the imported sheet of the fixture is not one the list can read.
      await db.inventoryBatch.updateMany({ where: { userId: owner }, data: { plan: Prisma.DbNull, planHash: null } });
      const batch = await db.inventoryBatch.create({ data: { id: randomUUID(), userId: owner, source: "CSV", totalRows: 1, reason: marked.sheet, rows: { create: { rowId: randomUUID(), rowNumber: 2, values: { name: marked.sheet } } } } });
      const token = generateToken({ userId: owner, email: user.email, sessionVersion: user.sessionVersion } as never), importId = randomUUID();
      const imported = await call({ token }, "POST /inventory/imports/preview", "/inventory/imports/preview", { importId, rows: [{ row: 2, values: { product: `Importado ${marked.sheet}`, variant: "Única", sku: `IMP-${owner.slice(0, 6)}`, price: "1000" } }] });
      assert.equal(imported.status, 200, imported.text);
      // An open order, with a password saved with the key of this process.
      const received = await call({ token }, "POST /service-orders", "/service-orders", { ...op(), type: "REPAIR", customerId: s.customer, device: { modelId: s.model }, reportedFault: marked.fault, unlock: { kind: "PIN", value: "4321" }, advance: { method: "CASH", amount: "5000" } });
      assert.equal(received.status, 200, received.text); const open = await db.serviceOrder.findFirstOrThrow({ where: { ownerId: owner, status: "RECEIVED" } });
      const one = async (sql: string) => { const [row] = await db.$queryRawUnsafe<{ id: string }[]>(sql, owner); assert.ok(row, sql); return row.id; };
      const ids: Record<string, string> = {
        brand: s.brand, model: s.model, item: s.charger, phone: s.phone, product, phoneProduct, unit: s.unit, category: category.id, image: image.id, variantImage: photos[0]!, variantImage2: photos[1]!, variantImage3: photos[2]!, variantImage4: photos[3]!, batch: batch.id,
        import: importId, openOrder: open.id, openVersion: String(open.version), imei: marked.imei, tag: marked.sheet.split(" ")[1]!, today: services.today, from: services.addDays(services.today, -60), month: services.today.slice(0, 7), store: store.id, banner: banner.id, order: pending.id, confirmedOrder: confirmed.id, customer: s.customer, sale: s.sale1, claim: s.claimId, serviceOrder: s.service.repair, quickOrder: s.service.quick,
        supplier: s.purchases.supplierId, purchase: s.purchases.purchaseId, expenseCategory: s.categoryId,
        draft: json(await services.sales.create(owner, op() as never)).id,
        compatibility: await one(`SELECT id FROM item_compatibilities WHERE "ownerId" = $1 LIMIT 1`),
        expense: await one(`SELECT id FROM expenses WHERE "ownerId" = $1 AND status = 'CONFIRMED' LIMIT 1`),
        scheduled: await one(`SELECT id FROM scheduled_expense_payments WHERE "ownerId" = $1 LIMIT 1`),
        recurring: await one(`SELECT id FROM recurring_expense_templates WHERE "ownerId" = $1 LIMIT 1`),
        supplierPayment: await one(`SELECT id FROM supplier_payments WHERE "ownerId" = $1 LIMIT 1`),
        supplierDebt: await one(`SELECT id FROM supplier_opening_debts WHERE "ownerId" = $1 LIMIT 1`),
        supplierReturn: await one(`SELECT id FROM supplier_returns WHERE "ownerId" = $1 AND status = 'REGISTERED' LIMIT 1`),
        purchaseLine: await one(`SELECT l.id FROM purchase_lines l JOIN purchases p ON p.id = l."purchaseId" WHERE p."ownerId" = $1 LIMIT 1`),
        saleLine: await one(`SELECT l.id FROM "SaleLine" l JOIN "Sale" s ON s.id = l."saleId" WHERE s."userId" = $1 AND s.status = 'DELIVERED' LIMIT 1`),
        salePayment: await one(`SELECT id FROM sale_payment_entries WHERE "ownerId" = $1 LIMIT 1`),
        credit: await one(`SELECT id FROM customer_credit_entries WHERE "ownerId" = $1 AND kind = 'REFUND' LIMIT 1`),
        receipt: await one(`SELECT id FROM customer_receipts WHERE "ownerId" = $1 LIMIT 1`),
        debt: await one(`SELECT id FROM customer_opening_debts WHERE "ownerId" = $1 LIMIT 1`),
        serviceCost: await one(`SELECT id FROM service_order_costs WHERE "ownerId" = $1 LIMIT 1`),
        photoOrder: await one(`SELECT "orderId" AS id FROM service_order_photos WHERE "ownerId" = $1 LIMIT 1`),
        servicePhoto: await one(`SELECT id FROM service_order_photos WHERE "ownerId" = $1 LIMIT 1`),
      };
      return { owner, marked, ids, token };
    };
    const A = await business("NEGA"), B = await business("NEGB");
    const { CASES, OWN_ONLY, READS, REFERENCES } = await import("./business-isolation-cases.js");
    const withIds = (path: string, ids: Record<string, string>) => path.replace(/\{(\w+)\}/g, (_m, name) => { assert.ok(ids[name], name); return encodeURIComponent(ids[name]!); });
    const input = (ids: Record<string, string>) => ({ ids, own: B.ids, ...op(), today: services.today, addDays: services.addDays });
    const photo = (fields: Record<string, string>) => { const form = new FormData(); for (const [k, value] of Object.entries(fields)) form.set(k, value); form.set("image", new Blob([png], { type: "image/png" }), "a.png"); return form; };
    const ask = (who: { token: string }, route: string) => { const spec = CASES[route]!; return call(who, route, withIds(spec.url ?? route.split(" ")[1]!, A.ids), spec.photo ? photo(spec.photo === "keys" ? op() : spec.photo) : spec.body?.(input(A.ids))); };

    const mine = routes.filter(route => !NOT_OF_A_BUSINESS.some(rule => rule.test(route))), withId = mine.filter(route => route.includes(":")), reads = mine.filter(route => route.startsWith("GET ") && !route.includes(":"));
    // Everything that is of A: its ids, following them from table to table, and every row that mentions one of them.
    const tables = (await db.$queryRaw<{ name: string }[]>`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations'`).map(row => row.name);
    const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
    const rowsOf = async () => { const out: { table: string; text: string; id?: string }[] = []; for (const table of tables) for (const { row } of await db.$queryRawUnsafe<{ row: Any }[]>(`SELECT to_jsonb(t) AS row FROM "${table}" t`)) out.push({ table, text: JSON.stringify(row), id: row.id }); return out; };
    const idsOf = (rows: Awaited<ReturnType<typeof rowsOf>>, owner: string) => { const ids = new Set([owner]); for (let grew = true; grew;) { grew = false; for (const row of rows) if (row.id && !ids.has(row.id) && (row.text.match(UUID) ?? []).some(id => ids.has(id))) { ids.add(row.id); grew = true; } } return ids; };
    const touching = (rows: Awaited<ReturnType<typeof rowsOf>>, ids: Set<string>) => rows.filter(row => (row.text.match(UUID) ?? []).some(id => ids.has(id))).map(row => `${row.table} ${row.text}`).sort();
    const start = await rowsOf(), idsA = idsOf(start, A.owner), idsB = idsOf(start, B.owner), rowsA = touching(start, idsA);
    const secrets = [A.ids.tag!, A.marked.phone, A.marked.imei, A.marked.imei2, A.marked.serviceImei, A.marked.manualPhone, A.marked.purchasePhone].map(value => value.toLowerCase());
    const clean = (route: string, text: string, sent = "") => { assert.deepEqual((text.match(UUID) ?? []).filter(id => idsA.has(id) && !sent.includes(id)), [], `${route}: an id of the other business`); const low = text.toLowerCase(); assert.deepEqual(secrets.filter(value => low.includes(value)), [], `${route}: a text of the other business`); };
    observations.routes = routes.length; observations.ofABusiness = mine.length; observations.withId = withId.length; observations.reads = reads.length; observations.idsOfA = idsA.size; observations.rowsOfA = rowsA.length;

    await check("The routes are the ones of the application: every one with an id, every read and every write has its case here", async () => {
      assert.ok(routes.length > 280, String(routes.length)); assert.deepEqual([...idsA].filter(id => idsB.has(id)), [], "the two businesses share nothing"); assert.ok(idsA.size > 100);
      assert.deepEqual(withId.filter(route => !(route in CASES)), []); assert.deepEqual(Object.keys(CASES).filter(route => !withId.includes(route)), []);
      const referenced = new Set(REFERENCES.map(row => row.route)); assert.deepEqual([...referenced].filter(route => !mine.includes(route)), []);
      assert.deepEqual(mine.filter(route => !route.startsWith("GET ") && !route.includes(":") && !referenced.has(route) && !OWN_ONLY.includes(route)), []);
    });
    const failures = async (run: () => Promise<string[]>) => { const found = await run(); assert.deepEqual(found, []); };
    await check("With the ids of the other business and a valid body: 404 in every route, and nothing of it in the answer", () => failures(async () => {
      const wrong: string[] = [];
      for (const route of withId) { const answer = await ask(B, route); clean(route, answer.text); if (answer.status !== (CASES[route]!.other ?? 404)) wrong.push(`${route} ${answer.status} ${answer.text.slice(0, 160)}`); }
      return wrong;
    }));
    await check("Every list, summary, search and export shows only its own business", () => failures(async () => {
      const wrong: string[] = [];
      for (const route of reads) { const spec = READS[route], answer = await call(B, route, withIds(spec?.url ?? route.split(" ")[1]!, A.ids)); clean(route, answer.text); if (answer.status !== (spec?.status ?? 200)) wrong.push(`${route} ${answer.status} ${answer.text.slice(0, 160)}`); }
      return wrong;
    }));
    await check("A write in its own business that names something of the other one is refused", () => failures(async () => {
      const wrong: string[] = [];
      for (const { route, url, says, body } of REFERENCES) { const sent = body(input(A.ids)), answer = await call(B, route, withIds(url ?? route.split(" ")[1]!, B.ids), sent); clean(route, answer.text, JSON.stringify(sent)); if (says ? answer.status !== 400 || !answer.text.includes(says) : ![404, 409].includes(answer.status) || /VERSION/.test(answer.text)) wrong.push(`${route} ${answer.status} ${answer.text.slice(0, 200)}`); }
      return wrong;
    }));
    await check("After all of it, not one row of A changed and no row of B points at A", async () => { const now = touching(await rowsOf(), idsA); assert.deepEqual(now.filter(row => !rowsA.includes(row)).map(row => row.slice(0, 200)), []); assert.equal(now.length, rowsA.length); });
    await check("Control: the same requests, asked by A, find what they ask for", () => failures(async () => {
      const wrong: string[] = [];
      // What deletes or hides comes last, so the rest still finds it.
      const last = (route: string) => Number(/^DELETE|delete|archive|remove|anonymize|discard|cancel|convert/.test(route));
      for (const route of [...withId].sort((x, y) => last(x) - last(y))) { if (CASES[route]!.control === false) continue; const answer = await ask(A, route); if ([400, 401, 403, 404].includes(answer.status) || answer.status >= 500) wrong.push(`${route} ${answer.status} ${answer.text.slice(0, 160)}`); }
      return wrong;
    }));
    if (failed) process.exitCode = 1;
    console.log(JSON.stringify({ passed, failed, observations: { ...observations, requests: calls, controlsWithoutData: Object.values(CASES).filter(spec => spec.control === false).length } }, null, 2));
  } finally { api?.closeAllConnections(); api?.close(); storage.server.close(); await disconnect(); await close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
