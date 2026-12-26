import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { Prisma, PrismaClient } from "@prisma/client";
import { createInventory, inventoryHistory, listInventory, moveInventory } from "../repositories/inventory.repository";
import { InventoryV2Error, makeInventoryV2Repository } from "../repositories/inventory-v2.repository";
import { makeSaleService } from "../services/sale.service";

// Rehearsal of Inventario v2 I-4 (migration 20261202100000_inventory_damaged_buckets, docs/inventory-v2-contract.md 3.6 and 4) on a
// local throwaway PostgreSQL: every earlier migration, data of the published API written with SQL (two owners, and 10,000 items
// with 100,000 movements of a third one), the migration timed, then every bucket transition, an insufficient origin bucket, losses
// with and without cost, a damaged sale return, the sum of the ledger per bucket, idempotent retries, an INSERT of the published API,
// the CHECKs and the isolation between accounts. Never production.
// Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-inventory-damaged-postgres.js
const moduleRequire = createRequire(__filename);
const runId = randomUUID().replaceAll("-", "");
const schema = `inventory_damaged_${runId}`;
const MIGRATION = "20261202100000_inventory_damaged_buckets";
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
async function rejects(work: () => Promise<unknown>, pattern: RegExp, label: string) {
  try { await work(); } catch (error) { assert.match(message(error), pattern, `${label}: ${message(error).split("\n").pop()?.slice(0, 200)}`); return; }
  assert.fail(`${label}: expected ${pattern}`);
}
async function expectCode(work: Promise<unknown>, code: string, details?: Record<string, unknown>) {
  try { await work; } catch (error) {
    assert.ok(error instanceof InventoryV2Error, `${code}: got ${message(error).slice(0, 300)}`);
    assert.equal(error.code, code);
    if (details) assert.deepEqual(error.details, details);
    return;
  }
  assert.fail(`expected ${code}`);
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
  folder = await mkdtemp(path.join(tmpdir(), "inventory-damaged-"));
  await writeFile(path.join(folder, "schema.prisma"), await readFile("prisma/schema.prisma"));
  const root = path.resolve("prisma/migrations");
  const names = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  // Migrations after I-4 (I-5a…) are applied once I-4 is timed, before comparing with schema.prisma.
  const index = names.indexOf(MIGRATION);
  assert.ok(index > 0, "I-4 migration present");
  const later = names.slice(index + 1);
  await cp(path.join(root, "migration_lock.toml"), path.join(folder, "migrations", "migration_lock.toml"));
  for (const name of names.slice(0, index)) await cp(path.join(root, name), path.join(folder, "migrations", name), { recursive: true });
  const cli = (...args: string[]) => spawnSync(process.execPath, [moduleRequire.resolve("prisma/build/index.js"), ...args, ...(args[1] === "diff" ? [] : ["--schema", path.join(folder!, "schema.prisma")])],
    { cwd: folder, env: { ...process.env, DATABASE_URL: target.toString() }, encoding: "utf8", timeout: 300000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
  const deploy = () => { const result = cli("migrate", "deploy"); assert.equal(result.status, 0, `MIGRATION_DEPLOY_FAILED ${`${result.stdout}${result.stderr}`.match(/\bP\d{4}\b/)?.[0] ?? ""}`); };
  deploy();
  passed(`${index} earlier migrations applied`);

  // ---- Data of the published API, with SQL in the old schema (the current client names the new columns) ----
  stage = "OLD_SCHEMA_DATA";
  const ownerA = randomUUID(), ownerB = randomUUID(), ownerC = randomUUID();
  for (const id of [ownerA, ownerB, ownerC]) await db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${id}, ${`${id}@example.invalid`}, now())`;
  /** An item with `stock` units loaded by one IN movement, and terms when it has a price, as the published API leaves them. */
  const item = async (owner: string, name: string, sku: string, stock: number, cost: bigint | null, price = 25000n) => {
    const id = randomUUID();
    await db.$executeRaw`INSERT INTO inventory_items (id, "userId", name, sku, stock, "minimumStock", "updatedAt") VALUES (${id}, ${owner}, ${name}, ${sku}, ${stock}, 1, now())`;
    if (stock) await db.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", reason, "actorUserId", origin)
      VALUES (${randomUUID()}, ${id}, ${randomUUID()}, 'IN', ${stock}, 0, ${stock}, 'Carga inicial', ${owner}, 'MANUAL')`;
    if (cost !== null || price) await db.$executeRaw`INSERT INTO item_commercial_terms ("itemId", "userId", "unitSalePrice", "referenceUnitCost", "updatedAt") VALUES (${id}, ${owner}, ${price}, ${cost}, now())`;
    return id;
  };
  const forro = await item(ownerA, "Forro iPhone 13 Pro", "FIP13P", 10, 12000n);
  const vidrio = await item(ownerA, "Vidrio sin costo", "VID-0", 4, null);
  const cable = await item(ownerA, "Cable USB-C", "CAB-C", 5, 8000n);
  const forroB = await item(ownerB, "Forro de B", "FIP13P", 6, 9000n);
  // 10,000 items of a third owner with 10 movements each (100,000), consistent: stock = sum of the ledger.
  await db.$executeRawUnsafe(`INSERT INTO inventory_items (id, "userId", name, sku, stock, "minimumStock", "updatedAt")
    SELECT 'c-' || g, '${ownerC}', 'Artículo ' || g, 'C-' || g, 10, 0, now() FROM generate_series(1, 10000) g`);
  await db.$executeRawUnsafe(`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", reason, "actorUserId", origin, "createdAt")
    SELECT 'm-' || g || '-' || k, 'c-' || g, 'k-' || g || '-' || k, 'IN', 1, k, k + 1, 'Carga', '${ownerC}', 'MANUAL', now() + k * interval '1 millisecond'
      FROM generate_series(1, 10000) g, generate_series(0, 9) k`);
  const [loaded] = await db.$queryRaw<{ items: bigint; movements: bigint }[]>`SELECT (SELECT count(*) FROM inventory_items) AS items, (SELECT count(*) FROM inventory_movements) AS movements`;
  observations.beforeMigration = { items: Number(loaded!.items), movements: Number(loaded!.movements) };
  passed(`Old-schema data: ${loaded!.items} items and ${loaded!.movements} movements (10,000 and 100,000 of a third owner)`);

  // ---- The read-only preflight of the runbook (docs/sql/verify-inventory-damaged-preflight.sql), exactly as the owner pastes it ----
  const preflightText = await readFile(path.resolve("../docs/sql/verify-inventory-damaged-preflight.sql"), "utf8");
  /** The SELECTs of the file, in order; `after` also runs 5b (commented in the file). */
  const preflight = async (after: boolean) => {
    // 5b: the commented lines between its heading and query 6, uncommented as the runbook asks (its explanation lines start with «-- (»).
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
  assert.deepEqual(pre[2]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261201100000_inventory_v2_base", true, false]]);
  assert.equal(Number(pre[3]![0]!.incompatibles), 0); assert.equal(pre[4]!.length, 0, "5: stock = ledger");
  assert.equal(pre[6]!.length >= 0, true);
  passed("Preflight SQL before: 0 objects, 0 columns, I-1 applied without I-4, 0 incompatible rows, stock = ledger");

  // ---- The migration ----
  stage = "MIGRATION";
  await cp(path.join(root, MIGRATION), path.join(folder, "migrations", MIGRATION), { recursive: true });
  const started = process.hrtime.bigint();
  deploy();
  observations.migrationMs = Number((process.hrtime.bigint() - started) / 1_000_000n);
  for (const name of later) await cp(path.join(root, name), path.join(folder, "migrations", name), { recursive: true });
  if (later.length) deploy();
  observations.laterMigrations = later;
  const drift = cli("migrate", "diff", "--from-url", target.toString(), "--to-schema-datamodel", path.join(folder, "schema.prisma"), "--script", "--exit-code");
  assert.equal(drift.status, 0, `schema.prisma and the migrated database differ:\n${drift.stdout}${drift.stderr}`.slice(0, 4000));
  const constraints = await db.$queryRaw<{ name: string }[]>`SELECT conname AS name FROM pg_constraint WHERE conrelid = 'inventory_movements'::regclass AND contype = 'c' ORDER BY conname`;
  observations.movementChecks = constraints.map(row => row.name);
  passed(`Migration over ${loaded!.items} items and ${loaded!.movements} movements in ${observations.migrationMs} ms (prisma migrate deploy, process included); no drift`);

  /** Counters against the ledger, per bucket, for every item. */
  const ledgerMismatches = async () => db.$queryRaw<{ id: string }[]>`
    SELECT i.id FROM inventory_items i LEFT JOIN (
      SELECT "itemId", sum(delta) FILTER (WHERE bucket = 'AVAILABLE') AS a, sum(delta) FILTER (WHERE bucket = 'DAMAGED') AS d, sum(delta) FILTER (WHERE bucket = 'AT_SUPPLIER') AS s
        FROM inventory_movements GROUP BY "itemId") l ON l."itemId" = i.id
     WHERE i.stock <> coalesce(l.a, 0) OR i."damagedStock" <> coalesce(l.d, 0) OR i."atSupplierStock" <> coalesce(l.s, 0)`;

  stage = "PREFLIGHT_AFTER";
  const post = await preflight(true);
  assert.equal(post.length, 9, "seven queries plus 5b (two)");
  assert.deepEqual(post[0]!.map(row => row.clase), ["constraint", "constraint", "constraint", "constraint", "constraint", "function", "index", "trigger", "type"], "1: 9 objects");
  assert.equal(post[1]!.length, 8, "2: 8 columns");
  assert.deepEqual(post[2]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261201100000_inventory_v2_base", true, false], [MIGRATION, true, false]]);
  assert.equal(Number(post[3]![0]!.incompatibles), 0); assert.equal(post[4]!.length, 0); assert.equal(post[5]!.length, 0, "5b: every bucket balances");
  assert.equal(Number(post[6]![0]!.en_otro_cubo), 0);
  assert.deepEqual(post[7], pre[5], "6: same volume");
  passed("Preflight SQL after: 9 objects, 8 columns, I-1 and I-4 applied, 0 incompatible rows, stock = ledger and 5b (per bucket) 0 rows, same volume");

  stage = "BACKFILL";
  const [after] = await db.$queryRaw<{ notAvailable: bigint; counters: bigint; versions: bigint }[]>`
    SELECT (SELECT count(*) FROM inventory_movements WHERE bucket <> 'AVAILABLE' OR "transferId" IS NOT NULL OR "lossTotal" IS NOT NULL) AS "notAvailable",
           (SELECT count(*) FROM inventory_items WHERE "damagedStock" <> 0 OR "atSupplierStock" <> 0) AS counters,
           (SELECT count(*) FROM inventory_items WHERE "stockVersion" <> 1) AS versions`;
  assert.deepEqual([after!.notAvailable, after!.counters, after!.versions].map(Number), [0, 0, 0], "existing rows: AVAILABLE, counters 0, versions untouched");
  assert.deepEqual(await ledgerMismatches(), [], "every counter equals its ledger");
  passed("Existing rows: every movement AVAILABLE without transfer or loss, counters at 0, stockVersion untouched; counters = ledger per bucket");

  // ---- The published API with the new schema ----
  stage = "PUBLISHED_API";
  // The INSERT the published API sends (its client knows none of the new columns).
  await db.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", reason, delta, "actorUserId", origin, "createdAt")
    VALUES (${randomUUID()}, ${cable}, ${randomUUID()}, 'OUT', 1, 5, 4, 'Venta de mostrador', -1, ${ownerA}, 'MANUAL', now())`;
  await db.$executeRaw`UPDATE inventory_items SET stock = 4, "stockVersion" = "stockVersion" + 1 WHERE id = ${cable}`;
  await moveInventory(ownerA, cable, { key: randomUUID(), type: "ADJUSTMENT", quantity: 5, reason: "Conteo" }, db);
  const fresh = await createInventory(ownerA, { id: randomUUID(), name: "Del frontend publicado", sku: "OLD-1", minimumStock: 0 }, db);
  const [cableNow] = await db.$queryRaw<{ stock: number; bucket: string }[]>`SELECT i.stock, m.bucket::text AS bucket FROM inventory_items i JOIN inventory_movements m ON m."itemId" = i.id WHERE i.id = ${cable} ORDER BY m."createdAt" DESC LIMIT 1`;
  assert.deepEqual([cableNow!.stock, cableNow!.bucket], [5, "AVAILABLE"]);
  assert.ok(fresh.id && (await listInventory(ownerA, 1, "", db)).items.length === 4);
  passed("Published API: its raw INSERT (no bucket), the published movement and creation code still pass and land in AVAILABLE");

  stage = "CHECKS";
  const raw = (sql: Prisma.Sql) => db.$executeRaw(sql);
  const row = (extra: Prisma.Sql) => Prisma.sql`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", reason, "actorUserId", origin, bucket, "transferId", "lossUnitCost", "lossTotal", "supplierName", "saleMovementRole") ${extra}`;
  await rejects(() => raw(row(Prisma.sql`VALUES (${randomUUID()}, ${cable}, ${randomUUID()}, 'ADJUSTMENT', 1, 0, 1, 'Conteo', ${ownerA}, 'MANUAL', 'DAMAGED', NULL, NULL, NULL, NULL, NULL)`)), /balance_check|bucket_check/, "a count only in AVAILABLE");
  await rejects(() => raw(row(Prisma.sql`VALUES (${randomUUID()}, ${cable}, ${randomUUID()}, 'TRANSFER', 1, 5, 4, 'Sin pareja', ${ownerA}, 'MANUAL', 'AVAILABLE', ${randomUUID()}, NULL, NULL, NULL, NULL)`)), /INVENTORY_TRANSFER_UNPAIRED/, "a transfer needs its pair");
  await rejects(() => raw(row(Prisma.sql`VALUES (${randomUUID()}, ${cable}, ${randomUUID()}, 'TRANSFER', 1, 5, 4, 'Sin id', ${ownerA}, 'MANUAL', 'AVAILABLE', NULL, NULL, NULL, NULL, NULL)`)), /balance_check/, "a transfer needs a transferId");
  await rejects(() => raw(row(Prisma.sql`VALUES (${randomUUID()}, ${cable}, ${randomUUID()}, 'IN', 1, 5, 6, 'Pérdida', ${ownerA}, 'MANUAL', 'AVAILABLE', NULL, 10, 10, NULL, NULL)`)), /loss_check/, "a loss only on a write-off");
  await rejects(() => raw(row(Prisma.sql`VALUES (${randomUUID()}, ${cable}, ${randomUUID()}, 'OUT', 2, 2, 0, 'Baja', ${ownerA}, 'MANUAL', 'DAMAGED', NULL, 10, 30, NULL, NULL)`)), /loss_check/, "total = unit cost × quantity");
  await rejects(() => raw(row(Prisma.sql`VALUES (${randomUUID()}, ${cable}, ${randomUUID()}, 'IN', 1, 5, 6, 'Proveedor', ${ownerA}, 'MANUAL', 'AVAILABLE', NULL, NULL, NULL, 'X', NULL)`)), /supplier_check/, "supplier only at the supplier");
  await rejects(() => raw(row(Prisma.sql`VALUES (${randomUUID()}, ${cable}, ${randomUUID()}, 'IN', 1, 0, 1, 'Entrada', ${ownerA}, 'MANUAL', 'DAMAGED', NULL, NULL, NULL, NULL, NULL)`)), /bucket_check/, "only a damaged sale return enters DAMAGED with IN");
  await rejects(() => db.$executeRaw`UPDATE inventory_items SET "damagedStock" = -1 WHERE id = ${cable}`, /buckets_check/, "counters never negative");
  await rejects(() => db.$executeRaw`UPDATE inventory_movements SET bucket = 'DAMAGED' WHERE "itemId" = ${cable}`, /INVENTORY_LEDGER_IMMUTABLE/, "the ledger stays immutable");
  passed("CHECKs: a count only in AVAILABLE, a TRANSFER needs its transferId and its pair (deferred trigger), a loss only on a write-off with total = cost × quantity, supplier only at the supplier, a manual IN never enters DAMAGED, counters never negative, the ledger immutable");

  // ---- Transitions (API I-4) ----
  stage = "TRANSITIONS";
  const v2 = makeInventoryV2Repository(db);
  const counters = async (id: string) => db.inventoryItem.findUniqueOrThrow({ where: { id }, select: { stock: true, damagedStock: true, atSupplierStock: true, stockVersion: true } });
  const act = (owner: string, id: string, action: string, quantity: number, extra: Record<string, unknown> = {}) =>
    v2.bucketAction(owner, id, { ...op(), action: action as never, quantity, reason: "Motivo de prueba", ...extra });
  let version = (await counters(forro)).stockVersion;
  const steps: [string, number, [number, number, number], Record<string, unknown>?][] = [
    ["DAMAGE", 3, [7, 3, 0]], ["REPAIR", 1, [8, 2, 0]], ["SEND_TO_SUPPLIER", 2, [8, 0, 2], { supplierName: "Distribuidora Andina", supplierNote: "Guía 4521" }],
    ["RETURN_FROM_SUPPLIER", 1, [9, 0, 1]], ["SUPPLIER_WRITE_OFF", 1, [9, 0, 0], { supplierName: "Distribuidora Andina" }], ["DAMAGE", 2, [7, 2, 0]], ["WRITE_OFF", 2, [7, 0, 0]],
  ];
  const losses: (string | null)[] = [];
  for (const [action, quantity, expected, extra] of steps) {
    const reply = await act(ownerA, forro, action, quantity, extra);
    const now = await counters(forro);
    assert.deepEqual([now.stock, now.damagedStock, now.atSupplierStock], expected, action);
    assert.equal(now.stockVersion, version + 1, `${action}: stockVersion follows the buckets`); version = now.stockVersion;
    const rows = reply.result.movements;
    if (action.endsWith("WRITE_OFF")) { assert.deepEqual(rows.map(r => [r.type, r.bucket, r.transferId]), [["OUT", action === "WRITE_OFF" ? "DAMAGED" : "AT_SUPPLIER", null]]); losses.push(reply.result.loss?.total ?? null); }
    else { assert.equal(rows.length, 2); assert.equal(rows[0]!.transferId, rows[1]!.transferId); assert.ok(rows[0]!.resultingStock < rows[0]!.previousStock && rows[1]!.resultingStock > rows[1]!.previousStock); }
  }
  assert.deepEqual(losses, ["12000", "24000"], "the reference cost copied: 1 × 12.000 and 2 × 12.000");
  const supplierRows = await db.inventoryMovement.findMany({ where: { itemId: forro, bucket: "AT_SUPPLIER" }, orderBy: { createdAt: "asc" } });
  // Send (with name and note), back from the supplier (none given) and the supplier write-off (name): the text is copied as sent.
  assert.deepEqual(supplierRows.map(r => [r.type, r.supplierName, r.supplierNote]), [["TRANSFER", "Distribuidora Andina", "Guía 4521"], ["TRANSFER", null, null], ["OUT", "Distribuidora Andina", null]]);
  assert.deepEqual((await v2.getProduct(ownerA, forro)).product.variants.map(v => [v.stock, v.damagedStock, v.atSupplierStock]), [[7, 0, 0]], "the detail brings the three buckets");
  passed("Transitions: damage, repair, send to the supplier (with its name and note), back from the supplier, supplier write-off and write-off; two rows per transfer with one transferId, one OUT per write-off, stockVersion +1 each, loss = reference cost × quantity");

  stage = "INSUFFICIENT_AND_COST";
  const before = await counters(forro), movementsBefore = await db.inventoryMovement.count({ where: { itemId: forro } });
  await expectCode(act(ownerA, forro, "WRITE_OFF", 1), "INSUFFICIENT_BUCKET_STOCK", { bucket: "DAMAGED", available: 0 });
  await expectCode(act(ownerA, forro, "DAMAGE", 8), "INSUFFICIENT_BUCKET_STOCK", { bucket: "AVAILABLE", available: 7 });
  assert.deepEqual(await counters(forro), before); assert.equal(await db.inventoryMovement.count({ where: { itemId: forro } }), movementsBefore, "nothing written");
  await act(ownerA, vidrio, "DAMAGE", 1);
  const noCost = await act(ownerA, vidrio, "WRITE_OFF", 1);
  assert.deepEqual([noCost.result.loss, noCost.result.writeOffWithoutCost], [null, true]);
  const [vidrioRow] = await db.$queryRaw<{ unit: bigint | null; total: bigint | null }[]>`SELECT "lossUnitCost" AS unit, "lossTotal" AS total FROM inventory_movements WHERE "itemId" = ${vidrio} AND type = 'OUT'`;
  assert.deepEqual([vidrioRow!.unit, vidrioRow!.total], [null, null]);
  passed("An origin bucket without enough units: INSUFFICIENT_BUCKET_STOCK with the bucket and what it holds, nothing written; a write-off without a reference cost has no loss («baja sin costo»)");

  stage = "DAMAGED_SALE_RETURN";
  const sales = makeSaleService(db);
  const created = await sales.create(ownerA, { ...op() }) as unknown as { id: string; version: number };
  const draft = await sales.updateDraft(ownerA, created.id, { operationId: randomUUID(), expectedVersion: created.version, lines: [{ inventoryItemId: cable, quantity: 3, unitDiscount: "0" }] }) as unknown as { id: string; version: number };
  const sold = JSON.parse(JSON.stringify(await sales.confirm(ownerA, draft.id, { ...op(), expectedVersion: draft.version, deliverImmediately: true, payments: [{ method: "CASH", amount: "75000" }] }),
    (_k, v) => typeof v === "bigint" ? v.toString() : v)) as { id: string; version: number; status: string; lines: { id: string }[] };
  assert.equal(sold.status, "DELIVERED");
  const cableBefore = await counters(cable);
  const returned = await sales.returnSale(ownerA, sold.id, { ...op(), expectedVersion: sold.version, reason: "Llegó con el conector roto", refundNow: false,
    lines: [{ saleLineId: sold.lines[0]!.id, receivedQuantity: 3, resellableQuantity: 1, damagedQuantity: 2 }] } as never) as unknown as { status: string };
  assert.equal(returned.status, "RETURNED");
  const cableAfter = await counters(cable);
  assert.deepEqual([cableAfter.stock - cableBefore.stock, cableAfter.damagedStock - cableBefore.damagedStock], [1, 2], "1 resellable to AVAILABLE, 2 damaged to DAMAGED");
  const damagedRow = await db.inventoryMovement.findFirstOrThrow({ where: { itemId: cable, saleMovementRole: "SALE_RETURN_DAMAGED" } });
  assert.deepEqual([damagedRow.bucket, damagedRow.type, damagedRow.quantity, damagedRow.origin, damagedRow.saleId], ["DAMAGED", "IN", 2, "SALE", sold.id]);
  passed("Damaged sale return: the 2 damaged units enter the damaged bucket (IN, SALE_RETURN_DAMAGED, origin SALE) and the resellable one the available bucket, in the same return");

  stage = "IDEMPOTENT";
  const retryInput = { ...op(), action: "DAMAGE" as const, quantity: 1, reason: "Caída en vitrina" };
  const first = await v2.bucketAction(ownerA, cable, retryInput);
  const moves = await db.inventoryMovement.count({ where: { itemId: cable } });
  const again = await v2.bucketAction(ownerA, cable, { ...retryInput, requestId: randomUUID() });
  assert.deepEqual([first.idempotent, again.idempotent], [false, true]);
  assert.equal(await db.inventoryMovement.count({ where: { itemId: cable } }), moves, "a retry moves nothing");
  await expectCode(v2.bucketAction(ownerA, cable, { ...retryInput, quantity: 2 }), "IDEMPOTENCY_CONFLICT");
  passed("Retries: the same operationId with a new requestId replays the receipt without moving stock; another body is IDEMPOTENCY_CONFLICT");

  stage = "READS";
  const summary = await v2.summary(ownerA);
  const cableTerms = 8000n;
  const cableDamaged = (await counters(cable)).damagedStock;
  assert.deepEqual([summary.damagedUnits, summary.damagedValueAtCost, summary.atSupplierUnits], [cableDamaged, (cableTerms * BigInt(cableDamaged)).toString(), 0]);
  assert.deepEqual([summary.lossesThisMonth, summary.writeOffsThisMonth, summary.writeOffsWithoutCostThisMonth], ["36000", 3, 1]);
  // The published history route answers with res.json: the loss must already be a string (BigInt does not serialize).
  const history = JSON.parse(JSON.stringify(await inventoryHistory(ownerA, forro, 1, db))) as { movements: { type: string; bucket: string; lossTotal: string | null }[] };
  assert.deepEqual(history.movements.filter(m => m.type === "OUT" && m.bucket !== "AVAILABLE").map(m => m.lossTotal), ["24000", "12000"]);
  const damagedList = (await v2.listProducts(ownerA, { q: "", status: "active", page: 1, damaged: true } as never)).products.map(p => p.name);
  assert.deepEqual(damagedList, ["Cable USB-C"], "the «Averiados» filter");
  const cableVersion = (await v2.getProduct(ownerA, cable)).product.version, cableStock = (await counters(cable)).stock;
  await expectCode(v2.archiveProduct(ownerA, cable, { ...op(), expectedVersion: cableVersion }), "PRODUCT_HAS_STOCK", { stock: cableStock, damagedStock: cableDamaged, atSupplierStock: 0 });
  passed(`Reads: summary with ${cableDamaged} damaged units and their value at cost, losses of the month $ 36.000 in 3 write-offs (1 without cost); the «Averiados» filter; archiving needs every bucket at 0`);

  stage = "PROFIT_OF_INICIO";
  // F2c-8: Inicio subtracts the write-offs of the day, and not twice what a customer gave back damaged (2 cables; a third one fell in the shop).
  {
    const { readDashboardSummary } = await import("../repositories/dashboard-summary.repository.js");
    const profit = async (who = ownerA) => { const { period, month } = await readDashboardSummary(who, 7, { database: db }); assert.equal(month.costOfSales, period.costOfSales, "everything happened today"); return [period.writeOffLoss, period.costOfSales, period.netProfit].map(BigInt); };
    const before = await profit(); assert.equal(before[0], 36000n, "the same $ 36.000 of «Pérdidas del mes»");
    assert.equal(cableDamaged, 3);
    const change = async () => { const now = await profit(); return now.map((value, i) => String(value - before[i]!)); };
    await act(ownerA, cable, "WRITE_OFF", 2); assert.deepEqual(await change(), ["0", "0", "0"], "the two given back lost their cost with the return");
    await act(ownerA, cable, "WRITE_OFF", 1); assert.deepEqual(await change(), ["8000", "8000", "-8000"], "the one that fell in the shop");
    await act(ownerA, cable, "DAMAGE", 1); assert.deepEqual(await change(), ["8000", "8000", "-8000"], "to mark as damaged is not a loss");
    await act(ownerA, cable, "REPAIR", 1);
    assert.equal((await v2.summary(ownerA)).lossesThisMonth, "60000", "«Pérdidas del mes» of Inventario still tells every write-off at cost");
    assert.equal((await profit(ownerB))[0], 0n);
  }
  passed("F2c-8: Inicio subtracts a write-off from the profit of the day; what a customer gave back damaged only once; marking as damaged or repairing changes nothing; isolated");

  stage = "LEDGER_PER_BUCKET";
  assert.deepEqual(await ledgerMismatches(), [], "stock, damagedStock and atSupplierStock = sum of the ledger of their bucket, for every item");
  const [pairs] = await db.$queryRaw<{ unpaired: bigint }[]>`SELECT count(*) AS unpaired FROM (SELECT "transferId" FROM inventory_movements WHERE "transferId" IS NOT NULL GROUP BY "transferId" HAVING count(*) <> 2) x`;
  assert.equal(Number(pairs!.unpaired), 0);
  passed("Ledger per bucket: for the 10,000+ items, each counter equals the sum of its bucket's movements; every transfer has its two rows");

  stage = "ISOLATION";
  await expectCode(act(ownerB, forro, "DAMAGE", 1), "VARIANT_NOT_FOUND");
  await act(ownerB, forroB, "DAMAGE", 2);
  assert.equal((await v2.summary(ownerB)).damagedUnits, 2);
  assert.equal((await v2.summary(ownerA)).damagedUnits, 0, "B's damaged units never count for A");
  assert.deepEqual((await v2.listProducts(ownerB, { q: "", status: "active", page: 1, damaged: true } as never)).products.map(p => p.name), ["Forro de B"]);
  passed("Isolation: B never moves A's buckets; each summary and «Averiados» list only counts its own account");
}

main().then(() => { console.log(JSON.stringify({ success: true, checks: results, observations, productionAccess: false }, null, 2)); })
  .catch(error => { process.exitCode = 1; console.log(JSON.stringify({ success: false, stage, error: error instanceof Error ? error.message.slice(0, 1500) : "UNKNOWN", checks: results }, null, 2)); })
  .finally(async () => {
    try { if (database && schemaCreated) await database.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`); } catch { /* reported by the run */ }
    await database?.$disconnect();
    if (folder) await rm(folder, { recursive: true, force: true });
  });
