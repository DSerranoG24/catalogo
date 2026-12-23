import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { Prisma } from "@prisma/client";
import { createMigratedSchema } from "./local-migrated-schema";
import { json } from "./privacy-fixture";

/**
 * F2c-5b (docs/purchases-contract.md, 21; runbook docs/despliegue-f2c-5b.md): the migration that frees the IMEI of a voided purchase, over phones
 * in every state as the published API (F2c-2b) leaves them: the preflight before and after, no row changes, the lookups keep an index, and the
 * rules with their invalid cases.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-f2c-5b-migration-postgres.js. Never production.
 */
async function main() {
  const MIGRATION = "20261223200000_release_voided_identity", VOLUME = 20000;
  const later = (await readdir(path.resolve("prisma/migrations"))).filter(name => /^\d/.test(name) && name > MIGRATION).sort();
  const { db, close, release } = await createMigratedSchema("release_imei_migration", { holdBack: [MIGRATION, ...later] });
  const passed: string[] = [], observations: Record<string, unknown> = {};
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const text = await readFile(path.resolve("../docs/sql/verify-f2c-5b-preflight.sql"), "utf8");
    let migrated = false; // Query 8 reads the new column.
    const preflight = async () => {
      const sql = text.split(/\r?\n/).filter(line => !line.startsWith("--")).join("\n"), out: any[][] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
      for (const statement of sql.split(";").map(part => part.trim()).filter(part => part.startsWith("SELECT"))) out.push(!migrated && statement.includes("equipos_liberados") ? [] : json(await db.$queryRawUnsafe(statement)));
      return out;
    };
    // In SQL: the client of this branch already knows the new column.
    type Tx = Prisma.TransactionClient; type Identity = { imei1: string; imei2?: string; serial?: string };
    const account = async () => {
      const [owner, product, item] = [randomUUID(), randomUUID(), randomUUID()];
      await db.$transaction([
        db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${owner}, ${`${owner}@catalogo-test.invalid`}, now())`,
        db.$executeRaw`INSERT INTO inventory_products (id, "ownerId", name, kind, "updatedAt") VALUES (${product}, ${owner}, 'Galaxy A15', 'UNIT', now())`,
        db.$executeRaw`INSERT INTO inventory_items (id, "userId", "productId", name, sku, stock, "updatedAt") VALUES (${item}, ${owner}, ${product}, 'Galaxy A15', 'A15', 0, now())`,
      ]);
      return { owner, item };
    };
    type Account = Awaited<ReturnType<typeof account>>;
    const counters = (tx: Tx, item: string) => tx.$executeRaw`UPDATE inventory_items SET stock = (SELECT count(*) FROM inventory_units WHERE "itemId" = ${item} AND status = 'AVAILABLE'),
      "damagedStock" = (SELECT count(*) FROM inventory_units WHERE "itemId" = ${item} AND status = 'DAMAGED') WHERE id = ${item}`;
    const event = (tx: Tx, a: Account, unit: string, version: number, action: string, from: string | null, to: string) => tx.$executeRaw`INSERT INTO inventory_unit_events (id, "ownerId", "unitId", "unitVersion", action, "fromStatus", "toStatus", reason, "operationId", "actorId")
      VALUES (${randomUUID()}, ${a.owner}, ${unit}, ${version}, ${action}, ${from}::"InventoryUnitStatus", ${to}::"InventoryUnitStatus", 'Prueba', ${randomUUID()}, ${a.owner})`;
    const receive = async (a: Account, identity: Identity) => { const id = randomUUID(); await db.$transaction(async tx => {
      await tx.$executeRaw`INSERT INTO inventory_units (id, "ownerId", "itemId", imei1, imei2, serial, condition, "updatedAt") VALUES (${id}, ${a.owner}, ${a.item}, ${identity.imei1}, ${identity.imei2 ?? null}, ${identity.serial ?? null}, 'NEW', now())`;
      await event(tx, a, id, 1, "RECEIVED", null, "AVAILABLE"); await counters(tx, a.item); }); return id; };
    const move = (a: Account, unit: string, version: number, action: string, from: string, to: string) => db.$transaction(async tx => {
      await tx.$executeRaw`UPDATE inventory_units SET status = ${to}::"InventoryUnitStatus" WHERE id = ${unit}`; await event(tx, a, unit, version, action, from, to); await counters(tx, a.item); });
    const imei = (n: number) => `3569380${String(n).padStart(8, "0")}`;
    const mine = await account(), theirs = await account();
    const old = await receive(mine, { imei1: imei(1), imei2: imei(2), serial: "SN-1" }); await move(mine, old, 2, "PURCHASE_VOIDED", "AVAILABLE", "WRITTEN_OFF");
    const lost = await receive(mine, { imei1: imei(3), serial: "SN-3" }); await move(mine, lost, 2, "DAMAGE", "AVAILABLE", "DAMAGED"); await move(mine, lost, 3, "WRITE_OFF", "DAMAGED", "WRITTEN_OFF");
    const sold = await receive(mine, { imei1: imei(4), imei2: imei(5) }); await move(mine, sold, 2, "SALE_RESERVED", "AVAILABLE", "RESERVED"); await move(mine, sold, 3, "SALE_DELIVERED", "RESERVED", "SOLD");
    const live = await receive(mine, { imei1: imei(6) }); await receive(theirs, { imei1: imei(1), serial: "SN-1" });
    // Volume, to time the new indexes: available phones of a third account, without the triggers (only this local database).
    const many = await account();
    await db.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
      await tx.$executeRaw`INSERT INTO inventory_units (id, "ownerId", "itemId", imei1, serial, condition, "updatedAt") SELECT 'v-' || n, ${many.owner}, ${many.item}, '9' || lpad(n::text, 14, '0'), 'V-' || n, 'NEW', now() FROM generate_series(1, ${VOLUME}::int) n`;
      await tx.$executeRaw`INSERT INTO inventory_unit_events (id, "ownerId", "unitId", "unitVersion", action, "toStatus", reason, "operationId", "actorId") SELECT 've-' || n, ${many.owner}, 'v-' || n, 1, 'RECEIVED', 'AVAILABLE', 'Prueba', 'op', ${many.owner} FROM generate_series(1, ${VOLUME}::int) n`;
      await tx.$executeRaw`UPDATE inventory_items SET stock = ${VOLUME}::int WHERE id = ${many.item}`;
    }, { timeout: 60000 });
    await db.$executeRaw`ANALYZE inventory_units`;
    const digest = async () => (await db.$queryRaw<{ hash: string }[]>`SELECT md5(concat((SELECT string_agg((to_jsonb(u) - 'identityReleasedAt')::text, ',' ORDER BY id) FROM inventory_units u),
      (SELECT string_agg(to_jsonb(e)::text, ',' ORDER BY id) FROM inventory_unit_events e), (SELECT string_agg(to_jsonb(i)::text, ',' ORDER BY id) FROM inventory_items i))) AS hash`)[0]!.hash;
    /** Where each row is on disk: the same place means that it was not rewritten. */
    const places = async () => (await db.$queryRaw<{ hash: string }[]>`SELECT md5(string_agg(id || ctid::text || xmin::text, ',' ORDER BY id)) AS hash FROM inventory_units`)[0]!.hash;
    const rules = async () => json(await db.$queryRaw`SELECT conname::text AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid IN ('inventory_units'::regclass, 'inventory_unit_events'::regclass)
      UNION ALL SELECT tgname::text, pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid IN ('inventory_units'::regclass, 'inventory_unit_events'::regclass) AND NOT tgisinternal ORDER BY 1, 2`) as { name: string; def: string }[];
    await assert.rejects(receive(mine, { imei1: imei(1) }), /INVENTORY_UNIT_IMEI_TAKEN|Unique|23505/, "today, a voided one blocks its IMEI");
    const before = await preflight(), rowsBefore = await digest(), placesBefore = await places(), rulesBefore = await rules();
    const history = [["20261222100000_purchases", true, false], ["20261223100000_entry_average_cost", true, false]], applied = (rows: any[]) => rows.map(row => [row.migracion, row.aplicada, row.revertida]); // eslint-disable-line @typescript-eslint/no-explicit-any

    await check("Preflight before: nothing of F2c-5b, the 3 unique indexes of today, no repeated identity, and the migrations it needs", async () => {
      assert.equal(before.length, 8); assert.deepEqual(before[0], []); assert.equal(before[1]!.length, 3); assert.deepEqual(before[2], [{ equipos: String(VOLUME + 5), dados_de_baja: "2", de_compras_anuladas: "1" }]);
      assert.deepEqual(before[3], [{ imei1_repetidos: "0", imei2_repetidos: "0", seriales_repetidos: "0" }]); assert.deepEqual(applied(before[5]!), history);
    });
    const started = Date.now(); assert.equal((await release([MIGRATION])).status, 0, "the migration applies"); migrated = true; observations.migrarMs = Date.now() - started; observations.equipos = VOLUME + 5;
    await check("Preflight after: 1 column, 1 rule and 6 indexes; the same figures; no row changed nor was rewritten; a second deploy does nothing", async () => {
      const after = await preflight(), names = after[0]!.map(row => [row.tipo, row.nombre]);
      assert.deepEqual(names, [["columna", "identityReleasedAt"], ...["imei1", "imei2", "serial"].map(c => ["indice", `inventory_units_live_${c}_key`]), ...["imei1", "imei2", "serial"].map(c => ["indice", `inventory_units_ownerId_${c}_idx`]), ["regla", "inventory_units_identity_released_check"]]);
      assert.deepEqual([after[1], after[2], after[3], after[4]], [[], before[2], before[3], before[4]]); assert.deepEqual(applied(after[5]!), [...history, [MIGRATION, true, false]]); assert.deepEqual(after[7], [{ equipos_liberados: "0", liberados_sin_anulacion: "0" }]);
      assert.deepEqual([await digest(), await places()], [rowsBefore, placesBefore]); assert.deepEqual((await rules()).filter(rule => rule.name !== "inventory_units_identity_released_check"), rulesBefore, "no other rule nor trigger changes");
      assert.equal((await release([])).status, 0); assert.deepEqual([await digest(), await places()], [rowsBefore, placesBefore]);
    });
    await check("A search by IMEI 1, IMEI 2 or serial among all the phones keeps its index", async () => {
      for (const [column, value] of [["imei1", "900000000000077"], ["imei2", imei(5)], ["serial", "V-77"]]) {
        const plan = (await db.$queryRawUnsafe<Record<string, string>[]>(`EXPLAIN SELECT id FROM inventory_units WHERE "ownerId" = '${many.owner}' AND ${column} = '${value}'`)).map(row => Object.values(row)[0]).join("\n");
        assert.match(plan, /Index/, plan); assert.doesNotMatch(plan, /Seq Scan/, plan);
      }
    });
    await check("The same IMEI in the same slots, crossed, or only the serial: a phone voided before the migration is freed, and it keeps everything", async () => {
      const row = async (id: string) => (await db.$queryRaw<Record<string, unknown>[]>`SELECT to_jsonb(u) - 'identityReleasedAt' AS data, "identityReleasedAt" IS NOT NULL AS released FROM inventory_units u WHERE id = ${id}`)[0]!, was = await row(old); assert.equal(was.released, false);
      let last = await receive(mine, { imei1: imei(2), imei2: imei(1) }); assert.deepEqual(await row(old), { ...was, released: true });
      await move(mine, last, 2, "PURCHASE_VOIDED", "AVAILABLE", "WRITTEN_OFF"); last = await receive(mine, { imei1: imei(1), imei2: imei(2), serial: "SN-1" }); assert.equal((await row(last)).released, false);
      await assert.rejects(receive(mine, { imei1: imei(50), serial: "SN-1" }), /23505|Unique/); await assert.rejects(receive(mine, { imei1: imei(50), imei2: imei(1) }), /IMEI_TAKEN|23505|Unique/);
      const serial = await receive(mine, { imei1: imei(60), serial: "SN-60" }); await move(mine, serial, 2, "PURCHASE_VOIDED", "AVAILABLE", "WRITTEN_OFF"); await receive(mine, { imei1: imei(61), serial: "SN-60" }); assert.equal((await row(serial)).released, true);
      assert.deepEqual((await preflight())[7], [{ equipos_liberados: "3", liberados_sin_anulacion: "0" }]);
    });
    await check("Available, sold and written off for another reason still take theirs, and another account frees nothing", async () => {
      for (const n of [3, 4, 5, 6]) for (const identity of [{ imei1: imei(n) }, { imei1: imei(70), imei2: imei(n) }]) await assert.rejects(receive(mine, identity), /IMEI_TAKEN|23505|Unique/, String(n));
      await assert.rejects(receive(mine, { imei1: imei(70), serial: "SN-3" }), /23505|Unique/); await assert.rejects(receive(theirs, { imei1: imei(1) }), /IMEI_TAKEN|23505|Unique/);
      const freed = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM inventory_units WHERE "identityReleasedAt" IS NOT NULL AND ("ownerId" <> ${mine.owner} OR id IN (${lost}, ${sold}, ${live}))`; assert.equal(freed[0]!.n, 0);
    });
    await check("By hand: a phone in the business or written off for another reason cannot be freed, and a freed one does not take it back, revive or change", async () => {
      for (const id of [live, sold]) await assert.rejects(db.$executeRaw`UPDATE inventory_units SET "identityReleasedAt" = now() WHERE id = ${id}`, /INVENTORY_UNIT_IDENTITY|identity_released_check/);
      await assert.rejects(db.$executeRaw`UPDATE inventory_units SET "identityReleasedAt" = now() WHERE id = ${lost}`, /INVENTORY_UNIT_IDENTITY/);
      await assert.rejects(db.$executeRaw`UPDATE inventory_units SET "identityReleasedAt" = NULL WHERE id = ${old}`, /INVENTORY_UNIT_IDENTITY/); await assert.rejects(db.$executeRaw`UPDATE inventory_units SET imei1 = '1' WHERE id = ${old}`, /INVENTORY_UNIT_IDENTITY/);
      await assert.rejects(db.$executeRaw`UPDATE inventory_units SET status = 'AVAILABLE' WHERE id = ${old}`, /identity_released_check|23514/);
    });
    console.log(JSON.stringify({ migration: MIGRATION, passed, observations }, null, 2));
  } finally { await close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
