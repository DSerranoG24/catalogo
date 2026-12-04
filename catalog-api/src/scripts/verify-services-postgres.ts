import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { PrismaClient } from "@prisma/client";
import { moveInventory } from "../repositories/inventory.repository";
import { makeInventoryV2Repository } from "../repositories/inventory-v2.repository";
import { makeSaleService } from "../services/sale.service";
import { saleLineInputSchema } from "../schemas/sales.schema";

// Rehearsal of Inventario v2 I-7 (migration 20261205100000_service_lines, docs/inventory-v2-contract.md 1.1, 1.2 #3 and #4, 3.5 and 9.8)
// on a local throwaway PostgreSQL: every earlier migration, data of the published API with SQL (two owners, and 10,000 items with
// 100,000 movements of a third one), the runbook's preflight before and after, the migration timed; then a service sold without stock
// nor movements, its edited price saved next to its list price, a price out of range and an edited product price refused, a service
// cancelled and returned without stock, never low nor out of stock, the database rules, the published API's INSERT and the isolation
// between accounts. Never production.
// Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-services-postgres.js
const moduleRequire = createRequire(__filename);
const runId = randomUUID().replaceAll("-", "");
const schema = `services_${runId}`;
const MIGRATION = "20261205100000_service_lines";
const results: string[] = [];
const observations: Record<string, unknown> = {};
let stage = "INPUT_VALIDATION";
let database: PrismaClient | undefined;
let schemaCreated = false;
let folder: string | undefined;
const loopback = (host: string) => host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
const passed = (check: string) => { results.push(check); console.error(`PASS ${stage}`); };
const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);
const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
const json = <T>(value: unknown) => JSON.parse(JSON.stringify(value, (_k, v) => typeof v === "bigint" ? v.toString() : v)) as T;
async function rejects(work: () => Promise<unknown>, pattern: RegExp, label: string) {
  try { await work(); } catch (error) { assert.match(message(error), pattern, `${label}: ${message(error).split("\n").pop()?.slice(0, 200)}`); return; }
  assert.fail(`${label}: expected ${pattern}`);
}

