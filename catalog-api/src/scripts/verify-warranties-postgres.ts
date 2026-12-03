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
import { makeInventoryV2Repository } from "../repositories/inventory-v2.repository";
import { makeSaleService } from "../services/sale.service";
import { makeWarrantyService } from "../services/warranty.service";
import { imeiCheckDigitValid } from "../services/inventory-units";
import { addDays, bogotaToday } from "../services/receivables";
import { rejectClaimSchema } from "../schemas/sales.schema";

// Rehearsal of Inventario v2 I-6 (migration 20261204100000_warranties, docs/inventory-v2-contract.md 5.2 and 9.7) on a local throwaway
// PostgreSQL: every earlier migration, data of the published API with SQL (two owners, and 10,000 items with 100,000 movements of a third
// one), the runbook's preflight before and after, the migration timed; then the warranty written at delivery (by quantity and by IMEI)
// and none with 0 days, a claim in and out of warranty, the exchange by IMEI (the returned phone DAMAGED, the new one inherits the end)
// and by quantity (buckets), the exchange without stock, the refusal and closing, the idempotent retry, that no sale nor payment is
// created, the IMEI lookup with its warranty, «Con reclamo abierto», the published API's INSERT, the database rules and the isolation
// between accounts. Never production.
// Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-warranties-postgres.js
const moduleRequire = createRequire(__filename);
const runId = randomUUID().replaceAll("-", "");
const schema = `warranties_${runId}`;
const MIGRATION = "20261204100000_warranties";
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
const codeOf = (error: unknown) => { const code = (error as { code?: unknown })?.code; return typeof code === "string" && !(error as { clientVersion?: string }).clientVersion ? code : message(error); };
async function expectCode(work: Promise<unknown>, code: string, details?: Record<string, unknown>) {
  try { await work; } catch (error) {
    assert.equal(codeOf(error), code, `${code}: got ${message(error).slice(0, 300)}`);
    if (details) for (const [key, value] of Object.entries(details)) assert.deepEqual((error as { details: Record<string, unknown> }).details?.[key], value, `${code}.${key}`);
    return;
  }
  assert.fail(`expected ${code}`);
}
async function rejects(work: () => Promise<unknown>, pattern: RegExp, label: string) {
  try { await work(); } catch (error) { assert.match(message(error), pattern, `${label}: ${message(error).split("\n").pop()?.slice(0, 200)}`); return; }
  assert.fail(`${label}: expected ${pattern}`);
}
let imeiCounter = 0;
function imei() { const body = `35${String(++imeiCounter).padStart(12, "0")}`; return `${body}${[...Array(10).keys()].find(d => imeiCheckDigitValid(`${body}${d}`))}`; }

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
  folder = await mkdtemp(path.join(tmpdir(), "warranties-"));
  await writeFile(path.join(folder, "schema.prisma"), await readFile("prisma/schema.prisma"));
  const root = path.resolve("prisma/migrations");
  const names = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const index = names.indexOf(MIGRATION);
  assert.ok(index > 0, "I-6 migration present");
  const later = names.slice(index + 1);
  await cp(path.join(root, "migration_lock.toml"), path.join(folder, "migrations", "migration_lock.toml"));
  for (const name of names.slice(0, index)) await cp(path.join(root, name), path.join(folder, "migrations", name), { recursive: true });
  const cli = (...args: string[]) => spawnSync(process.execPath, [moduleRequire.resolve("prisma/build/index.js"), ...args, ...(args[1] === "diff" ? [] : ["--schema", path.join(folder!, "schema.prisma")])],
    { cwd: folder, env: { ...process.env, DATABASE_URL: target.toString() }, encoding: "utf8", timeout: 300000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
  const deploy = () => { const result = cli("migrate", "deploy"); assert.equal(result.status, 0, `MIGRATION_DEPLOY_FAILED ${`${result.stdout}${result.stderr}`.match(/\bP\d{4}\b/)?.[0] ?? ""}`); };
  deploy();
  passed(`${index} earlier migrations applied (I-5a included)`);

  // ---- Data of the published API, with SQL in the old schema (the current client names the new columns) ----
  stage = "OLD_SCHEMA_DATA";
  const ownerA = randomUUID(), ownerB = randomUUID(), ownerC = randomUUID();
  for (const id of [ownerA, ownerB, ownerC]) await db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${id}, ${`${id}@example.invalid`}, now())`;
  const oldItem = randomUUID();
  await db.$executeRaw`INSERT INTO inventory_items (id, "userId", name, sku, stock, "minimumStock", "updatedAt") VALUES (${oldItem}, ${ownerA}, 'Vidrio antiguo', 'VID-OLD', 3, 0, now())`;
  await db.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", reason, "actorUserId", origin) VALUES (${randomUUID()}, ${oldItem}, ${randomUUID()}, 'IN', 3, 0, 3, 'Carga', ${ownerA}, 'MANUAL')`;
  await db.$executeRaw`INSERT INTO item_commercial_terms ("itemId", "userId", "unitSalePrice", "updatedAt") VALUES (${oldItem}, ${ownerA}, 15000, now())`;
  await db.$executeRawUnsafe(`INSERT INTO inventory_items (id, "userId", name, sku, stock, "minimumStock", "updatedAt")
    SELECT 'c-' || g, '${ownerC}', 'Artículo ' || g, 'C-' || g, 10, 0, now() FROM generate_series(1, 10000) g`);
  await db.$executeRawUnsafe(`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", reason, "actorUserId", origin, "createdAt")
    SELECT 'm-' || g || '-' || k, 'c-' || g, 'k-' || g || '-' || k, 'IN', 1, k, k + 1, 'Carga', '${ownerC}', 'MANUAL', now() + k * interval '1 millisecond'
      FROM generate_series(1, 10000) g, generate_series(0, 9) k`);
  const [loaded] = await db.$queryRaw<{ items: bigint; movements: bigint }[]>`SELECT (SELECT count(*) FROM inventory_items) AS items, (SELECT count(*) FROM inventory_movements) AS movements`;
  passed(`Old-schema data: ${loaded!.items} items and ${loaded!.movements} movements (10,000 and 100,000 of a third owner)`);

  // ---- The read-only preflight of the runbook, exactly as the owner pastes it ----
  const preflightText = await readFile(path.resolve("../docs/sql/verify-warranties-preflight.sql"), "utf8");
  const preflight = async (after: boolean) => {
    let inBlock = false;
    const source = preflightText.split(/\r?\n/).map(line => {
      if (line.startsWith("-- 5c.")) { inBlock = true; return line; }
      if (line.startsWith("-- 6.")) inBlock = false;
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
  assert.deepEqual([pre[0]!.length, pre[1]!.length], [0, 0]);
  assert.deepEqual(pre[2]!.map(row => row.migracion), ["20261201100000_inventory_v2_base", "20261202100000_inventory_damaged_buckets", "20261203100000_inventory_units"]);
  assert.equal(Number(pre[3]![0]!.incompatibles), 0); assert.deepEqual([pre[4]!.length, pre[5]!.length], [0, 0]);
  observations.preflightBefore = json(pre[6]![0]);
  passed("Preflight SQL before: 0 objects, 0 columns, I-1, I-4 and I-5a applied without I-6, 0 incompatible rows, buckets = ledger and = units");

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
  assert.equal(post.length, 9, "eight queries plus 5c");
  const classes = post[0]!.reduce<Record<string, number>>((all, row) => ({ ...all, [String(row.clase)]: (all[String(row.clase)] ?? 0) + 1 }), {});
  assert.deepEqual(classes, { constraint: 5, function: 4, index: 4, table: 3, trigger: 6, type: 1 }, "1: 23 objects");
  assert.equal(post[1]!.length, 1);
  assert.equal(post[2]!.length, 4); assert.ok(post[2]!.every(row => row.aplicada === true && row.revertida === false));
  assert.equal(Number(post[3]![0]!.incompatibles), 0); assert.deepEqual([post[4]!.length, post[5]!.length], [0, 0]);
  assert.deepEqual([post[6]![0]!.garantias, post[6]![0]!.reclamos, post[6]![0]!.movimientos_de_garantia].map(Number), [0, 0, 0], "5c: no backfill");
  assert.deepEqual(json(post[7]![0]), observations.preflightBefore, "6: same volume");
  observations.preflightAfter = { objects: classes };
  passed("Preflight SQL after: 23 objects, warrantyClaimId, I-1 to I-6 applied, 0 incompatible rows, buckets = ledger and = units, 0 warranties, claims and warranty movements (no backfill), same volume");

  // ---- The published API with the new schema ----
  stage = "PUBLISHED_API";
  await db.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", reason, delta, "actorUserId", origin) VALUES (${randomUUID()}, ${oldItem}, ${randomUUID()}, 'OUT', 1, 3, 2, 'Venta de mostrador', -1, ${ownerA}, 'MANUAL')`;
  await db.$executeRaw`UPDATE inventory_items SET stock = 2 WHERE id = ${oldItem}`;
  // A delivery of the published API (no warranty written): a SALE movement as it sends it.
  const oldSale = randomUUID(), oldLine = randomUUID();
  await db.$executeRaw`INSERT INTO "Sale" (id, "userId", status, version, subtotal, "discountTotal", total, "updatedAt", "confirmedAt", "deliveredAt") VALUES (${oldSale}, ${ownerA}, 'DRAFT', 1, 15000, 0, 15000, now(), NULL, NULL)`;
  await db.$executeRaw`INSERT INTO "SaleLine" (id, "saleId", "inventoryItemId", quantity, "itemName", sku, "unitPrice", "unitDiscount", "lineTotal", "commercialTermsVersion") VALUES (${oldLine}, ${oldSale}, ${oldItem}, 1, 'Vidrio antiguo', 'VID-OLD', 15000, 0, 15000, 1)`;
  await db.$executeRaw`UPDATE "Sale" SET status = 'DELIVERED', "confirmedAt" = now(), "deliveredAt" = now(), version = 2 WHERE id = ${oldSale}`;
  await db.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", reason, delta, "actorUserId", origin, "saleId", "saleLineId", "saleMovementRole") VALUES (${randomUUID()}, ${oldItem}, ${randomUUID()}, 'OUT', 1, 2, 1, 'Confirmación de venta', -1, ${ownerA}, 'SALE', ${oldSale}, ${oldLine}, 'SALE_CONFIRMATION')`;
  await db.$executeRaw`UPDATE inventory_items SET stock = 1 WHERE id = ${oldItem}`;
  assert.equal(await db.saleLineWarranty.count(), 0, "the published API writes no warranty");
  passed("Published API: its raw INSERTs (a manual movement and a sale delivery with its SALE movement) pass the replaced CHECKs and write no warranty");

  // ---- Warranties written at delivery ----
  stage = "WARRANTY_AT_DELIVERY";
  const v2 = makeInventoryV2Repository(db), sales = makeSaleService(db), claims = makeWarrantyService(db);
  const today = bogotaToday(new Date());
  const newProduct = async (owner: string, name: string, sku: string, kind: "UNIT" | "QUANTITY", price: string, warrantyDays: number) =>
    (await v2.createProduct(owner, { ...op(), name, kind, variant: { sku, attributes: [], condition: "NEW", minimumStock: 0, price, cost: "1000", warrantyDays } })).result.variantId;
  const cargador = await newProduct(ownerA, "Cargador 20 W", "CRG-20W", "QUANTITY", "45000", 90);
  const forro = await newProduct(ownerA, "Forro", "FORRO", "QUANTITY", "20000", 0);
  const cable = await newProduct(ownerA, "Cable sin repuesto", "CABLE", "QUANTITY", "18000", 30);
  const iphone = await newProduct(ownerA, "iPhone 13", "IP13", "UNIT", "2500000", 180);
  const move = (item: string, quantity: number) => db.$transaction(async tx => { const row = await tx.inventoryItem.findUniqueOrThrow({ where: { id: item } });
    await tx.inventoryMovement.create({ data: { itemId: item, key: randomUUID(), type: "IN", quantity, previousStock: row.stock, resultingStock: row.stock + quantity, delta: quantity, reason: "Compra", actorUserId: ownerA, origin: "MANUAL" } });
    await tx.inventoryItem.update({ where: { id: item }, data: { stock: row.stock + quantity } }); });
  await move(cargador, 5); await move(forro, 3); await move(cable, 1);
  const phones = await v2.receiveUnits(ownerA, iphone, { ...op(), units: [{ imei1: imei() }, { imei1: imei() }, { imei1: imei() }] });
  const [P1, P2, P3] = phones.result.units.map(unit => unit.id);
  const sellNow = async (owner: string, lines: { inventoryItemId: string; quantity: number }[], units?: { inventoryItemId: string; unitIds: string[] }[]) => {
    const created = json<{ id: string; version: number }>(await sales.create(owner, op()));
    const draft = json<{ id: string; version: number; total: string; lines: { id: string; inventoryItemId: string }[] }>(await sales.updateDraft(owner, created.id, { operationId: randomUUID(), expectedVersion: created.version, lines: lines.map(line => ({ ...line, unitDiscount: "0" })) }));
    return json<{ id: string; version: number; status: string; lines: { id: string; inventoryItemId: string; warranties: { unitId: string | null; days: number; startsOn: string; endsOn: string }[] }[] }>(
      await sales.confirm(owner, draft.id, { ...op(), expectedVersion: draft.version, deliverImmediately: true, payments: [{ method: "CASH", amount: draft.total }], ...(units ? { units } : {}) }));
  };
  const sale1 = await sellNow(ownerA, [{ inventoryItemId: cargador, quantity: 2 }, { inventoryItemId: forro, quantity: 1 }, { inventoryItemId: iphone, quantity: 1 }, { inventoryItemId: cable, quantity: 1 }], [{ inventoryItemId: iphone, unitIds: [P1] }]);
  const lineOf = (sale: typeof sale1, item: string) => sale.lines.find(line => line.inventoryItemId === item)!;
  const day = (value: string) => value.slice(0, 10);
  assert.deepEqual(lineOf(sale1, cargador).warranties.map(w => [w.unitId, w.days, day(w.startsOn), day(w.endsOn)]), [[null, 90, today, addDays(today, 90)]], "by quantity: one row for the line");
  assert.deepEqual(lineOf(sale1, iphone).warranties.map(w => [w.unitId, w.days, day(w.endsOn)]), [[P1, 180, addDays(today, 180)]], "by IMEI: one row per unit");
  assert.deepEqual(lineOf(sale1, forro).warranties, [], "0 days: nothing written («Sin garantía»)");
  // Confirm to deliver later, then deliver: written at the delivery.
  const laterSale = json<{ id: string; version: number; total: string }>(await sales.create(ownerA, op()));
  const laterDraft = json<{ id: string; version: number; total: string }>(await sales.updateDraft(ownerA, laterSale.id, { operationId: randomUUID(), expectedVersion: laterSale.version, lines: [{ inventoryItemId: iphone, quantity: 1, unitDiscount: "0" }] }));
  const reserved = json<{ version: number }>(await sales.confirm(ownerA, laterDraft.id, { ...op(), expectedVersion: laterDraft.version, payments: [], units: [{ inventoryItemId: iphone, unitIds: [P2] }] }));
  assert.equal(await db.saleLineWarranty.count({ where: { saleId: laterSale.id } }), 0, "nothing before the delivery");
  await sales.transition(ownerA, laterSale.id, { ...op(), expectedVersion: reserved.version, payments: [{ method: "CASH", amount: laterDraft.total }] });
  assert.equal((await db.saleLineWarranty.findFirstOrThrow({ where: { saleId: laterSale.id } })).unitId, P2);
  passed("Warranty at delivery: by quantity one row per line (90 days from the Bogotá day of delivery), by IMEI one row per phone (180 days), none with 0 days; a sale confirmed to deliver later gets it when delivered");

  // ---- Claims ----
  stage = "CLAIMS_OPEN";
  const salesBefore = await db.sale.count(), paymentsBefore = await db.salePaymentEntry.count();
  const open = (owner: string, saleId: string, body: Record<string, unknown>) => claims.open(owner, saleId, { ...op(), customerReason: "No enciende", ...body } as never);
  await expectCode(open(ownerA, sale1.id, { saleLineId: lineOf(sale1, iphone).id }), "CLAIM_UNIT_REQUIRED");
  const phoneClaim = (await open(ownerA, sale1.id, { saleLineId: lineOf(sale1, iphone).id, unitId: P1 })).result.claim;
  assert.deepEqual([phoneClaim.status, phoneClaim.outOfWarranty, phoneClaim.version], ["OPEN", false, 1]);
  await expectCode(open(ownerA, sale1.id, { saleLineId: lineOf(sale1, iphone).id, unitId: P1 }), "CLAIM_ALREADY_OPEN");
  await expectCode(open(ownerA, sale1.id, { saleLineId: lineOf(sale1, forro).id }), "OUT_OF_WARRANTY_CONFIRMATION_REQUIRED", { endsOn: null });
  const forroClaim = (await open(ownerA, sale1.id, { saleLineId: lineOf(sale1, forro).id, confirmOutOfWarranty: true, outOfWarrantyReason: "Cliente frecuente, lo revisamos igual" })).result.claim;
  assert.deepEqual([forroClaim.outOfWarranty, forroClaim.outOfWarrantyReason], [true, "Cliente frecuente, lo revisamos igual"]);
  // An expired warranty: a sale delivered before I-6 with a warranty that ended yesterday (written by SQL, as an older delivery would be).
  await db.$executeRaw`INSERT INTO sale_line_warranties (id, "ownerId", "saleId", "saleLineId", "itemId", days, "startsOn", "endsOn") VALUES (${randomUUID()}, ${ownerA}, ${oldSale}, ${oldLine}, ${oldItem}, 30, ${addDays(today, -31)}::date, ${addDays(today, -1)}::date)`;
  await expectCode(open(ownerA, oldSale, { saleLineId: oldLine }), "OUT_OF_WARRANTY_CONFIRMATION_REQUIRED", { endsOn: addDays(today, -1) });
  const expiredClaim = (await open(ownerA, oldSale, { saleLineId: oldLine, confirmOutOfWarranty: true, outOfWarrantyReason: "Venció ayer, se acepta revisar" })).result.claim;
  assert.equal(expiredClaim.outOfWarranty, true);
  passed("Claims: a phone claim names its unit; one in progress per line or unit (CLAIM_ALREADY_OPEN); in warranty it opens with the customer's reason; out of warranty (none registered, or expired yesterday) it needs the explicit confirmation and its reason (with the end date)");

  stage = "EXCHANGE_IMEI";
  await expectCode(claims.exchange(ownerA, sale1.id, phoneClaim.id, { ...op(), expectedVersion: 1 }), "REPLACEMENT_UNIT_REQUIRED");
  await expectCode(claims.exchange(ownerA, sale1.id, phoneClaim.id, { ...op(), expectedVersion: 1, replacementUnitId: P2 }), "REPLACEMENT_UNIT_NOT_AVAILABLE");
  const iphoneBefore = await db.inventoryItem.findUniqueOrThrow({ where: { id: iphone } });
  const exchangeKeys = op();
  const exchanged = await claims.exchange(ownerA, sale1.id, phoneClaim.id, { ...exchangeKeys, expectedVersion: 1, replacementUnitId: P3 });
  assert.deepEqual([exchanged.result.claim.status, exchanged.result.claim.replacementUnitId], ["EXCHANGED", P3]);
  const unitStatus = async (id: string) => (await db.inventoryUnit.findUniqueOrThrow({ where: { id } })).status;
  assert.deepEqual([await unitStatus(P1), await unitStatus(P3)], ["DAMAGED", "SOLD"]);
  const iphoneAfter = await db.inventoryItem.findUniqueOrThrow({ where: { id: iphone } });
  assert.deepEqual([iphoneAfter.stock - iphoneBefore.stock, iphoneAfter.damagedStock - iphoneBefore.damagedStock], [-1, 1]);
  const inherited = await db.saleLineWarranty.findFirstOrThrow({ where: { unitId: P3 } });
  const original = await db.saleLineWarranty.findFirstOrThrow({ where: { unitId: P1 } });
  assert.deepEqual([day(inherited.endsOn.toISOString()), inherited.claimId, inherited.replacesWarrantyId], [day(original.endsOn.toISOString()), phoneClaim.id, original.id], "the new phone inherits the original end");
  const lineUnits = await db.saleLineUnit.findMany({ where: { saleId: sale1.id }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(lineUnits.map(row => [row.unitId, row.releaseKind]), [[P1, "WARRANTY_EXCHANGED"], [P3, null]]);
  const exchangeMoves = await db.inventoryMovement.findMany({ where: { warrantyClaimId: phoneClaim.id }, orderBy: { key: "asc" } });
  assert.deepEqual(exchangeMoves.map(row => [row.origin, row.type, row.bucket, row.unitId, row.saleId]), [["WARRANTY", "IN", "DAMAGED", P1, null], ["WARRANTY", "OUT", "AVAILABLE", P3, null]]);
  passed("Exchange by IMEI: the phone to give must be AVAILABLE; the returned one becomes DAMAGED (damaged bucket +1), the new one SOLD (available −1), leaves and joins the line, inherits the original end of warranty; two movements of origin WARRANTY linked to the claim, no sale");

  stage = "EXCHANGE_QUANTITY";
  const cargadorClaim = (await open(ownerA, sale1.id, { saleLineId: lineOf(sale1, cargador).id })).result.claim;
  const before = await db.inventoryItem.findUniqueOrThrow({ where: { id: cargador } });
  await claims.exchange(ownerA, sale1.id, cargadorClaim.id, { ...op(), expectedVersion: 1, reason: "Cambio en mostrador" });
  const after = await db.inventoryItem.findUniqueOrThrow({ where: { id: cargador } });
  assert.deepEqual([after.stock, after.damagedStock], [before.stock - 1, before.damagedStock + 1]);
  // Without stock: the cable sold its only unit.
  const cableClaim = (await open(ownerA, sale1.id, { saleLineId: lineOf(sale1, cable).id })).result.claim;
  const movesBefore = await db.inventoryMovement.count({ where: { itemId: cable } });
  await expectCode(claims.exchange(ownerA, sale1.id, cableClaim.id, { ...op(), expectedVersion: 1 }), "EXCHANGE_NO_STOCK", { stock: 0 });
  assert.deepEqual([await db.inventoryMovement.count({ where: { itemId: cable } }), (await db.warrantyClaim.findUniqueOrThrow({ where: { id: cableClaim.id } })).status], [movesBefore, "OPEN"], "nothing written");
  passed("Exchange by quantity: one unit IN to the damaged bucket and one OUT of the available bucket; without stock of the variant, EXCHANGE_NO_STOCK and nothing written");

  stage = "REJECT_AND_CLOSE";
  assert.equal(rejectClaimSchema.safeParse({ operationId: randomUUID(), expectedVersion: 1 }).success, false, "a refusal needs its reason");
  const rejected = await claims.reject(ownerA, sale1.id, forroClaim.id, { ...op(), expectedVersion: 1, reason: "Daño por mal uso: golpe en la esquina" });
  assert.deepEqual([rejected.result.claim.status, rejected.result.claim.resolutionReason], ["REJECTED", "Daño por mal uso: golpe en la esquina"]);
  await expectCode(claims.close(ownerA, sale1.id, cableClaim.id, { ...op(), expectedVersion: 1 }), "CLAIM_NOT_RESOLVED");
  await expectCode(claims.reject(ownerA, sale1.id, forroClaim.id, { ...op(), expectedVersion: 2, reason: "Otra vez" }), "CLAIM_NOT_OPEN");
  await expectCode(claims.close(ownerA, sale1.id, forroClaim.id, { ...op(), expectedVersion: 1 }), "CLAIM_VERSION_CONFLICT", { version: 2 });
  const closed = await claims.close(ownerA, sale1.id, forroClaim.id, { ...op(), expectedVersion: 2 });
  assert.deepEqual(closed.result.claim.events.map(event => [event.action, event.toStatus]), [["OPENED", "OPEN"], ["REJECTED", "REJECTED"], ["CLOSED", "CLOSED"]]);
  await claims.close(ownerA, sale1.id, phoneClaim.id, { ...op(), expectedVersion: 2 });
  passed("Refusal with its reason (required by the body); closing only a resolved claim, with its version; the history: opened, rejected, closed");

  stage = "IDEMPOTENT_AND_NO_MONEY";
  const replay = await claims.exchange(ownerA, sale1.id, phoneClaim.id, { ...exchangeKeys, requestId: randomUUID(), expectedVersion: 1, replacementUnitId: P3 });
  assert.equal(replay.idempotent, true);
  assert.equal(await db.inventoryMovement.count({ where: { warrantyClaimId: phoneClaim.id } }), 2, "a retry moves nothing");
  await expectCode(claims.exchange(ownerA, sale1.id, phoneClaim.id, { ...exchangeKeys, expectedVersion: 1, replacementUnitId: P2 }), "IDEMPOTENCY_CONFLICT");
  assert.deepEqual([await db.sale.count(), await db.salePaymentEntry.count()], [salesBefore, paymentsBefore], "no sale, no payment");
  passed("Retries: the same operationId with a new requestId replays the receipt without moving stock again; another body is IDEMPOTENCY_CONFLICT; no claim created a sale or a payment");

  stage = "READS";
  const detail = json<{ warrantyClaims: { id: string; status: string }[]; lines: { inventoryItemId: string; warranties: { unitId: string | null; endsOn: string }[] }[] }>(await sales.get(ownerA, sale1.id));
  assert.deepEqual(detail.warrantyClaims.map(claim => claim.status), ["CLOSED", "CLOSED", "EXCHANGED", "OPEN"]);
  assert.deepEqual(detail.lines.find(line => line.inventoryItemId === iphone)!.warranties.map(w => w.unitId), [P1, P3]);
  const found = await v2.lookupUnit(ownerA, (await db.inventoryUnit.findUniqueOrThrow({ where: { id: P3 } })).imei1);
  assert.deepEqual([found.unit?.status, found.unit?.saleId, found.unit?.warranty?.saleId, found.unit?.warranty?.inWarranty, found.unit?.warranty?.endsOn], ["SOLD", sale1.id, sale1.id, true, day(original.endsOn.toISOString())]);
  const openList = json<{ id: string }[]>(await sales.list(ownerA, { claim: "open" }));
  assert.deepEqual(openList.map(sale => sale.id).sort(), [oldSale, sale1.id].sort(), "«Con reclamo abierto»");
  passed("Reads: the detail brings each line's warranties and the claims with their history; the IMEI lookup brings the sale and the warranty (end, in force); «Con reclamo abierto» lists only sales with a claim in progress");

  stage = "DATABASE_RULES";
  await rejects(() => db.$executeRaw`UPDATE sale_line_warranties SET days = 1 WHERE "unitId" = ${P1}`, /SALE_LINE_WARRANTY_IMMUTABLE/, "warranties immutable");
  await rejects(() => db.$executeRaw`DELETE FROM warranty_claim_events WHERE "claimId" = ${phoneClaim.id}`, /WARRANTY_CLAIM_HISTORY_IMMUTABLE/, "history immutable");
  await rejects(() => db.$executeRaw`UPDATE warranty_claims SET status = 'CLOSED', "closedAt" = now() WHERE id = ${cableClaim.id}`, /WARRANTY_CLAIM_TRANSITION/, "OPEN never jumps to CLOSED");
  await rejects(() => db.$executeRaw`UPDATE warranty_claims SET "customerReason" = 'Otro' WHERE id = ${cableClaim.id}`, /WARRANTY_CLAIM_IMMUTABLE/, "opening immutable");
  await rejects(() => db.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", reason, delta, "actorUserId", origin) VALUES (${randomUUID()}, ${cargador}, ${randomUUID()}, 'IN', 1, 0, 1, 'Sin reclamo', 1, ${ownerA}, 'WARRANTY')`, /batch_check/, "WARRANTY needs its claim");
  await rejects(() => db.$executeRaw`INSERT INTO sale_line_warranties (id, "ownerId", "saleId", "saleLineId", "itemId", days, "startsOn", "endsOn") VALUES (${randomUUID()}, ${ownerA}, ${sale1.id}, ${lineOf(sale1, forro).id}, ${forro}, 0, ${today}::date, ${today}::date)`, /sale_line_warranties_valid_check/, "0 days is no warranty");
  passed("Database rules: warranties and claim history immutable, a claim follows OPEN → resolved → CLOSED and its opening never changes, a WARRANTY movement names its claim, 0 days writes no warranty");

  stage = "LEDGER";
  const [mismatch] = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM inventory_items i LEFT JOIN (SELECT "itemId", sum(delta) FILTER (WHERE bucket = 'AVAILABLE') a, sum(delta) FILTER (WHERE bucket = 'DAMAGED') d, sum(delta) FILTER (WHERE bucket = 'AT_SUPPLIER') s FROM inventory_movements GROUP BY "itemId") l ON l."itemId" = i.id
    WHERE i.stock <> coalesce(l.a, 0) OR i."damagedStock" <> coalesce(l.d, 0) OR i."atSupplierStock" <> coalesce(l.s, 0)`;
  assert.equal(Number(mismatch!.n), 0);
  const end = await preflight(true);
  assert.deepEqual([end[4]!.length, end[5]!.length], [0, 0], "buckets = ledger and = units after the exchanges");
  passed("Ledger: every counter equals its bucket's ledger and every UNIT variant its units, after the exchanges");

  stage = "ISOLATION";
  await expectCode(open(ownerB, sale1.id, { saleLineId: lineOf(sale1, cargador).id }), "NOT_FOUND");
  await expectCode(claims.exchange(ownerB, sale1.id, cableClaim.id, { ...op(), expectedVersion: 1 }), "NOT_FOUND");
  await expectCode(claims.reject(ownerB, sale1.id, cableClaim.id, { ...op(), expectedVersion: 1, reason: "Ajeno" }), "NOT_FOUND");
  assert.deepEqual(json<unknown[]>(await sales.list(ownerB, { claim: "open" })), []);
  assert.equal((await v2.lookupUnit(ownerB, (await db.inventoryUnit.findUniqueOrThrow({ where: { id: P3 } })).imei1)).unit, null);
  passed("Isolation: B cannot open, exchange or reject on A's sales; B's «Con reclamo abierto» is empty and A's phone is invisible to B");
}

main().then(() => { console.log(JSON.stringify({ success: true, checks: results, observations, productionAccess: false }, null, 2)); })
  .catch(error => { process.exitCode = 1; console.log(JSON.stringify({ success: false, stage, error: error instanceof Error ? error.message.slice(0, 1500) : "UNKNOWN", checks: results }, null, 2)); })
  .finally(async () => {
    try { if (database && schemaCreated) await database.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`); } catch { /* reported by the run */ }
    await database?.$disconnect();
    if (folder) await rm(folder, { recursive: true, force: true });
  });
