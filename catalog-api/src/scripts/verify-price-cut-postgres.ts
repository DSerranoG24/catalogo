import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { once } from "node:events";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import express from "express";
import { PrismaClient } from "@prisma/client";
import { moveInventory } from "../repositories/inventory.repository";
import { makeInventoryV2Repository } from "../repositories/inventory-v2.repository";
import { makeSaleService } from "../services/sale.service";
import { makeSalesRouter } from "../routes/sales.routes";

// Rehearsal of Ventas V-1 (migration 20261206100000_sale_line_discount_reason, docs/sales-contract.md 15) on a local throwaway
// PostgreSQL: every earlier migration, data of the published API with SQL (20,000 sale lines of a third owner, some with a discount
// and no reason), the runbook's preflight before and after, the migration timed and no drift; then a final price turned into the
// cut with its reason copied on the line, the reason required, a price above the list price refused, the below-cost warning, services
// as in I-7, the database rules, the published API's INSERT and its discount without a reason, the idempotent retry and the isolation
// between accounts. Never production.
// Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-price-cut-postgres.js
const moduleRequire = createRequire(__filename);
const runId = randomUUID().replaceAll("-", "");
const schema = `price_cut_${runId}`;
const MIGRATION = "20261206100000_sale_line_discount_reason";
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
type Line = { id: string; inventoryItemId: string; unitPrice: string; unitDiscount: string; lineTotal: string; unitCost: string | null; listPrice: string | null; discountReason: string | null; discountReasonCode: string | null };
type Draft = { id: string; version: number; status: string; subtotal: string; discountTotal: string; total: string; lines: Line[]; warnings: { code: string; saleLineId: string; inventoryItemId: string; unitCost: string; finalUnitPrice: string }[] };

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
  folder = await mkdtemp(path.join(tmpdir(), "price-cut-"));
  await writeFile(path.join(folder, "schema.prisma"), await readFile("prisma/schema.prisma"));
  const root = path.resolve("prisma/migrations");
  const names = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const index = names.indexOf(MIGRATION);
  assert.ok(index > 0, "V-1 migration present");
  const later = names.slice(index + 1);
  await cp(path.join(root, "migration_lock.toml"), path.join(folder, "migrations", "migration_lock.toml"));
  for (const name of names.slice(0, index)) await cp(path.join(root, name), path.join(folder, "migrations", name), { recursive: true });
  const cli = (...args: string[]) => spawnSync(process.execPath, [moduleRequire.resolve("prisma/build/index.js"), ...args, ...(args[1] === "diff" ? [] : ["--schema", path.join(folder!, "schema.prisma")])],
    { cwd: folder, env: { ...process.env, DATABASE_URL: target.toString() }, encoding: "utf8", timeout: 300000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
  const deploy = () => { const result = cli("migrate", "deploy"); assert.equal(result.status, 0, `MIGRATION_DEPLOY_FAILED ${`${result.stdout}${result.stderr}`.match(/\bP\d{4}\b/)?.[0] ?? ""}`); };
  deploy();
  passed(`${index} earlier migrations applied (I-7 included)`);

  stage = "OLD_SCHEMA_DATA";
  const ownerA = randomUUID(), ownerB = randomUUID(), ownerC = randomUUID();
  for (const id of [ownerA, ownerB, ownerC]) await db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${id}, ${`${id}@example.invalid`}, now())`;
  // 1,000 items and 20,000 one-line drafts of a third owner, as the published API writes them; every fifth line has a discount (no reason).
  await db.$executeRawUnsafe(`INSERT INTO inventory_items (id, "userId", name, sku, stock, "minimumStock", "updatedAt")
    SELECT 'c-' || g, '${ownerC}', 'Artículo ' || g, 'C-' || g, 10, 0, now() FROM generate_series(1, 1000) g`);
  await db.$executeRawUnsafe(`INSERT INTO "Sale" (id, "userId", status, version, subtotal, "discountTotal", total, "updatedAt")
    SELECT 's-' || g, '${ownerC}', 'DRAFT', 2, 10000, CASE WHEN g % 5 = 0 THEN 1000 ELSE 0 END, CASE WHEN g % 5 = 0 THEN 9000 ELSE 10000 END, now() FROM generate_series(1, 20000) g`);
  await db.$executeRawUnsafe(`INSERT INTO "SaleLine" (id, "saleId", "inventoryItemId", quantity, "itemName", sku, "unitPrice", "unitDiscount", "lineTotal", "commercialTermsVersion")
    SELECT 'l-' || g, 's-' || g, 'c-' || (1 + g % 1000), 1, 'Artículo', 'C', 10000, CASE WHEN g % 5 = 0 THEN 1000 ELSE 0 END, CASE WHEN g % 5 = 0 THEN 9000 ELSE 10000 END, 1 FROM generate_series(1, 20000) g`);
  passed("Old-schema data: 20,000 sale lines of a third owner, 4,000 of them with a discount and no reason");

  const preflightText = await readFile(path.resolve("../docs/sql/verify-sale-line-discount-reason-preflight.sql"), "utf8");
  const preflight = async (after: boolean) => {
    let inBlock = false;
    const source = preflightText.split(/\r?\n/).map(line => {
      if (line.startsWith("-- 4b.")) { inBlock = true; return line; }
      if (line.startsWith("-- 5.")) inBlock = false;
      return after && inBlock && line.startsWith("-- ") ? line.slice(3) : line;
    }).join("\n");
    const statements = source.split("\n").filter(line => !line.trim().startsWith("--")).join("\n").split(";").map(text => text.trim()).filter(text => /^SELECT/i.test(text));
    const out: Record<string, unknown>[][] = [];
    for (const statement of statements) out.push(await db.$queryRawUnsafe<Record<string, unknown>[]>(statement));
    return out;
  };
  stage = "PREFLIGHT_BEFORE";
  const pre = await preflight(false);
  assert.equal(pre.length, 6, "six queries before");
  assert.deepEqual([pre[0]!.length, pre[1]!.length], [0, 0]);
  assert.deepEqual(pre[2]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261205100000_service_lines", true, false]]);
  assert.deepEqual([Number(pre[3]![0]!.lineas_con_descuento), Number(pre[3]![0]!.lineas_descuento_mayor_que_precio)], [4000, 0]);
  observations.preflightBefore = json(pre[4]![0]);
  // The last query lists the long transactions of the whole server: another suite can have one.
  assert.ok(pre[5]!.every(row => typeof row.duracion === "string"));
  passed("Preflight SQL before: no CHECK nor column, I-7 applied without V-1, 4,000 discounted lines (none above its price)");

  stage = "MIGRATION";
  await cp(path.join(root, MIGRATION), path.join(folder, "migrations", MIGRATION), { recursive: true });
  const started = process.hrtime.bigint();
  deploy();
  observations.migrationMs = Number((process.hrtime.bigint() - started) / 1_000_000n);
  for (const name of later) await cp(path.join(root, name), path.join(folder, "migrations", name), { recursive: true });
  if (later.length) deploy();
  const drift = cli("migrate", "diff", "--from-url", target.toString(), "--to-schema-datamodel", path.join(folder, "schema.prisma"), "--script", "--exit-code");
  assert.equal(drift.status, 0, `schema.prisma and the migrated database differ:\n${drift.stdout}${drift.stderr}`.slice(0, 4000));
  passed(`Migration over 20,000 sale lines in ${observations.migrationMs} ms (prisma migrate deploy, process included); no drift`);

  stage = "PREFLIGHT_AFTER";
  const post = await preflight(true);
  assert.equal(post.length, 7, "six queries plus 4b");
  assert.deepEqual([post[0]!.map(row => row.nombre), post[1]!.map(row => row.columna)], [["SaleLine_discount_reason_check", "SaleLine_discount_reason_code_check"], ["discountReason", "discountReasonCode"]]);
  assert.equal(post[2]!.length, 2); assert.ok(post[2]!.every(row => row.aplicada === true && row.revertida === false));
  assert.deepEqual(json(post[3]![0]), json(pre[3]![0]), "same discounts");
  assert.equal(Number(post[4]![0]!.lineas_con_motivo), 0);
  assert.deepEqual(json(post[5]![0]), observations.preflightBefore, "same volume");
  passed("Preflight SQL after: both CHECK and both columns, I-7 and V-1 applied, the same discounts, 0 lines with a reason, same volume");

  // ---- V-1 ----
  const v2 = makeInventoryV2Repository(db), sales = makeSaleService(db);
  const newProduct = async (owner: string, name: string, sku: string, kind: "SERVICE" | "QUANTITY", price: string, cost?: string) =>
    (await v2.createProduct(owner, { ...op(), name, kind, variant: { sku, attributes: [], condition: "NEW", minimumStock: 0, price, ...(cost ? { cost } : {}) } })).result.variantId;
  const case_ = await newProduct(ownerA, "Estuche de cuero", "ESTUCHE", "QUANTITY", "65000", "50000");
  const cable = await newProduct(ownerA, "Cable USB-C", "CABLE", "QUANTITY", "18000");
  const repair = await newProduct(ownerA, "Cambio de pantalla", "SRV-PANTALLA", "SERVICE", "120000");
  for (const item of [case_, cable]) await moveInventory(ownerA, item, { key: randomUUID(), type: "IN", quantity: 10, reason: "Compra" }, db);
  const newDraft = async (owner: string) => json<Draft>(await sales.create(owner, op()));
  const save = async (owner: string, sale: { id: string; version: number }, lines: Record<string, unknown>[], operationId = randomUUID()) =>
    json<Draft>(await sales.updateDraft(owner, sale.id, { operationId, expectedVersion: sale.version, lines: lines as never }));

  stage = "PUBLISHED_API";
  // The published API's INSERT of a discounted draft line, without a reason, after the migration.
  const oldSale = randomUUID();
  await db.$executeRaw`INSERT INTO "Sale" (id, "userId", status, version, subtotal, "discountTotal", total, "updatedAt") VALUES (${oldSale}, ${ownerA}, 'DRAFT', 2, 18000, 2000, 16000, now())`;
  await db.$executeRaw`INSERT INTO "SaleLine" (id, "saleId", "inventoryItemId", quantity, "itemName", sku, "unitPrice", "unitDiscount", "lineTotal", "commercialTermsVersion") VALUES (${randomUUID()}, ${oldSale}, ${cable}, 1, 'Cable USB-C', 'CABLE', 18000, 2000, 16000, 1)`;
  const oldLine = await db.saleLine.findFirstOrThrow({ where: { saleId: oldSale } });
  assert.deepEqual([oldLine.unitDiscount, oldLine.discountReason, oldLine.discountReasonCode], [2000n, null, null]);
  // The published API's body without a cut (unitDiscount "0") is still accepted as it was, and the old discounted draft confirms.
  const plain = await save(ownerA, await newDraft(ownerA), [{ inventoryItemId: cable, quantity: 1, unitDiscount: "0" }]);
  assert.deepEqual([plain.total, plain.lines[0]!.discountReason, plain.warnings], ["18000", null, []]);
  const confirmedOld = json<Draft>(await sales.confirm(ownerA, oldSale, { ...op(), expectedVersion: 2, deliverImmediately: true, payments: [{ method: "CASH", amount: "16000" }] }));
  assert.deepEqual([confirmedOld.status, confirmedOld.total], ["DELIVERED", "16000"]);
  passed("Published API: its INSERT of a line with a discount and no reason passes; its body without a cut is accepted as before; that old discounted draft is confirmed and delivered");

  stage = "FINAL_PRICE";
  let ticket = await newDraft(ownerA);
  const cut = await save(ownerA, ticket, [{ inventoryItemId: case_, quantity: 2, finalUnitPrice: "60000", discountReasonCode: "NEGOTIATION" }, { inventoryItemId: cable, quantity: 1, unitDiscount: "0" }]);
  const caseLine = cut.lines.find(line => line.inventoryItemId === case_)!;
  assert.deepEqual([caseLine.unitPrice, caseLine.unitDiscount, caseLine.lineTotal, caseLine.discountReason, caseLine.discountReasonCode, caseLine.listPrice],
    ["65000", "5000", "120000", "Negociación con el cliente", "NEGOTIATION", null], "list price, cut and reason copied on the line");
  assert.deepEqual([cut.subtotal, cut.discountTotal, cut.total, cut.warnings], ["148000", "10000", "138000", []], "the server's totals");
  const other = await save(ownerA, cut, [{ inventoryItemId: case_, quantity: 1, finalUnitPrice: "62000", discountReason: "  Le faltaba la correa  ", discountReasonCode: "OTHER" }]);
  assert.deepEqual([other.lines[0]!.unitDiscount, other.lines[0]!.discountReason, other.lines[0]!.discountReasonCode], ["3000", "Le faltaba la correa", "OTHER"], "«Otro» keeps the typed text, trimmed");
  const direct = await save(ownerA, other, [{ inventoryItemId: case_, quantity: 1, unitDiscount: "1000", discountReasonCode: "FREQUENT_CUSTOMER" }]);
  assert.deepEqual([direct.lines[0]!.unitDiscount, direct.lines[0]!.discountReason], ["1000", "Cliente frecuente"], "unitDiscount is still accepted directly, with its reason");
  const back = await save(ownerA, direct, [{ inventoryItemId: case_, quantity: 1, finalUnitPrice: "65000", discountReason: "Ya no hay rebaja" }]);
  assert.deepEqual([back.lines[0]!.unitDiscount, back.lines[0]!.discountReason], ["0", null], "the list price again: no cut, no reason");
  ticket = await save(ownerA, back, [{ inventoryItemId: case_, quantity: 2, finalUnitPrice: "60000", discountReasonCode: "NEGOTIATION" }]);
  const sold = json<Draft>(await sales.confirm(ownerA, ticket.id, { ...op(), expectedVersion: ticket.version, deliverImmediately: true, payments: [{ method: "CASH", amount: "120000" }] }));
  const detail = json<Draft>(await sales.get(ownerA, ticket.id));
  assert.deepEqual([sold.status, sold.total, detail.lines[0]!.unitDiscount, detail.lines[0]!.discountReason], ["DELIVERED", "120000", "5000", "Negociación con el cliente"], "the confirmed sale keeps its cut and reason");
  const listed = json<Draft[]>(await sales.list(ownerA)).find(row => row.id === ticket.id)!;
  assert.equal(listed.lines[0]!.discountReason, "Negociación con el cliente", "Historial reads it");
  passed("Final price 65.000 → 60.000: unitDiscount 5.000 with «Negociación con el cliente» copied on the line; «Otro» with its text; unitDiscount still accepted; the list price clears the reason; confirmed and delivered with its cut; detail and list read it");

  stage = "REASON_REQUIRED";
  let fresh = await save(ownerA, await newDraft(ownerA), [{ inventoryItemId: case_, quantity: 1, unitDiscount: "0" }]);
  const before = await db.saleLine.findMany({ where: { saleId: fresh.id } });
  await rejects(() => save(ownerA, fresh, [{ inventoryItemId: case_, quantity: 1, finalUnitPrice: "60000" }]), /DISCOUNT_REASON_REQUIRED/, "a final price below the list needs a reason");
  await rejects(() => save(ownerA, fresh, [{ inventoryItemId: case_, quantity: 1, unitDiscount: "5000" }]), /DISCOUNT_REASON_REQUIRED/, "a direct discount too");
  await rejects(() => save(ownerA, fresh, [{ inventoryItemId: case_, quantity: 1, finalUnitPrice: "60000", discountReasonCode: "OTHER" }]), /DISCOUNT_REASON_REQUIRED/, "«Otro» needs its text");
  await rejects(() => save(ownerA, fresh, [{ inventoryItemId: case_, quantity: 1, finalUnitPrice: "60000", discountReason: "ok" }]), /invalid|too_small|Too small/i, "3 characters at least");
  fresh = json<Draft>(await sales.get(ownerA, fresh.id));
  assert.deepEqual([fresh.version, json(await db.saleLine.findMany({ where: { saleId: fresh.id } }))], [2, json(before)], "nothing written: same version and lines");
  passed("Reason required: a final price or a direct discount without a reason, «Otro» without text and a reason under 3 characters are refused; the draft keeps its version and lines");

  stage = "ABOVE_LIST";
  await rejects(() => save(ownerA, fresh, [{ inventoryItemId: case_, quantity: 1, finalUnitPrice: "65001", discountReason: "Recargo" }]), /PRICE_ABOVE_LIST/, "above the list price");
  passed("A final price above the list price (65.001 > 65.000): PRICE_ABOVE_LIST");

  stage = "BELOW_COST";
  const low = await save(ownerA, fresh, [{ inventoryItemId: case_, quantity: 1, finalUnitPrice: "45000", discountReasonCode: "PRODUCT_DETAIL" }, { inventoryItemId: cable, quantity: 1, finalUnitPrice: "1000", discountReasonCode: "PRODUCT_DETAIL" }]);
  const lowLine = low.lines.find(line => line.inventoryItemId === case_)!;
  assert.deepEqual(low.warnings.map(w => [w.code, w.saleLineId, w.inventoryItemId, w.unitCost, w.finalUnitPrice]), [["BELOW_COST", lowLine.id, case_, "50000", "45000"]], "accepted with one warning; no cost, no warning");
  assert.deepEqual([low.total, lowLine.discountReason], ["46000", "Producto con detalle"]);
  assert.deepEqual(json<Draft>(await sales.get(ownerA, low.id)).warnings.map(w => w.code), ["BELOW_COST"], "the detail repeats it");
  passed("Below cost (45.000 < 50.000): accepted, with BELOW_COST and the cost in the answer and the detail; a product without a cost has no warning");

  stage = "SERVICES";
  const service = await save(ownerA, await newDraft(ownerA), [{ inventoryItemId: repair, quantity: 1, unitDiscount: "0", unitPrice: "100000" }]);
  assert.deepEqual([service.lines[0]!.listPrice, service.lines[0]!.unitPrice, service.lines[0]!.discountReason, service.warnings], ["120000", "100000", null, []], "I-7 unchanged");
  await rejects(() => save(ownerA, service, [{ inventoryItemId: repair, quantity: 1, finalUnitPrice: "100000", discountReason: "Rebaja" }]), /DISCOUNT_NOT_FOR_SERVICE/, "a service changes its price");
  await rejects(() => save(ownerA, service, [{ inventoryItemId: repair, quantity: 1, unitDiscount: "0", discountReasonCode: "NEGOTIATION" }]), /DISCOUNT_NOT_FOR_SERVICE/, "no reason on a service");
  passed("Services as in I-7: an edited price saved next to its list price, no reason; a final price or a reason on a service is DISCOUNT_NOT_FOR_SERVICE");

  stage = "DATABASE_RULES";
  const line = lowLine.id;
  await rejects(() => db.$executeRaw`UPDATE "SaleLine" SET "discountReason" = 'ab' WHERE id = ${line}`, /SaleLine_discount_reason_check/, "3 characters");
  await rejects(() => db.$executeRaw`UPDATE "SaleLine" SET "discountReason" = '  a  ' WHERE id = ${line}`, /SaleLine_discount_reason_check/, "spaces do not count");
  await rejects(() => db.$executeRaw`UPDATE "SaleLine" SET "discountReasonCode" = 'BOGUS' WHERE id = ${line}`, /SaleLine_discount_reason_code_check/, "a known code");
  await rejects(() => db.$executeRaw`UPDATE "SaleLine" SET "discountReason" = NULL WHERE id = ${line}`, /SaleLine_discount_reason_code_check/, "a code needs its text");
  const plainLine = plain.lines[0]!.id, serviceLine = service.lines[0]!.id;
  await rejects(() => db.$executeRaw`UPDATE "SaleLine" SET "discountReason" = 'Sin rebaja' WHERE id = ${plainLine}`, /SaleLine_discount_reason_check/, "only with a cut");
  await rejects(() => db.$executeRaw`UPDATE "SaleLine" SET "unitDiscount" = 1, "lineTotal" = 99999, "discountReason" = 'Rebaja' WHERE id = ${serviceLine}`, /SaleLine_discount_reason_check/, "never on a service line");
  await rejects(() => db.$executeRaw`UPDATE "SaleLine" SET "discountReason" = ${"x".repeat(201)} WHERE id = ${line}`, /value too long|22001/i, "200 at most");
  passed("Database: a reason of 3 to 200 characters (spaces trimmed), only on a cut and never on a service; a known code, always with its text; no rule requires the reason");

  stage = "IDEMPOTENT_RETRY";
  const retryBase = await save(ownerA, await newDraft(ownerA), [{ inventoryItemId: case_, quantity: 1, unitDiscount: "0" }]);
  const key = randomUUID(), body = [{ inventoryItemId: case_, quantity: 3, finalUnitPrice: "61000", discountReasonCode: "FREQUENT_CUSTOMER" }];
  const first = await save(ownerA, retryBase, body, key);
  const again = await save(ownerA, retryBase, body, key);
  assert.deepEqual([again.version, again.total, again.lines.length, again.lines[0]!.id, again.lines[0]!.discountReason], [first.version, "183000", 1, first.lines[0]!.id, "Cliente frecuente"], "the same answer, nothing written twice");
  assert.equal(await db.saleOperation.count({ where: { id: key } }), 1);
  await rejects(() => save(ownerA, retryBase, [{ ...body[0]!, discountReasonCode: "NEGOTIATION" }], key), /IDEMPOTENCY_CONFLICT/, "another reason under the same key");
  passed("Idempotent retry: the same key and body answer the same draft (one operation, same lines); the same key with another reason is IDEMPOTENCY_CONFLICT");

  stage = "HTTP";
  const app = express();
  app.use("/api", makeSalesRouter(sales, (async (req: { user?: unknown; business?: unknown; headers: Record<string, unknown> }, _res: unknown, next: () => void) => { const id = String(req.headers["x-test-owner"]); Object.assign(req, { user: { id, email: "owner@example.invalid" }, business: { id } }); next(); }) as never));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  try {
    const patch = async (owner: string, sale: { id: string; version: number }, lines: unknown[]) => {
      const res = await fetch(`http://127.0.0.1:${address.port}/api/sales/${sale.id}`, { method: "PATCH", headers: { "x-test-owner": owner, "Content-Type": "application/json" }, body: JSON.stringify({ operationId: randomUUID(), expectedVersion: sale.version, lines }) });
      return { status: res.status, body: await res.json() as { error?: string; message?: string; result?: Draft } };
    };
    const httpSale = await newDraft(ownerA);
    const missing = await patch(ownerA, httpSale, [{ inventoryItemId: case_, quantity: 1, finalUnitPrice: "60000" }]);
    const above = await patch(ownerA, httpSale, [{ inventoryItemId: case_, quantity: 1, finalUnitPrice: "70000", discountReason: "Recargo" }]);
    assert.deepEqual([missing.status, missing.body.error, above.status, above.body.error], [400, "DISCOUNT_REASON_REQUIRED", 400, "PRICE_ABOVE_LIST"]);
    for (const answer of [missing, above]) assert.ok(answer.body.message && !/^[A-Z_]+$/.test(answer.body.message), "a Spanish message, not the code");
    const ok = await patch(ownerA, httpSale, [{ inventoryItemId: case_, quantity: 1, finalUnitPrice: "40000", discountReasonCode: "PRODUCT_DETAIL" }]);
    assert.deepEqual([ok.status, ok.body.result!.lines[0]!.unitDiscount, ok.body.result!.warnings[0]!.code, ok.body.result!.warnings[0]!.unitCost], [200, "25000", "BELOW_COST", "50000"], "money as strings");
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  passed("HTTP: DISCOUNT_REASON_REQUIRED and PRICE_ABOVE_LIST answer 400 with a Spanish message; the cut and the warning travel as strings");

  stage = "ISOLATION";
  const saleB = await newDraft(ownerB);
  await rejects(() => save(ownerB, saleB, [{ inventoryItemId: case_, quantity: 1, finalUnitPrice: "1000", discountReason: "Rebaja ajena" }]), /ITEM_NOT_FOUND/, "B cannot sell A's product");
  await rejects(() => save(ownerB, ticket, [{ inventoryItemId: case_, quantity: 1, finalUnitPrice: "1000", discountReason: "Rebaja ajena" }]), /NOT_FOUND/, "B cannot edit A's draft");
  await rejects(() => sales.get(ownerB, ticket.id), /NOT_FOUND/, "B cannot read A's sale");
  assert.ok(json<Draft[]>(await sales.list(ownerB)).every(row => row.id === saleB.id), "B lists only its own");
  passed("Isolation: B cannot cut the price of A's product, edit A's draft nor read its sale and reason");
}

main().then(() => { console.log(JSON.stringify({ success: true, checks: results, observations, productionAccess: false }, null, 2)); })
  .catch(error => { process.exitCode = 1; console.log(JSON.stringify({ success: false, stage, error: error instanceof Error ? error.message.slice(0, 1500) : "UNKNOWN", checks: results }, null, 2)); })
  .finally(async () => {
    try { if (database && schemaCreated) await database.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`); } catch { /* reported by the run */ }
    await database?.$disconnect();
    if (folder) await rm(folder, { recursive: true, force: true });
  });