async function main() {
  let input = "";
  for await (const chunk of process.stdin) { input += String(chunk); assert.ok(input.length <= 8192); }
  const target = new URL(input.trim()); input = "";
  const host = target.hostname.replace(/^\[|\]$/g, "");
  assert.ok(["postgres:", "postgresql:"].includes(target.protocol));
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(host));
  assert.equal(target.pathname, "/catalogo_test");
  assert.ok([...target.searchParams.keys()].every(key => key === "schema"));
  assert.ok((await lookup(host, { all: true })).every(address => loopback(address.address)));
  target.search = ""; target.searchParams.set("schema", schema); target.searchParams.set("connection_limit", "5");
  process.env.DATABASE_URL = target.toString(); process.env.NODE_ENV = "test";
  database = new PrismaClient({ datasources: { db: { url: target.toString() } }, log: [] });
  const db = database;
  const [identity] = await db.$queryRaw<{ db: string; address: string }[]>`SELECT current_database() AS db, host(inet_server_addr()) AS address`;
  assert.ok(identity && identity.db === "catalogo_test" && loopback(identity.address));
  await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`); schemaCreated = true;

  stage = "EARLIER_MIGRATIONS";
  folder = await mkdtemp(path.join(tmpdir(), "services-"));
  await writeFile(path.join(folder, "schema.prisma"), await readFile("prisma/schema.prisma"));
  const root = path.resolve("prisma/migrations");
  const names = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const index = names.indexOf(MIGRATION);
  assert.ok(index > 0, "I-7 migration present");
  const later = names.slice(index + 1);
  await cp(path.join(root, "migration_lock.toml"), path.join(folder, "migrations", "migration_lock.toml"));
  for (const name of names.slice(0, index)) await cp(path.join(root, name), path.join(folder, "migrations", name), { recursive: true });
  const cli = (...args: string[]) => spawnSync(process.execPath, [moduleRequire.resolve("prisma/build/index.js"), ...args, ...(args[1] === "diff" ? [] : ["--schema", path.join(folder!, "schema.prisma")])],
    { cwd: folder, env: { ...process.env, DATABASE_URL: target.toString() }, encoding: "utf8", timeout: 300000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
  const deploy = () => { const result = cli("migrate", "deploy"); assert.equal(result.status, 0, `MIGRATION_DEPLOY_FAILED ${`${result.stdout}${result.stderr}`.match(/\bP\d{4}\b/)?.[0] ?? ""}`); };
  deploy();
  passed(`${index} earlier migrations applied (I-6 included)`);

  stage = "OLD_SCHEMA_DATA";
  const ownerA = randomUUID(), ownerB = randomUUID(), ownerC = randomUUID();
  for (const id of [ownerA, ownerB, ownerC]) await db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${id}, ${`${id}@example.invalid`}, now())`;
  await db.$executeRawUnsafe(`INSERT INTO inventory_items (id, "userId", name, sku, stock, "minimumStock", "updatedAt")
    SELECT 'c-' || g, '${ownerC}', 'Artículo ' || g, 'C-' || g, 10, 0, now() FROM generate_series(1, 10000) g`);
  await db.$executeRawUnsafe(`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", reason, "actorUserId", origin, "createdAt")
    SELECT 'm-' || g || '-' || k, 'c-' || g, 'k-' || g || '-' || k, 'IN', 1, k, k + 1, 'Carga', '${ownerC}', 'MANUAL', now() + k * interval '1 millisecond'
      FROM generate_series(1, 10000) g, generate_series(0, 9) k`);
  const [loaded] = await db.$queryRaw<{ items: bigint; movements: bigint }[]>`SELECT (SELECT count(*) FROM inventory_items) AS items, (SELECT count(*) FROM inventory_movements) AS movements`;
  passed(`Old-schema data: ${loaded!.items} items and ${loaded!.movements} movements of a third owner`);

  const preflightText = await readFile(path.resolve("../docs/sql/verify-service-lines-preflight.sql"), "utf8");
  const preflight = async (after: boolean) => {
    let inBlock = false;
    const source = preflightText.split(/\r?\n/).map(line => {
      if (line.startsWith("-- 6b.")) { inBlock = true; return line; }
      if (line.startsWith("-- 7.")) inBlock = false;
      return after && inBlock && line.startsWith("-- ") && !line.startsWith("-- (") ? line.slice(3) : line;
    }).join("\n");
    const statements = source.split("\n").filter(line => !line.trim().startsWith("--")).join("\n").split(";").map(text => text.trim()).filter(text => /^SELECT/i.test(text));
    const out: Record<string, unknown>[][] = [];
    for (const statement of statements) out.push(await db.$queryRawUnsafe<Record<string, unknown>[]>(statement));
    return out;
  };
  stage = "PREFLIGHT_BEFORE";
  const pre = await preflight(false);
  assert.equal(pre.length, 8, "eight queries before");
  assert.deepEqual([pre[0]!.length, pre[1]!.length, Number(pre[2]![0]!.con_regla_de_servicios), Number(pre[2]![0]!.funciones)], [0, 0, 0, 2]);
  assert.deepEqual(pre[3]!.map(row => row.migracion), ["20261203100000_inventory_units", "20261204100000_warranties"]);
  assert.deepEqual([Number(pre[4]![0]!.servicios), pre[5]!.length], [0, 0]);
  observations.preflightBefore = json(pre[6]![0]);
  passed("Preflight SQL before: no CHECK nor column, the two I-5a functions without the service rule, I-5a and I-6 applied without I-7, 0 services, buckets = ledger");

  stage = "MIGRATION";
  await cp(path.join(root, MIGRATION), path.join(folder, "migrations", MIGRATION), { recursive: true });
  const started = process.hrtime.bigint();
  deploy();
  observations.migrationMs = Number((process.hrtime.bigint() - started) / 1_000_000n);
  for (const name of later) await cp(path.join(root, name), path.join(folder, "migrations", name), { recursive: true });
  if (later.length) deploy();
  const drift = cli("migrate", "diff", "--from-url", target.toString(), "--to-schema-datamodel", path.join(folder, "schema.prisma"), "--script", "--exit-code");
  assert.equal(drift.status, 0, `schema.prisma and the migrated database differ:\n${drift.stdout}${drift.stderr}`.slice(0, 4000));
  passed(`Migration over ${loaded!.items} items and ${loaded!.movements} movements in ${observations.migrationMs} ms (prisma migrate deploy, process included); no drift`);

  stage = "PREFLIGHT_AFTER";
  const post = await preflight(true);
  assert.equal(post.length, 9, "eight queries plus 6b");
  assert.deepEqual([post[0]!.length, post[1]!.length, Number(post[2]![0]!.con_regla_de_servicios)], [1, 1, 2]);
  assert.equal(post[3]!.length, 3); assert.ok(post[3]!.every(row => row.aplicada === true && row.revertida === false));
  assert.deepEqual([Number(post[4]![0]!.servicios), post[5]!.length, Number(post[6]![0]!.lineas_con_precio_de_lista), Number(post[6]![0]!.servicios_con_existencias)], [0, 0, 0, 0]);
  assert.deepEqual(json(post[7]![0]), observations.preflightBefore, "same volume");
  passed("Preflight SQL after: the CHECK and the column, both functions with the service rule, I-5a to I-7 applied, 0 services, buckets = ledger, 0 lines with a list price, same volume");

  // ---- Services ----
  const v2 = makeInventoryV2Repository(db), sales = makeSaleService(db);
  const newProduct = async (owner: string, name: string, sku: string, kind: "SERVICE" | "QUANTITY", price: string) =>
    (await v2.createProduct(owner, { ...op(), name, kind, variant: { sku, attributes: [], condition: "NEW", minimumStock: 0, price } })).result;
  stage = "PUBLISHED_API";
  const cable = (await newProduct(ownerA, "Cable USB-C", "CABLE", "QUANTITY", "18000")).variantId;
  await moveInventory(ownerA, cable, { key: randomUUID(), type: "IN", quantity: 5, reason: "Compra" }, db);
  // A draft line of the published API (no listPrice) and its sale confirmation movement, written as it sends them.
  const oldSale = randomUUID();
  await db.$executeRaw`INSERT INTO "Sale" (id, "userId", status, version, subtotal, "discountTotal", total, "updatedAt") VALUES (${oldSale}, ${ownerA}, 'DRAFT', 1, 18000, 0, 18000, now())`;
  await db.$executeRaw`INSERT INTO "SaleLine" (id, "saleId", "inventoryItemId", quantity, "itemName", sku, "unitPrice", "unitDiscount", "lineTotal", "commercialTermsVersion") VALUES (${randomUUID()}, ${oldSale}, ${cable}, 1, 'Cable USB-C', 'CABLE', 18000, 0, 18000, 1)`;
  assert.equal((await db.saleLine.findFirstOrThrow({ where: { saleId: oldSale } })).listPrice, null);
  passed("Published API: its raw INSERT of a draft line (without listPrice) and its manual movements still pass");

  stage = "SELL_SERVICE";
  const screen = await newProduct(ownerA, "Cambio de pantalla", "SRV-PANTALLA", "SERVICE", "120000");
  const service = screen.variantId;
  assert.deepEqual([screen.product.kind, screen.product.variants[0]!.stock, screen.product.variants[0]!.warrantyDays], ["SERVICE", 0, 0]);
  const draft = async (owner: string, lines: Record<string, unknown>[]) => {
    const created = json<{ id: string; version: number }>(await sales.create(owner, op()));
    return json<{ id: string; version: number; total: string; lines: { inventoryItemId: string; unitPrice: string; listPrice: string | null; lineTotal: string }[] }>(
      await sales.updateDraft(owner, created.id, { operationId: randomUUID(), expectedVersion: created.version, lines: lines as never }));
  };
  const priced = await draft(ownerA, [{ inventoryItemId: service, quantity: 3, unitDiscount: "0", unitPrice: "150000" }, { inventoryItemId: cable, quantity: 1, unitDiscount: "2000", discountReason: "Cliente frecuente" }]); // V-1: a cut carries its reason
  const serviceLine = priced.lines.find(line => line.inventoryItemId === service)!, cableLine = priced.lines.find(line => line.inventoryItemId === cable)!;
  assert.deepEqual([serviceLine.listPrice, serviceLine.unitPrice, serviceLine.lineTotal], ["120000", "150000", "450000"], "edited price next to the list price");
  assert.deepEqual([cableLine.listPrice, cableLine.unitPrice, cableLine.lineTotal], [null, "18000", "16000"], "a product keeps its price and discount");
  assert.equal(priced.total, "466000", "the server's total");
  const listed = await draft(ownerA, [{ inventoryItemId: service, quantity: 1, unitDiscount: "0" }]);
  assert.deepEqual([listed.lines[0]!.listPrice, listed.lines[0]!.unitPrice], ["120000", "120000"], "without an edited price, the list price");
  const movesBefore = await db.inventoryMovement.count();
  const sold = json<{ status: string; lines: { inventoryItemId: string; warranties: unknown[] }[] }>(await sales.confirm(ownerA, priced.id, { ...op(), expectedVersion: priced.version, deliverImmediately: true, payments: [{ method: "CASH", amount: "466000" }] }));
  assert.equal(sold.status, "DELIVERED");
  assert.deepEqual([await db.inventoryMovement.count({ where: { itemId: service } }), await db.inventoryMovement.count() - movesBefore], [0, 1], "no movement for the service; one for the cable");
  assert.deepEqual([(await db.inventoryItem.findUniqueOrThrow({ where: { id: service } })).stock, sold.lines.find(line => line.inventoryItemId === service)!.warranties.length], [0, 0]);
  passed("Selling a service: no stock needed (3 sold with stock 0), no movement and no warranty; its edited price (150.000) saved next to its list price (120.000); without an edited price, the list price; the product keeps its price and discount; the total is the server's");

  stage = "PRICE_RULES";
  await rejects(() => draft(ownerA, [{ inventoryItemId: service, quantity: 1, unitDiscount: "0", unitPrice: "1000000000001" }]), /SERVICE_PRICE_OUT_OF_RANGE/, "above 1e12");
  await rejects(() => draft(ownerA, [{ inventoryItemId: cable, quantity: 1, unitDiscount: "0", unitPrice: "1" }]), /PRICE_NOT_EDITABLE/, "a product's price is fixed");
  const free = await draft(ownerA, [{ inventoryItemId: service, quantity: 1, unitDiscount: "0", unitPrice: "0" }]);
  assert.equal(free.total, "0", "a service may be free (0)");
  await rejects(() => draft(ownerA, [{ inventoryItemId: service, quantity: 1, unitDiscount: "5", unitPrice: "0" }]), /INVALID_DISCOUNT/, "the discount never exceeds the price");
  assert.deepEqual(["12.5", "-1", "abc"].map(unitPrice => saleLineInputSchema.safeParse({ inventoryItemId: randomUUID(), quantity: 1, unitDiscount: "0", unitPrice }).success), [false, false, false], "a whole number of pesos");
  passed("Prices: above 1.000.000.000.000 SERVICE_PRICE_OUT_OF_RANGE, an edited product price PRICE_NOT_EDITABLE, a free service accepted, the discount never above the price, only whole pesos");

  stage = "CANCEL_AND_RETURN";
  const toCancel = await draft(ownerA, [{ inventoryItemId: service, quantity: 2, unitDiscount: "0" }]);
  const confirmed = json<{ version: number }>(await sales.confirm(ownerA, toCancel.id, { ...op(), expectedVersion: toCancel.version, payments: [] }));
  await sales.cancel(ownerA, toCancel.id, { ...op(), expectedVersion: confirmed.version, reason: "El cliente desistió" });
  const delivered = json<{ version: number; lines: { id: string; inventoryItemId: string }[] }>(await sales.get(ownerA, priced.id));
  await sales.returnSale(ownerA, priced.id, { ...op(), expectedVersion: delivered.version, reason: "No se hizo el trabajo", lines: [{ saleLineId: delivered.lines.find(line => line.inventoryItemId === service)!.id, receivedQuantity: 1, resellableQuantity: 1, damagedQuantity: 0 }] });
  assert.equal(await db.inventoryMovement.count({ where: { itemId: service } }), 0, "cancelling and returning a service moves no stock");
  passed("A confirmed service cancelled and a delivered one returned: no stock moves, the money is settled as for any sale");

  stage = "NEVER_OUT_OF_STOCK";
  const out = (await v2.listProducts(ownerA, { q: "", status: "active", page: 1, outOfStock: true } as never)).products.map(row => row.name);
  assert.ok(!out.includes("Cambio de pantalla"), "a service is never «Agotado»");
  const services = (await v2.listProducts(ownerA, { q: "", status: "active", page: 1, kind: "SERVICE" } as never)).products.map(row => row.name);
  assert.deepEqual(services, ["Cambio de pantalla"], "the «Servicios» chip");
  assert.equal((await v2.summary(ownerA)).outOfStock, 0, "the summary counts no service as out of stock");
  const found = await v2.search(ownerA, "pantalla", 10);
  assert.equal((found.products[0] as { kind?: string }).kind, "SERVICE", "the search says the kind");
  await rejects(() => moveInventory(ownerA, service, { key: randomUUID(), type: "IN", quantity: 1, reason: "Entrada" }, db), /SERVICE_NO_STOCK/, "no manual movement");
  await rejects(() => db.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", reason, delta, "actorUserId", origin) VALUES (${randomUUID()}, ${service}, ${randomUUID()}, 'IN', 1, 0, 1, 'Directo', 1, ${ownerA}, 'MANUAL')`, /INVENTORY_SERVICE_NO_STOCK/, "the database refuses a service movement");
  await rejects(() => db.$executeRaw`UPDATE inventory_items SET stock = 4 WHERE id = ${service}`, /INVENTORY_SERVICE_NO_STOCK/, "a service never holds stock");
  await rejects(() => db.$executeRaw`UPDATE "SaleLine" SET "listPrice" = -1 WHERE "saleId" = ${oldSale}`, /SaleLine_list_price_check/, "list price 0 to 1e12");
  passed("Never out of stock: not in «Agotados» nor in the summary; the «Servicios» chip and the search know it; no movement (API and database) and never any stock; a list price from 0 to 1e12");

  stage = "ISOLATION";
  await rejects(() => draft(ownerB, [{ inventoryItemId: service, quantity: 1, unitDiscount: "0", unitPrice: "1000" }]), /ITEM_NOT_FOUND/, "B cannot sell A's service");
  assert.deepEqual((await v2.listProducts(ownerB, { q: "", status: "active", page: 1, kind: "SERVICE" } as never)).products, []);
  assert.deepEqual((await v2.search(ownerB, "pantalla", 10)).products, []);
  passed("Isolation: B cannot sell nor see A's service");
}

main().then(() => { console.log(JSON.stringify({ success: true, checks: results, observations, productionAccess: false }, null, 2)); })
  .catch(error => { process.exitCode = 1; console.log(JSON.stringify({ success: false, stage, error: error instanceof Error ? error.message.slice(0, 1500) : "UNKNOWN", checks: results }, null, 2)); })
  .finally(async () => {
    try { if (database && schemaCreated) await database.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`); } catch { /* reported by the run */ }
    await database?.$disconnect();
    if (folder) await rm(folder, { recursive: true, force: true });
  });
