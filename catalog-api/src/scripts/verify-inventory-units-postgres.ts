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
import { createInventory, listInventory, moveInventory } from "../repositories/inventory.repository";
import { makeInventoryV2Repository } from "../repositories/inventory-v2.repository";
import { makeSaleService } from "../services/sale.service";
import { imeiCheckDigitValid } from "../services/inventory-units";
import { confirmSaleSchema, convertOrderToSaleSchema } from "../schemas/sales.schema";

// Rehearsal of Inventario v2 I-5a (migration 20261203100000_inventory_units, docs/inventory-v2-contract.md 3.4, 4, 5.1, 8 and 9.5) on a
// local throwaway PostgreSQL: every earlier migration, data of the published API written with SQL (two owners, and 10,000 items with
// 100,000 movements of a third one), the runbook's preflight before and after, the migration timed, then: receiving phones by IMEI
// (repeated, taken, Luhn warning), QUANTITY → UNIT, confirming with and without units, two sales for one unit, reserve, deliver,
// cancel, resellable and damaged returns, order conversion with units, every bucket action by unit and the supplier's replacement,
// stock = AVAILABLE units and the ledger per bucket, IMEI lookup, idempotent retries, the published API's INSERT, the database rules
// and the isolation between accounts. Never production.
// Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-inventory-units-postgres.js
const moduleRequire = createRequire(__filename);
const runId = randomUUID().replaceAll("-", "");
const schema = `inventory_units_${runId}`;
const MIGRATION = "20261203100000_inventory_units";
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
/** The stable code of an error of the inventory API (InventoryV2Error), of a unit (UnitOperationError) or of a sale (Error(code)). */
const codeOf = (error: unknown) => (error as { code?: unknown })?.code && typeof (error as { code: unknown }).code === "string" && !(error as { clientVersion?: string }).clientVersion
  ? (error as { code: string }).code : message(error);
async function expectCode(work: Promise<unknown>, code: string, details?: Record<string, unknown>) {
  try { await work; } catch (error) {
    assert.equal(codeOf(error), code, `${code}: got ${message(error).slice(0, 300)}`);
    if (details) for (const [key, value] of Object.entries(details)) assert.deepEqual((error as { details: Record<string, unknown> }).details?.[key], value, `${code}.${key}`);
    return error;
  }
  assert.fail(`expected ${code}`);
}
async function rejects(work: () => Promise<unknown>, pattern: RegExp, label: string) {
  try { await work(); } catch (error) { assert.match(message(error), pattern, `${label}: ${message(error).split("\n").pop()?.slice(0, 200)}`); return; }
  assert.fail(`${label}: expected ${pattern}`);
}
/** IMEIs of 15 digits with a valid (or, on request, a failing) Luhn digit. */
let imeiCounter = 0;
function imei(valid = true) {
  const body = `35${String(++imeiCounter).padStart(12, "0")}`;
  const digit = [...Array(10).keys()].find(d => imeiCheckDigitValid(`${body}${d}`))!;
  return `${body}${valid ? digit : (digit + 1) % 10}`;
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
  folder = await mkdtemp(path.join(tmpdir(), "inventory-units-"));
  await writeFile(path.join(folder, "schema.prisma"), await readFile("prisma/schema.prisma"));
  const root = path.resolve("prisma/migrations");
  const names = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const index = names.indexOf(MIGRATION);
  assert.ok(index > 0, "I-5a migration present");
  const later = names.slice(index + 1);
  await cp(path.join(root, "migration_lock.toml"), path.join(folder, "migrations", "migration_lock.toml"));
  for (const name of names.slice(0, index)) await cp(path.join(root, name), path.join(folder, "migrations", name), { recursive: true });
  const cli = (...args: string[]) => spawnSync(process.execPath, [moduleRequire.resolve("prisma/build/index.js"), ...args, ...(args[1] === "diff" ? [] : ["--schema", path.join(folder!, "schema.prisma")])],
    { cwd: folder, env: { ...process.env, DATABASE_URL: target.toString() }, encoding: "utf8", timeout: 300000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
  const deploy = () => { const result = cli("migrate", "deploy"); assert.equal(result.status, 0, `MIGRATION_DEPLOY_FAILED ${`${result.stdout}${result.stderr}`.match(/\bP\d{4}\b/)?.[0] ?? ""}`); };
  deploy();
  passed(`${index} earlier migrations applied (I-4 included)`);

  // ---- Data of the published API, with SQL in the old schema (the current client names the new columns) ----
  stage = "OLD_SCHEMA_DATA";
  const ownerA = randomUUID(), ownerB = randomUUID(), ownerC = randomUUID();
  for (const id of [ownerA, ownerB, ownerC]) await db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${id}, ${`${id}@example.invalid`}, now())`;
  const item = async (owner: string, name: string, sku: string, stock: number, price = 25000n, cost: bigint | null = null) => {
    const id = randomUUID();
    await db.$executeRaw`INSERT INTO inventory_items (id, "userId", name, sku, stock, "minimumStock", "updatedAt") VALUES (${id}, ${owner}, ${name}, ${sku}, ${stock}, 0, now())`;
    if (stock) await db.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", reason, "actorUserId", origin)
      VALUES (${randomUUID()}, ${id}, ${randomUUID()}, 'IN', ${stock}, 0, ${stock}, 'Carga inicial', ${owner}, 'MANUAL')`;
    await db.$executeRaw`INSERT INTO item_commercial_terms ("itemId", "userId", "unitSalePrice", "referenceUnitCost", "updatedAt") VALUES (${id}, ${owner}, ${price}, ${cost}, now())`;
    return id;
  };
  const cable = await item(ownerA, "Cable USB-C", "CAB-C", 5);
  const celularViejo = await item(ownerA, "Moto G24 (cargado por cantidad)", "MOTO-G24", 3, 650000n, 500000n);
  const tablet = await item(ownerA, "Tablet con venta abierta", "TAB-1", 2, 900000n, 700000n);
  await item(ownerB, "Cable de B", "CAB-C", 4);
  await db.$executeRawUnsafe(`INSERT INTO inventory_items (id, "userId", name, sku, stock, "minimumStock", "updatedAt")
    SELECT 'c-' || g, '${ownerC}', 'Artículo ' || g, 'C-' || g, 10, 0, now() FROM generate_series(1, 10000) g`);
  await db.$executeRawUnsafe(`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", reason, "actorUserId", origin, "createdAt")
    SELECT 'm-' || g || '-' || k, 'c-' || g, 'k-' || g || '-' || k, 'IN', 1, k, k + 1, 'Carga', '${ownerC}', 'MANUAL', now() + k * interval '1 millisecond'
      FROM generate_series(1, 10000) g, generate_series(0, 9) k`);
  const [loaded] = await db.$queryRaw<{ items: bigint; movements: bigint }[]>`SELECT (SELECT count(*) FROM inventory_items) AS items, (SELECT count(*) FROM inventory_movements) AS movements`;
  observations.beforeMigration = { items: Number(loaded!.items), movements: Number(loaded!.movements) };
  passed(`Old-schema data: ${loaded!.items} items and ${loaded!.movements} movements (10,000 and 100,000 of a third owner)`);

  // ---- The read-only preflight of the runbook (docs/sql/verify-inventory-units-preflight.sql), exactly as the owner pastes it ----
  const preflightText = await readFile(path.resolve("../docs/sql/verify-inventory-units-preflight.sql"), "utf8");
  const preflight = async (after: boolean) => {
    let inBlock = false;
    const source = preflightText.split(/\r?\n/).map(line => {
      if (line.startsWith("-- 5b.")) { inBlock = true; return line; }
      if (line.startsWith("-- 6.")) inBlock = false;
      return after && inBlock && line.startsWith("-- ") && !line.startsWith("-- (") ? line.slice(3) : line;
    }).join("\n");
    const statements = source.split("\n").filter(line => !line.trim().startsWith("--")).join("\n")
      .split(";").map(text => text.trim()).filter(text => /^SELECT/i.test(text));
    const out: Record<string, unknown>[][] = [];
    for (const statement of statements) out.push(await db.$queryRawUnsafe<Record<string, unknown>[]>(statement));
    return out;
  };
  stage = "PREFLIGHT_BEFORE";
  const pre = await preflight(false);
  assert.equal(pre.length, 7, "seven queries before");
  assert.deepEqual([pre[0]!.length, pre[1]!.length], [0, 0], "1 and 2: nothing exists yet");
  assert.deepEqual(pre[2]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261201100000_inventory_v2_base", true, false], ["20261202100000_inventory_damaged_buckets", true, false]]);
  assert.equal(Number(pre[3]![0]!.referencias_unit), 0); assert.equal(pre[4]!.length, 0, "5: every bucket = ledger");
  observations.preflightBefore = { objects: 0, columns: 0, unitReferences: 0, bucketMismatches: 0, volume: json(pre[5]![0]) };
  passed("Preflight SQL before: 0 objects, 0 columns, I-1 and I-4 applied without I-5a, 0 UNIT references, every bucket = ledger");

  // ---- The migration ----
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
  assert.equal(post.length, 9, "seven queries plus 5b (two)");
  const classes = post[0]!.reduce<Record<string, number>>((all, row) => ({ ...all, [String(row.clase)]: (all[String(row.clase)] ?? 0) + 1 }), {});
  assert.deepEqual(classes, { constraint: 5, function: 8, index: 2, table: 3, trigger: 10, type: 1 }, "1: 29 objects");
  assert.equal(post[1]!.length, 1, "2: unitId");
  assert.deepEqual(post[2]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261201100000_inventory_v2_base", true, false], ["20261202100000_inventory_damaged_buckets", true, false], [MIGRATION, true, false]]);
  assert.equal(Number(post[3]![0]!.referencias_unit), 0); assert.equal(post[4]!.length, 0); assert.equal(post[5]!.length, 0, "5b: UNIT buckets = units");
  assert.deepEqual([post[6]![0]!.unidades, post[6]![0]!.movimientos_con_unidad, post[6]![0]!.ventas_con_unidades].map(Number), [0, 0, 0]);
  assert.deepEqual(json(post[7]), json(pre[5]), "6: same volume");
  observations.preflightAfter = { objects: classes, columns: 1, unitReferences: 0, bucketMismatches: 0, unitMismatches: 0, units: 0, volume: json(post[7]![0]) };
  passed("Preflight SQL after: 29 objects, unitId, I-1, I-4 and I-5a applied, 0 UNIT references, buckets = ledger, 5b 0 rows and 0 units, same volume");

  /** Counters against the ledger per bucket, and for UNIT variants against their units. */
  const ledgerMismatches = async () => db.$queryRaw<{ id: string }[]>`
    SELECT i.id FROM inventory_items i LEFT JOIN (
      SELECT "itemId", sum(delta) FILTER (WHERE bucket = 'AVAILABLE') AS a, sum(delta) FILTER (WHERE bucket = 'DAMAGED') AS d, sum(delta) FILTER (WHERE bucket = 'AT_SUPPLIER') AS s
        FROM inventory_movements GROUP BY "itemId") l ON l."itemId" = i.id
     WHERE i.stock <> coalesce(l.a, 0) OR i."damagedStock" <> coalesce(l.d, 0) OR i."atSupplierStock" <> coalesce(l.s, 0)`;
  const unitMismatches = async () => (await preflight(true))[5]!;

  // ---- The published API with the new schema ----
  stage = "PUBLISHED_API";
  await db.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", reason, delta, "actorUserId", origin, "createdAt")
    VALUES (${randomUUID()}, ${cable}, ${randomUUID()}, 'OUT', 1, 5, 4, 'Venta de mostrador', -1, ${ownerA}, 'MANUAL', now())`;
  await db.$executeRaw`UPDATE inventory_items SET stock = 4, "stockVersion" = "stockVersion" + 1 WHERE id = ${cable}`;
  const oldId = randomUUID();
  await db.$executeRaw`INSERT INTO inventory_items (id, "userId", name, sku, stock, "minimumStock", "updatedAt") VALUES (${oldId}, ${ownerA}, 'Del frontend publicado', 'OLD-1', 0, 0, now())`;
  const [oldRef] = await db.$queryRaw<{ kind: string }[]>`SELECT p.kind::text AS kind FROM inventory_products p JOIN inventory_items i ON i."productId" = p.id WHERE i.id = ${oldId}`;
  assert.equal(oldRef!.kind, "QUANTITY");
  await moveInventory(ownerA, cable, { key: randomUUID(), type: "ADJUSTMENT", quantity: 5, reason: "Conteo" }, db);
  await createInventory(ownerA, { id: randomUUID(), name: "Alta publicada", sku: "OLD-2", minimumStock: 0 }, db);
  assert.equal((await db.inventoryItem.findUniqueOrThrow({ where: { id: cable } })).stock, 5);
  assert.ok((await listInventory(ownerA, 1, "", db)).items.length >= 5);
  passed("Published API: its raw INSERTs (a movement without unitId, an item without reference) and its movement and creation code still work on QUANTITY items");

  // ---- Receiving phones (alta) ----
  stage = "RECEIVE";
  const v2 = makeInventoryV2Repository(db);
  const created = await v2.createProduct(ownerA, { ...op(), name: "iPhone 13", kind: "UNIT", brand: "Apple", variant: { sku: "IP13-128-N", attributes: [{ name: "Capacidad", value: "128 GB" }], condition: "NEW", minimumStock: 0, price: "2500000", cost: "2000000" } });
  const iphone = created.result.variantId, iphoneProduct = created.result.product.id;
  assert.deepEqual([created.result.product.kind, created.result.product.variants[0]!.warrantyDays], ["UNIT", 180], "a new UNIT variant: 180 days");
  const used = await v2.createVariant(ownerA, iphoneProduct, { ...op(), variant: { sku: "IP13-128-U", attributes: [{ name: "Capacidad", value: "128 GB usado" }], condition: "USED", minimumStock: 0, price: "1800000" } });
  const iphoneUsed = used.result.variantId;
  assert.equal(used.result.product.variants.find(v => v.id === iphoneUsed)!.warrantyDays, 30, "a used UNIT variant: 30 days");
  const [i1, i2, i3, i4, i5, i6] = [imei(), imei(), imei(), imei(), imei(), imei()];
  const badLuhn = imei(false);
  const received = await v2.receiveUnits(ownerA, iphone, { ...op(), units: [
    { imei1: i1, imei2: i2, serial: "F2LXK1", purchaseCost: "2100000" }, { imei1: i3 }, { imei1: i4, purchaseCost: "1950000" }, { imei1: i5 }, { imei1: badLuhn, note: "Caja abierta" },
  ] });
  assert.equal(received.result.units.length, 5);
  assert.deepEqual(received.result.warnings, [{ imei: badLuhn, code: "IMEI_CHECK_DIGIT" }], "a failing Luhn digit warns and does not block");
  assert.ok(received.result.units.every(unit => unit.status === "AVAILABLE" && unit.condition === "NEW"));
  assert.equal(received.result.variant.stock, 5); assert.equal(received.result.movements.length, 5);
  assert.ok(received.result.movements.every(movement => movement.type === "IN" && movement.quantity === 1 && movement.unitId));
  const unitByImei = new Map(received.result.units.map(unit => [unit.imei1, unit.id]));
  const u1 = unitByImei.get(i1)!, u3 = unitByImei.get(i3)!, u4 = unitByImei.get(i4)!, u5 = unitByImei.get(i5)!, u6 = unitByImei.get(badLuhn)!;
  await expectCode(v2.receiveUnits(ownerA, iphone, { ...op(), units: [{ imei1: i6 }, { imei1: i6 }] }), "IMEI_REPEATED", { imei: i6 });
  await expectCode(v2.receiveUnits(ownerA, iphoneUsed, { ...op(), units: [{ imei1: i3 }] }), "IMEI_TAKEN", { imei: i3, productName: "iPhone 13", variantId: iphone });
  await expectCode(v2.receiveUnits(ownerA, iphoneUsed, { ...op(), units: [{ imei1: i6, imei2: i2 }] }), "IMEI_TAKEN", { imei: i2 }, );
  await expectCode(v2.receiveUnits(ownerA, iphoneUsed, { ...op(), units: [{ imei1: i6, serial: "F2LXK1" }] }), "SERIAL_TAKEN", { serial: "F2LXK1" });
  await expectCode(v2.receiveUnits(ownerA, cable, { ...op(), units: [{ imei1: i6 }] }), "UNIT_KIND_REQUIRED");
  const usedReceived = await v2.receiveUnits(ownerA, iphoneUsed, { ...op(), units: [{ imei1: i6, purchaseCost: "1200000" }] });
  assert.equal(usedReceived.result.units[0]!.condition, "USED", "a unit takes its variant's condition");
  const usedUnit = usedReceived.result.units[0]!.id;
  assert.equal((await db.inventoryItem.findUniqueOrThrow({ where: { id: iphone } })).stock, 5);
  passed("Receiving: a UNIT reference (180 days new, 30 used), 5 phones with 5 IMEIs, each AVAILABLE with an IN of 1; Luhn warns without blocking; a repeated IMEI, one taken in either slot or a taken serial are rejected naming the product; a QUANTITY variant takes no units");

  stage = "DATABASE_RULES";
  await rejects(() => db.$executeRaw`INSERT INTO inventory_units (id, "ownerId", "itemId", imei1, condition, "updatedAt") VALUES (${randomUUID()}, ${ownerA}, ${iphone}, ${i2}, 'NEW', now())`, /INVENTORY_UNIT_IMEI_TAKEN|23505/, "IMEI 2 of another unit as IMEI 1 (unique violation)");
  await rejects(() => db.$executeRaw`INSERT INTO inventory_units (id, "ownerId", "itemId", imei1, condition, "updatedAt") VALUES (${randomUUID()}, ${ownerA}, ${cable}, ${imei()}, 'NEW', now())`, /INVENTORY_UNIT_KIND/, "a unit of a QUANTITY variant");
  await rejects(() => db.$executeRaw`INSERT INTO inventory_units (id, "ownerId", "itemId", imei1, condition, "updatedAt") VALUES (${randomUUID()}, ${ownerA}, ${iphone}, '12AB', 'NEW', now())`, /inventory_units_valid_check/, "an IMEI of digits");
  await rejects(() => db.$executeRaw`INSERT INTO inventory_units (id, "ownerId", "itemId", imei1, condition, "updatedAt") VALUES (${randomUUID()}, ${ownerA}, ${iphone}, ${imei()}, 'NEW', now())`, /INVENTORY_UNIT_HISTORY_MISSING|INVENTORY_UNIT_COUNTERS/, "a unit without its event and its movement");
  await rejects(() => db.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", reason, delta, "actorUserId", origin) VALUES (${randomUUID()}, ${iphone}, ${randomUUID()}, 'IN', 1, 5, 6, 'Sin equipo', 1, ${ownerA}, 'MANUAL')`, /INVENTORY_UNIT_REQUIRED/, "a UNIT movement names its unit");
  await rejects(() => db.$executeRaw`UPDATE inventory_units SET imei1 = ${imei()} WHERE id = ${u1}`, /INVENTORY_UNIT_IDENTITY/, "IMEI never changes");
  await rejects(() => db.$executeRaw`UPDATE inventory_units SET status = 'SOLD' WHERE id = ${u1}`, /INVENTORY_UNIT_HISTORY_MISSING|INVENTORY_UNIT_COUNTERS/, "a status change needs its event");
  await rejects(() => db.$executeRaw`UPDATE inventory_unit_events SET reason = 'x' WHERE "unitId" = ${u1}`, /INVENTORY_UNIT_HISTORY_IMMUTABLE/, "history immutable");
  await rejects(() => db.$executeRaw`DELETE FROM inventory_unit_events WHERE "unitId" = ${u1}`, /INVENTORY_UNIT_HISTORY_IMMUTABLE/, "history never deleted");
  await rejects(() => db.$executeRaw`UPDATE inventory_items SET stock = 9 WHERE id = ${iphone}`, /INVENTORY_UNIT_COUNTERS/, "stock = AVAILABLE units");
  await rejects(() => db.$executeRaw`UPDATE inventory_products SET kind = 'QUANTITY' WHERE id = ${iphoneProduct}`, /INVENTORY_PRODUCT_KIND_LOCKED/, "a UNIT reference with units stays UNIT");
  await expectCode(moveInventory(ownerA, iphone, { key: randomUUID(), type: "IN", quantity: 1, reason: "Entrada manual" }, db), "UNIT_TRACKED");
  passed("Database rules: IMEI unique across both slots, units only of UNIT references, IMEI digits, every unit and status change with its event and movement, identity and history immutable, stock = AVAILABLE units, a UNIT reference with units stays UNIT, the published movement route refuses a UNIT variant");

  // ---- QUANTITY → UNIT ----
  stage = "CONVERSION";
  const viejo = await v2.getProduct(ownerA, celularViejo);
  const viejoVariant = viejo.product.variants[0]!;
  await v2.bucketAction(ownerA, celularViejo, { ...op(), action: "DAMAGE", quantity: 1, reason: "Pantalla rayada" });
  const afterDamage = (await v2.getProduct(ownerA, celularViejo)).product;
  const [c1, c2, c3] = [imei(), imei(), imei()];
  const convert = (units: { imei1: string }[], expectedStockVersion: number, version = afterDamage.version) =>
    v2.convertProduct(ownerA, celularViejo, { ...op(), expectedVersion: version, kind: "UNIT", variants: [{ itemId: celularViejo, expectedStockVersion, units }] });
  await expectCode(convert([{ imei1: c1 }, { imei1: c2 }], afterDamage.variants[0]!.stockVersion), "CONVERSION_HAS_DAMAGED", { itemIds: [celularViejo] });
  await v2.bucketAction(ownerA, celularViejo, { ...op(), action: "REPAIR", quantity: 1, reason: "Se cambió el vidrio" });
  const ready = (await v2.getProduct(ownerA, celularViejo)).product;
  await expectCode(convert([{ imei1: c1 }, { imei1: c2 }], ready.variants[0]!.stockVersion, ready.version), "UNITS_COUNT_MISMATCH");
  await expectCode(convert([{ imei1: c1 }, { imei1: c2 }, { imei1: c3 }], viejoVariant.stockVersion, ready.version), "VERSION_CONFLICT");
  await expectCode(convert([{ imei1: c1 }, { imei1: c2 }, { imei1: i1 }], ready.variants[0]!.stockVersion, ready.version), "IMEI_TAKEN", { imei: i1 });
  const converted = await convert([{ imei1: c1 }, { imei1: c2 }, { imei1: c3 }], ready.variants[0]!.stockVersion, ready.version);
  const convertedVariant = converted.result.product.variants[0]!;
  assert.deepEqual([converted.result.product.kind, convertedVariant.stock, convertedVariant.warrantyDays, convertedVariant.units?.available], ["UNIT", 3, 180, 3]);
  const conversionRows = await db.inventoryMovement.findMany({ where: { itemId: celularViejo, reason: "Conversión a equipos con IMEI" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  assert.deepEqual([conversionRows.length, conversionRows.filter(row => row.unitId === null && row.type === "OUT" && row.quantity === 3).length, conversionRows.filter(row => row.unitId && row.type === "IN").length], [4, 1, 3]);
  // A reference with a confirmed sale waiting for delivery is not converted.
  const sales = makeSaleService(db);
  const draft = async (owner: string, lines: { inventoryItemId: string; quantity: number }[]) => {
    const sale = json<{ id: string; version: number }>(await sales.create(owner, op()));
    return json<{ id: string; version: number; total: string; lines: { id: string; inventoryItemId: string }[] }>(await sales.updateDraft(owner, sale.id, { operationId: randomUUID(), expectedVersion: sale.version, lines: lines.map(line => ({ ...line, unitDiscount: "0" })) }));
  };
  const openSale = await draft(ownerA, [{ inventoryItemId: tablet, quantity: 1 }]);
  await sales.confirm(ownerA, openSale.id, { ...op(), expectedVersion: openSale.version, payments: [] });
  const tabletProduct = (await v2.getProduct(ownerA, tablet)).product;
  await expectCode(v2.convertProduct(ownerA, tablet, { ...op(), expectedVersion: tabletProduct.version, kind: "UNIT", variants: [{ itemId: tablet, expectedStockVersion: tabletProduct.variants[0]!.stockVersion, units: [{ imei1: imei() }] }] }), "VARIANT_HAS_OPEN_SALES", { saleIds: [openSale.id] });
  passed("QUANTITY → UNIT: refused with damaged units, a wrong IMEI count, a stale stock version, a taken IMEI or a confirmed sale to deliver; then 3 IMEIs for 3 in stock: kind UNIT, stock = 3 AVAILABLE units, warranty 0 → 180, an OUT of 3 and an IN of 1 per unit");

  // ---- Selling ----
  stage = "SELL";
  const stockOf = async (id: string) => (await db.inventoryItem.findUniqueOrThrow({ where: { id } })).stock;
  const statusOf = async (id: string) => (await db.inventoryUnit.findUniqueOrThrow({ where: { id } })).status;
  // Confirm to deliver later: two phones, reserved.
  const later1 = await draft(ownerA, [{ inventoryItemId: iphone, quantity: 2 }, { inventoryItemId: cable, quantity: 1 }]);
  await expectCode(sales.confirm(ownerA, later1.id, { ...op(), expectedVersion: later1.version, payments: [] }), "UNITS_REQUIRED");
  await expectCode(sales.confirm(ownerA, later1.id, { ...op(), expectedVersion: later1.version, payments: [], units: [{ inventoryItemId: iphone, unitIds: [u3] }] }), "UNITS_REQUIRED");
  await expectCode(sales.confirm(ownerA, later1.id, { ...op(), expectedVersion: later1.version, payments: [], units: [{ inventoryItemId: iphone, unitIds: [u3, usedUnit] }] }), "UNIT_NOT_FOUND", { unitIds: [usedUnit] });
  await expectCode(sales.confirm(ownerA, later1.id, { ...op(), expectedVersion: later1.version, payments: [], units: [{ inventoryItemId: iphone, unitIds: [u3, u4] }, { inventoryItemId: cable, unitIds: [u5] }] }), "UNITS_NOT_ALLOWED");
  const confirmKeys = op();
  const reserved = json<{ id: string; version: number; status: string; lines: { id: string; inventoryItemId: string; units: { unitId: string; imei1: string; releasedAt: string | null }[] }[] }>(
    await sales.confirm(ownerA, later1.id, { ...confirmKeys, expectedVersion: later1.version, payments: [], units: [{ inventoryItemId: iphone, unitIds: [u3, u4] }] }));
  assert.equal(reserved.status, "CONFIRMED");
  assert.deepEqual([await statusOf(u3), await statusOf(u4), await stockOf(iphone)], ["RESERVED", "RESERVED", 3]);
  const phoneLine = reserved.lines.find(line => line.inventoryItemId === iphone)!;
  assert.deepEqual(phoneLine.units.map(unit => unit.imei1).sort(), [i3, i4].sort(), "the sale line shows its IMEIs");
  // Idempotent retry: same operationId, new requestId: the stored answer, nothing moves.
  const movementsBefore = await db.inventoryMovement.count({ where: { itemId: iphone } });
  const replay = json<{ id: string; version: number }>(await sales.confirm(ownerA, later1.id, { ...confirmKeys, requestId: randomUUID(), expectedVersion: later1.version, payments: [], units: [{ inventoryItemId: iphone, unitIds: [u3, u4] }] }));
  assert.equal(replay.version, reserved.version); assert.equal(await db.inventoryMovement.count({ where: { itemId: iphone } }), movementsBefore);
  await expectCode(sales.confirm(ownerA, later1.id, { ...confirmKeys, expectedVersion: later1.version, payments: [], units: [{ inventoryItemId: iphone, unitIds: [u3, u5] }] }), "IDEMPOTENCY_CONFLICT");
  // Deliver: RESERVED → SOLD.
  const delivered = json<{ status: string; version: number; lines: { id: string; inventoryItemId: string }[] }>(await sales.transition(ownerA, later1.id, { ...op(), expectedVersion: reserved.version, payments: [{ method: "CASH", amount: later1.total }] }));
  assert.equal(delivered.status, "DELIVERED");
  assert.deepEqual([await statusOf(u3), await statusOf(u4), await stockOf(iphone)], ["SOLD", "SOLD", 3]);
  // Confirm and deliver in one step: SOLD at once.
  const now = await draft(ownerA, [{ inventoryItemId: iphone, quantity: 1 }]);
  const soldNow = json<{ status: string; version: number; lines: { id: string }[] }>(await sales.confirm(ownerA, now.id, { ...op(), expectedVersion: now.version, deliverImmediately: true, payments: [{ method: "CASH", amount: now.total }], units: [{ inventoryItemId: iphone, unitIds: [u1] }] }));
  assert.deepEqual([soldNow.status, await statusOf(u1), await stockOf(iphone)], ["DELIVERED", "SOLD", 2]);
  // Two sales for the same unit at the same time: one wins, the other gets UNIT_NOT_AVAILABLE.
  const race1 = await draft(ownerA, [{ inventoryItemId: iphone, quantity: 1 }]), race2 = await draft(ownerA, [{ inventoryItemId: iphone, quantity: 1 }]);
  const raced = await Promise.allSettled([race1, race2].map(sale => sales.confirm(ownerA, sale.id, { ...op(), expectedVersion: sale.version, payments: [], units: [{ inventoryItemId: iphone, unitIds: [u5] }] })));
  assert.equal(raced.filter(result => result.status === "fulfilled").length, 1, "one sale takes the unit");
  const lost = raced.find(result => result.status === "rejected") as PromiseRejectedResult;
  assert.equal(codeOf(lost.reason), "UNIT_NOT_AVAILABLE"); assert.deepEqual((lost.reason as { details: { unitIds: string[] } }).details.unitIds, [u5]);
  const raceWinner = raced[0]!.status === "fulfilled" ? race1 : race2;
  assert.deepEqual([await statusOf(u5), await stockOf(iphone)], ["RESERVED", 1]);
  passed("Selling: without units UNITS_REQUIRED (also too few), a unit of another variant UNIT_NOT_FOUND, units on a QUANTITY line UNITS_NOT_ALLOWED; confirm to deliver later reserves (RESERVED), deliver sells (SOLD), confirm and deliver sells at once; the line shows its IMEIs; a retry replays; two sales for one unit: one wins, the other UNIT_NOT_AVAILABLE");

  stage = "CANCEL_AND_RETURN";
  const winner = json<{ version: number }>(await sales.get(ownerA, raceWinner.id));
  const cancelled = json<{ status: string }>(await sales.cancel(ownerA, raceWinner.id, { ...op(), expectedVersion: winner.version, reason: "El cliente desistió" }));
  assert.deepEqual([cancelled.status, await statusOf(u5), await stockOf(iphone)], ["CANCELLED", "AVAILABLE", 2]);
  const cancelRow = await db.saleLineUnit.findFirstOrThrow({ where: { saleId: raceWinner.id, unitId: u5 } });
  assert.equal(cancelRow.releaseKind, "CANCELLED");
  // Returns of the two delivered phones: u3 resellable, u4 damaged; then u1 damaged.
  const line = delivered.lines.find(entry => entry.inventoryItemId === iphone)!;
  await expectCode(sales.returnSale(ownerA, later1.id, { ...op(), expectedVersion: delivered.version, reason: "Devolución", lines: [{ saleLineId: line.id, receivedQuantity: 2, resellableQuantity: 1, damagedQuantity: 1 }] }), "UNITS_REQUIRED");
  await expectCode(sales.returnSale(ownerA, later1.id, { ...op(), expectedVersion: delivered.version, reason: "Devolución", lines: [{ saleLineId: line.id, receivedQuantity: 2, resellableQuantity: 2, damagedQuantity: 0,
    units: [{ unitId: u3, disposition: "RESELLABLE" }, { unitId: u4, disposition: "DAMAGED" }] }] }), "RETURN_UNITS_MISMATCH");
  const damagedBefore = (await db.inventoryItem.findUniqueOrThrow({ where: { id: iphone } })).damagedStock;
  const returned = json<{ status: string }>(await sales.returnSale(ownerA, later1.id, { ...op(), expectedVersion: delivered.version, reason: "No le gustó / llegó con falla", lines: [{ saleLineId: line.id, receivedQuantity: 2, resellableQuantity: 1, damagedQuantity: 1,
    units: [{ unitId: u3, disposition: "RESELLABLE" }, { unitId: u4, disposition: "DAMAGED" }] }] }));
  const iphoneNow = await db.inventoryItem.findUniqueOrThrow({ where: { id: iphone } });
  assert.deepEqual([await statusOf(u3), await statusOf(u4), iphoneNow.stock, iphoneNow.damagedStock - damagedBefore], ["AVAILABLE", "DAMAGED", 3, 1]);
  assert.notEqual(returned.status, "RETURNED", "the cable of that sale was not returned");
  const damagedReturn = await db.inventoryMovement.findFirstOrThrow({ where: { itemId: iphone, unitId: u4, saleMovementRole: "SALE_RETURN_DAMAGED" } });
  assert.deepEqual([damagedReturn.bucket, damagedReturn.type, damagedReturn.quantity], ["DAMAGED", "IN", 1]);
  // The sale detail shows each IMEI and whether it came back.
  const detail = json<{ lines: { inventoryItemId: string; units: { unitId: string; imei1: string; releaseKind: string | null; unitCost?: string }[] }[] }>(await sales.get(ownerA, later1.id));
  const detailUnits = detail.lines.find(entry => entry.inventoryItemId === iphone)!.units;
  assert.deepEqual(detailUnits.map(unit => [unit.imei1, unit.releaseKind]).sort(), [[i3, "RETURNED_RESELLABLE"], [i4, "RETURNED_DAMAGED"]].sort());
  assert.ok(detailUnits.every(unit => unit.unitCost === undefined), "the unit's cost never travels with the sale");
  // Resold after its return: the same unit can be in a new sale (its old line is released).
  const resale = await draft(ownerA, [{ inventoryItemId: iphone, quantity: 1 }]);
  await sales.confirm(ownerA, resale.id, { ...op(), expectedVersion: resale.version, deliverImmediately: true, payments: [{ method: "CASH", amount: resale.total }], units: [{ inventoryItemId: iphone, unitIds: [u3] }] });
  assert.equal(await statusOf(u3), "SOLD");
  passed("Cancel: RESERVED → AVAILABLE with its IN and the line released; returns: without units UNITS_REQUIRED, counts that do not match RETURN_UNITS_MISMATCH; resellable SOLD → AVAILABLE, damaged SOLD → DAMAGED into the damaged bucket; the detail shows each IMEI and its return, never the cost; a returned unit can be sold again");

  // I-5b: a sale delivered before its variant had units (the tablet's open sale, delivered now), returned after the conversion:
  // the returned phone is registered with its IMEI, here damaged.
  stage = "LEGACY_RETURN";
  const legacyOpen = json<{ version: number }>(await sales.get(ownerA, openSale.id));
  const legacyDelivered = json<{ version: number; lines: { id: string }[] }>(await sales.transition(ownerA, openSale.id, { ...op(), expectedVersion: legacyOpen.version, payments: [{ method: "CASH", amount: openSale.total }] }));
  const tabletNow = (await v2.getProduct(ownerA, tablet)).product;
  const tabletImei = imei();
  await v2.convertProduct(ownerA, tablet, { ...op(), expectedVersion: tabletNow.version, kind: "UNIT", variants: [{ itemId: tablet, expectedStockVersion: tabletNow.variants[0]!.stockVersion, units: [{ imei1: tabletImei }] }] });
  const legacyLine = legacyDelivered.lines[0]!.id;
  const legacyReturn = (units: unknown[]) => sales.returnSale(ownerA, openSale.id, { ...op(), expectedVersion: legacyDelivered.version, reason: "Llegó con la pantalla rota",
    lines: [{ saleLineId: legacyLine, receivedQuantity: 1, resellableQuantity: 0, damagedQuantity: 1, units: units as never }] });
  await expectCode(sales.returnSale(ownerA, openSale.id, { ...op(), expectedVersion: legacyDelivered.version, reason: "Pantalla rota", lines: [{ saleLineId: legacyLine, receivedQuantity: 1, resellableQuantity: 0, damagedQuantity: 1 }] }), "UNITS_REQUIRED");
  await expectCode(legacyReturn([{ unitId: u1, disposition: "DAMAGED" }]), "RETURN_UNITS_MISMATCH");
  await expectCode(legacyReturn([{ newUnit: { imei1: tabletImei }, disposition: "DAMAGED" }]), "IMEI_TAKEN", { imei: tabletImei });
  const returnedImei = imei();
  const legacyReturned = json<{ lines: { units: { imei1: string; releaseKind: string | null }[] }[] }>(await legacyReturn([{ newUnit: { imei1: returnedImei, serial: "TAB-RET-1" }, disposition: "DAMAGED" }]));
  assert.deepEqual(legacyReturned.lines[0]!.units.map(unit => [unit.imei1, unit.releaseKind]), [[returnedImei, "RETURNED_DAMAGED"]], "the line now shows the returned phone's IMEI");
  const returnedUnit = await db.inventoryUnit.findFirstOrThrow({ where: { ownerId: ownerA, imei1: returnedImei }, include: { events: { orderBy: { unitVersion: "asc" } } } });
  assert.deepEqual([returnedUnit.status, returnedUnit.events.map(event => [event.action, event.saleId])], ["DAMAGED", [["RECEIVED", openSale.id], ["SALE_RETURN_DAMAGED", openSale.id]]]);
  const tabletAfter = await db.inventoryItem.findUniqueOrThrow({ where: { id: tablet } });
  assert.deepEqual([tabletAfter.stock, tabletAfter.damagedStock], [1, 1], "the converted phone available, the returned one damaged");
  passed("Return of a line sold before the conversion: without units UNITS_REQUIRED, an existing unit RETURN_UNITS_MISMATCH, a taken IMEI IMEI_TAKEN; with the returned phone's IMEI it is registered (RECEIVED in that sale), enters the damaged bucket and the line shows it");

  stage = "ORDER_CONVERSION";
  const catalog = await db.catalog.create({ data: { userId: ownerA, name: "Tienda", slug: `t-${runId.slice(0, 8)}` } });
  const order = await db.order.create({ data: { catalogId: catalog.id, customerName: "Comprador", customerPhone: "3000000000", total: 2500000,
    items: { create: { inventoryItemId: iphone, productName: "iPhone 13", quantity: 1, unitPrice: 2500000, subtotal: 2500000 } } } });
  assert.equal(convertOrderToSaleSchema.safeParse({ ...op(), mode: "DRAFT", units: [{ inventoryItemId: iphone, unitIds: [u5] }] }).success, false, "a draft takes no units");
  await expectCode(sales.convertOrderToSale(ownerA, order.id, convertOrderToSaleSchema.parse({ ...op(), mode: "CONFIRMED" })), "UNITS_REQUIRED");
  const conversion = json<{ sale: { id: string; status: string; lines: { units: { unitId: string; imei1: string }[] }[] } }>(
    await sales.convertOrderToSale(ownerA, order.id, convertOrderToSaleSchema.parse({ ...op(), mode: "CONFIRMED", units: [{ inventoryItemId: iphone, unitIds: [u5] }] })));
  assert.deepEqual([conversion.sale.status, conversion.sale.lines[0]!.units[0]!.imei1, await statusOf(u5)], ["CONFIRMED", i5, "RESERVED"]);
  // The public order never carries the IMEI or the cost: the order rows have no such columns.
  const [orderColumns] = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = current_schema() AND table_name IN ('orders', 'order_items') AND column_name ~* 'imei|serial|purchaseCost'`;
  assert.equal(Number(orderColumns!.n), 0);
  passed("Order conversion: the units are chosen like on confirming (none: UNITS_REQUIRED; a draft takes none); the unit is reserved and the sale shows its IMEI; orders and the store have no IMEI or cost columns");

  // ---- Bucket actions by unit ----
  stage = "UNIT_BUCKETS";
  const act = (id: string, action: string, unitIds: string[] | undefined, extra: Record<string, unknown> = {}) =>
    v2.bucketAction(ownerA, id, { ...op(), action: action as never, quantity: unitIds?.length ?? 1, reason: "Motivo de prueba", ...(unitIds ? { unitIds } : {}), ...extra });
  await expectCode(act(iphone, "DAMAGE", undefined), "UNITS_REQUIRED");
  await expectCode(act(iphone, "REPAIR", [u3]), "UNIT_WRONG_STATE", { unitIds: [u3] });
  await expectCode(act(cable, "DAMAGE", [u3]), "UNITS_NOT_ALLOWED");
  const counters = async () => { const row = await db.inventoryItem.findUniqueOrThrow({ where: { id: iphone } }); return [row.stock, row.damagedStock, row.atSupplierStock]; };
  const start = await counters();
  // u6 (bad Luhn, AVAILABLE): damage → repair → damage → supplier → back as a replacement.
  await act(iphone, "DAMAGE", [u6]); assert.equal(await statusOf(u6), "DAMAGED");
  await act(iphone, "REPAIR", [u6]); assert.equal(await statusOf(u6), "AVAILABLE");
  await act(iphone, "DAMAGE", [u6]);
  await act(iphone, "SEND_TO_SUPPLIER", [u6], { supplierName: "Distribuidora Andina" }); assert.equal(await statusOf(u6), "AT_SUPPLIER");
  const newImei = imei();
  await expectCode(act(iphone, "RETURN_FROM_SUPPLIER", [u6], { replacement: { imei1: i1 } }), "IMEI_TAKEN", { imei: i1 });
  const replaced = await act(iphone, "RETURN_FROM_SUPPLIER", [u6], { supplierName: "Distribuidora Andina", replacement: { imei1: newImei } });
  const replacementId = replaced.result.replacement!.id;
  assert.deepEqual([await statusOf(u6), await statusOf(replacementId), replaced.result.replacement!.imei1], ["WRITTEN_OFF", "AVAILABLE", newImei]);
  const lastEvent = await db.inventoryUnitEvent.findFirstOrThrow({ where: { unitId: u6 }, orderBy: { unitVersion: "desc" } });
  assert.deepEqual([lastEvent.action, lastEvent.fromStatus, lastEvent.toStatus, lastEvent.reason], ["REPLACED_BY_SUPPLIER", "AT_SUPPLIER", "WRITTEN_OFF", "Reemplazada por el proveedor"]);
  assert.deepEqual(replaced.result.movements.map(movement => [movement.type, movement.bucket, movement.unitId]), [["TRANSFER", "AT_SUPPLIER", u6], ["TRANSFER", "AVAILABLE", replacementId]]);
  assert.equal(replaced.result.movements[0]!.transferId, replaced.result.movements[1]!.transferId);
  // Write-offs: u4 (returned damaged, own cost 1.950.000) and the replacement (inherits u6's cost: none) → reference cost 2.000.000.
  const ownCost = await act(iphone, "WRITE_OFF", [u4]);
  assert.deepEqual([ownCost.result.loss, await statusOf(u4)], [{ unitCost: "1950000", total: "1950000" }, "WRITTEN_OFF"], "the unit's own cost");
  await act(iphone, "DAMAGE", [replacementId]);
  const refCost = await act(iphone, "WRITE_OFF", [replacementId]);
  assert.deepEqual(refCost.result.loss, { unitCost: "2000000", total: "2000000" }, "without a unit cost: the reference cost");
  // Supplier write-off: c1 of the converted variant (no unit cost; reference cost 500.000).
  const c1Unit = (await db.inventoryUnit.findFirstOrThrow({ where: { imei1: c1 } })).id;
  await v2.bucketAction(ownerA, celularViejo, { ...op(), action: "DAMAGE", quantity: 1, reason: "Golpe", unitIds: [c1Unit] });
  await v2.bucketAction(ownerA, celularViejo, { ...op(), action: "SEND_TO_SUPPLIER", quantity: 1, reason: "Garantía de fábrica", unitIds: [c1Unit] });
  const supplierOff = await v2.bucketAction(ownerA, celularViejo, { ...op(), action: "SUPPLIER_WRITE_OFF", quantity: 1, reason: "El proveedor no respondió", unitIds: [c1Unit] });
  assert.deepEqual([supplierOff.result.loss?.total, await statusOf(c1Unit)], ["500000", "WRITTEN_OFF"]);
  // F2c-8: in Inicio, by phone: u4 already lost its cost when the customer gave it back damaged; the replacement and c1 did not.
  const { readDashboardSummary } = await import("../repositories/dashboard-summary.repository.js");
  assert.equal((await readDashboardSummary(ownerA, 7, { database: db })).period.writeOffLoss, "2500000", "2.000.000 + 500.000, without the 1.950.000 of u4");
  // u6 out and back as its replacement (available ±0), the replacement damaged then written off (available −1), u4 written off (damaged −1).
  assert.deepEqual(await counters(), [start[0]! - 1, start[1]! - 1, start[2]!]);
  passed("Bucket actions by unit: without units UNITS_REQUIRED, a unit in another state UNIT_WRONG_STATE, units on QUANTITY UNITS_NOT_ALLOWED; damage, repair, send, back from the supplier as a replacement (new IMEI AVAILABLE, old one WRITTEN_OFF «Reemplazada por el proveedor», one TRANSFER), write-off at the unit's cost or the reference cost, supplier write-off");

  stage = "STOCK_EQUALS_UNITS";
  assert.deepEqual(await unitMismatches(), [], "every UNIT variant: stock = AVAILABLE, damaged = DAMAGED + IN_REPAIR, at supplier = AT_SUPPLIER");
  assert.deepEqual(await ledgerMismatches(), [], "every counter = its bucket's ledger");
  const [chain] = await db.$queryRaw<{ broken: bigint }[]>`SELECT count(*) AS broken FROM inventory_units u WHERE u.version <> (SELECT count(*) FROM inventory_unit_events e WHERE e."unitId" = u.id)`;
  assert.equal(Number(chain!.broken), 0, "one event per unit version");
  const [orphanMoves] = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM inventory_movements m JOIN inventory_items i ON i.id = m."itemId" JOIN inventory_products p ON p.id = i."productId" WHERE p.kind = 'UNIT' AND m."unitId" IS NULL
    AND NOT EXISTS (SELECT 1 FROM inventory_movements c WHERE c."itemId" = m."itemId" AND c."unitId" IS NULL AND c.reason = 'Conversión a equipos con IMEI' AND c."createdAt" >= m."createdAt")`;
  assert.equal(Number(orphanMoves!.n), 0, "every movement of a UNIT variant names its unit (before a conversion, the QUANTITY history and the conversion's OUT do not)");
  const product = (await v2.getProduct(ownerA, iphoneProduct)).product;
  const newVariant = product.variants.find(variant => variant.id === iphone)!;
  assert.equal(newVariant.stock, newVariant.units!.available); assert.equal(newVariant.damagedStock, newVariant.units!.damaged + newVariant.units!.inRepair);
  const summary = await v2.summary(ownerA);
  const units = await db.inventoryUnit.groupBy({ by: ["status"], where: { ownerId: ownerA }, _count: { _all: true } });
  const count = (status: string) => units.find(row => row.status === status)?._count._all ?? 0;
  assert.deepEqual([summary.units.available, summary.units.reserved, summary.units.sold, summary.units.writtenOff], [count("AVAILABLE"), count("RESERVED"), count("SOLD"), count("WRITTEN_OFF")]);
  observations.unitsOfA = Object.fromEntries(units.map(row => [row.status, row._count._all]));
  passed(`Stock = AVAILABLE units and each bucket = its units and its ledger for every variant; one event per version; the product and the summary count units by status (${JSON.stringify(observations.unitsOfA)})`);

  stage = "LOOKUP";
  const found = await v2.lookupUnit(ownerA, i2);
  assert.deepEqual([found.unit?.id, found.unit?.matchedBy, found.unit?.product.name], [u1, "IMEI", "iPhone 13"]);
  assert.equal((await v2.lookupUnit(ownerA, "F2LXK1")).unit?.matchedBy, "SERIAL");
  assert.equal((await v2.lookupUnit(ownerA, i2.slice(0, 10))).unit, null, "exact match only");
  const quick = await v2.search(ownerA, i3, 20);
  assert.deepEqual([quick.exact?.matchedBy, quick.exact?.variantId, (quick.exact as { unitId?: string })?.unitId], ["IMEI", iphone, u3]);
  const listed = await v2.listUnits(ownerA, iphone, { status: "AVAILABLE", page: 1 });
  assert.equal(listed.units.length, listed.counts.available); assert.ok(listed.units.every(unit => unit.status === "AVAILABLE"));
  const history = await v2.getUnit(ownerA, u3);
  assert.deepEqual(history.unit.events.map(event => event.action), ["RECEIVED", "SALE_RESERVED", "SALE_DELIVERED", "SALE_RETURN_RESELLABLE", "SALE_SOLD"]);
  const phones = (await v2.listProducts(ownerA, { q: "", status: "active", page: 1, kind: "UNIT" } as never)).products;
  assert.ok(phones.length >= 2 && phones.every(row => row.kind === "UNIT"), "I-5b: the «Celulares» filter");
  const pos = (await listInventory(ownerA, 1, "IP13-128-N", db)).items as { kind?: string }[];
  assert.deepEqual(pos.map(row => row.kind), ["UNIT"], "I-5b: Vender learns the kind from GET /inventory/items");
  passed("Lookup: exact IMEI (either slot) or serial with its product and variant, a partial IMEI finds nothing, the quick search goes to the unit; the unit list filters by status; the unit's history in order");

  stage = "IDEMPOTENT";
  const retry = { ...op(), units: [{ imei1: imei() }] };
  const first = await v2.receiveUnits(ownerA, iphoneUsed, retry);
  const unitsCount = await db.inventoryUnit.count({ where: { ownerId: ownerA } });
  const again = await v2.receiveUnits(ownerA, iphoneUsed, { ...retry, requestId: randomUUID() });
  assert.deepEqual([first.idempotent, again.idempotent, await db.inventoryUnit.count({ where: { ownerId: ownerA } })], [false, true, unitsCount]);
  await expectCode(v2.receiveUnits(ownerA, iphoneUsed, { ...retry, units: [{ imei1: imei() }] }), "IDEMPOTENCY_CONFLICT");
  const damageRetry = { ...op(), action: "DAMAGE" as const, quantity: 1, reason: "Caída", unitIds: [u5] };
  await expectCode(v2.bucketAction(ownerA, iphone, damageRetry), "UNIT_WRONG_STATE");
  assert.equal(confirmSaleSchema.safeParse({ ...op(), expectedVersion: 1, units: [{ inventoryItemId: iphone, unitIds: [u5, u5] }] }).success, true, "repeated ids are caught by the service");
  await expectCode(sales.confirm(ownerA, (await draft(ownerA, [{ inventoryItemId: iphoneUsed, quantity: 2 }])).id, { ...op(), expectedVersion: 2, payments: [], units: [{ inventoryItemId: iphoneUsed, unitIds: [usedUnit, usedUnit] }] }), "UNIT_REPEATED");
  passed("Retries: receiving with the same operationId and a new requestId replays without new units; another body is IDEMPOTENCY_CONFLICT; a unit twice in one sale is UNIT_REPEATED");

  stage = "ISOLATION";
  await expectCode(v2.receiveUnits(ownerB, iphone, { ...op(), units: [{ imei1: imei() }] }), "VARIANT_NOT_FOUND");
  await expectCode(v2.listUnits(ownerB, iphone, { page: 1 }), "VARIANT_NOT_FOUND");
  await expectCode(v2.getUnit(ownerB, u1), "UNIT_NOT_FOUND");
  assert.equal((await v2.lookupUnit(ownerB, i1)).unit, null, "another account's IMEI is never revealed");
  assert.equal((await v2.search(ownerB, i1, 20)).exact, null);
  const phoneB = await v2.createProduct(ownerB, { ...op(), name: "Teléfono de B", kind: "UNIT", variant: { sku: "TB-1", attributes: [], condition: "REFURBISHED", minimumStock: 0, price: "900000" } });
  assert.equal(phoneB.result.product.variants[0]!.warrantyDays, 30, "refurbished: 30 days");
  const sameImei = await v2.receiveUnits(ownerB, phoneB.result.variantId, { ...op(), units: [{ imei1: i1 }] });
  assert.equal(sameImei.result.units[0]!.imei1, i1, "IMEI unique per owner: B can register the same IMEI without learning of A's");
  const saleB = await draft(ownerB, [{ inventoryItemId: phoneB.result.variantId, quantity: 1 }]);
  await expectCode(sales.confirm(ownerB, saleB.id, { ...op(), expectedVersion: saleB.version, payments: [], units: [{ inventoryItemId: phoneB.result.variantId, unitIds: [u1] }] }), "UNIT_NOT_FOUND", { unitIds: [u1] });
  await expectCode(v2.bucketAction(ownerB, iphone, { ...op(), action: "DAMAGE", quantity: 1, reason: "Ajeno", unitIds: [u3] }), "VARIANT_NOT_FOUND");
  assert.equal((await v2.summary(ownerB)).units.available, 1);
  passed("Isolation: B cannot receive into, list, read, look up or act on A's units; the same IMEI in B's account is accepted and reveals nothing; B's sale cannot take A's unit; each summary counts its own units");
}

main().then(() => { console.log(JSON.stringify({ success: true, checks: results, observations, productionAccess: false }, null, 2)); })
  .catch(error => { process.exitCode = 1; console.log(JSON.stringify({ success: false, stage, error: error instanceof Error ? error.message.slice(0, 1500) : "UNKNOWN", checks: results }, null, 2)); })
  .finally(async () => {
    try { if (database && schemaCreated) await database.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`); } catch { /* reported by the run */ }
    await database?.$disconnect();
    if (folder) await rm(folder, { recursive: true, force: true });
  });
