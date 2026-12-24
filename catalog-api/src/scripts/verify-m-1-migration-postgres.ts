import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { createMigratedSchema } from "./local-migrated-schema";
import { json } from "./privacy-fixture";

/**
 * M-1 (docs/catalog-contract.md, 13; runbook docs/despliegue-m-1.md): the migration of the brand of the store over what the published API
 * leaves: the preflight before and after, no row changes, and the new rules with their invalid cases.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-m-1-migration-postgres.js. Never production.
 */
async function main() {
  const MIGRATION = "20261225100000_store_brand";
  const later = (await readdir(path.resolve("prisma/migrations"))).filter(name => /^\d/.test(name) && name > MIGRATION).sort();
  const { db, close, release } = await createMigratedSchema("store_brand_migration", { holdBack: [MIGRATION, ...later] });
  const passed: string[] = [];
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const text = await readFile(path.resolve("../docs/sql/verify-m-1-preflight.sql"), "utf8");
    let migrated = false; // Query 6 reads the new columns.
    const preflight = async () => {
      const sql = text.split(/\r?\n/).filter(line => !line.startsWith("--")).join("\n"), out: any[][] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
      for (const statement of sql.split(";").map(part => part.trim()).filter(part => part.startsWith("SELECT"))) out.push(!migrated && statement.includes("con_plantilla_nueva") ? [] : json(await db.$queryRawUnsafe(statement)));
      return out;
    };
    // In SQL: the client of this branch already knows the new columns.
    const [owner, closed, store, old] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()], hash = "a".repeat(64);
    for (const id of [owner, closed]) await db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${id}, ${`${id}@catalogo-test.invalid`}, now())`;
    await db.$executeRaw`INSERT INTO catalogs (id, "userId", name, slug, "publicId", template, "updatedAt") VALUES (${store}, ${owner}, 'Tienda', 'tienda', 'tienda', 'GRID', now()), (${old}, ${closed}, 'Otra', 'otra', 'otra', 'EDITORIAL', now())`;
    await db.$executeRaw`INSERT INTO catalog_banners (id, "catalogId", "imagePath", title, "linkType", "linkValue") VALUES (${randomUUID()}, ${store}, 'b.webp', 'Banner', 'EXTERNAL', 'https://example.invalid')`;
    const receipt = (kind: string, result: string) => db.$executeRaw`INSERT INTO store_operations ("ownerId", "operationId", kind, "requestHash", result) VALUES (${owner}, ${randomUUID()}, ${kind}, ${hash}, ${result}::jsonb)`;
    await receipt("STORE_CREATE", JSON.stringify({ storeId: store })); await receipt("STORE_CATEGORIES", '{"count": 2}');
    await assert.rejects(receipt("STORE_BRAND", '{"version": 1}'), /store_operations_valid/, "before, the API of M-1 cannot save");
    const digest = async () => { const out: Record<string, string> = {}; for (const table of ["catalogs", "catalog_banners", "store_operations"]) out[table] = (await db.$queryRawUnsafe<{ hash: string }[]>(`SELECT md5(string_agg((to_jsonb(t) - '{designTemplate,brand,brandVersion}'::text[])::text || ctid::text || xmin::text, ',' ORDER BY ctid)) AS hash FROM ${table} t`))[0]!.hash; return out; };
    const rules = async () => json(await db.$queryRaw`SELECT conrelid::regclass::text || '.' || conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = current_schema()::regnamespace AND contype <> 't'
      UNION ALL SELECT tgrelid::regclass::text || '.' || tgname, pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = current_schema()::regnamespace AND NOT tgisinternal ORDER BY 1, 2`) as { name: string; def: string }[];
    const before = await preflight(), rowsBefore = await digest(), rulesBefore = await rules();
    const applied = (rows: any[]) => rows.map(row => [row.migracion, row.aplicada, row.revertida]); // eslint-disable-line @typescript-eslint/no-explicit-any

    await check("Preflight before: nothing of M-1, the rule as it is and the migration it needs", async () => {
      assert.equal(before.length, 6); assert.deepEqual([before[0], before[1]], [[], [{ regla: "store_operations_valid", validada: true, con_marca: false }]]);
      assert.deepEqual(before[2], [{ tiendas: "2", publicadas: "2", plantillas_en_uso: "2", banners: "1", recibos: "2" }]); assert.deepEqual(applied(before[3]!), [["20261224100000_supplier_returns", true, false]]);
    });
    assert.equal((await release([MIGRATION])).status, 0, "the migration applies"); migrated = true;
    await check("Preflight after: 3 columns and 1 rule; the same figures; no row changed nor was rewritten; no other rule nor trigger changes; a second deploy does nothing", async () => {
      const after = await preflight();
      assert.deepEqual(after[0]!.map(row => row.nombre), ["catalogs.brand", "catalogs.brandVersion", "catalogs.designTemplate", "catalogs_brand_check"]); assert.deepEqual(after[1], [{ regla: "store_operations_valid", validada: true, con_marca: true }]);
      assert.deepEqual(after[2], before[2]); assert.deepEqual(applied(after[3]!), [["20261224100000_supplier_returns", true, false], [MIGRATION, true, false]]); assert.deepEqual(after[5], [{ con_plantilla_nueva: "0", con_marca: "0" }]);
      assert.deepEqual(await digest(), rowsBefore); const now = new Map((await rules()).map(rule => [rule.name, rule.def]));
      assert.deepEqual(rulesBefore.filter(rule => now.get(rule.name) !== rule.def).map(rule => rule.name), ["store_operations.store_operations_valid"]);
      assert.deepEqual([...now.keys()].filter(name => !rulesBefore.some(rule => rule.name === name)), ["catalogs.catalogs_brand_check"]);
      assert.equal((await release([])).status, 0); assert.deepEqual(await digest(), rowsBefore);
    });
    await check("The database refuses a brand that is not an object or is too big, a strange template and a receipt with texts", async () => {
      const set = (sql: string) => db.$executeRawUnsafe(`UPDATE catalogs SET ${sql} WHERE id = '${store}'`);
      for (const bad of [`brand = '[]'`, `brand = '"x"'`, `brand = jsonb_build_object('a', repeat('x', 17000))`, `"designTemplate" = 'otra cosa'`, `"brandVersion" = -1`]) await assert.rejects(set(bad), /catalogs_brand_check/, bad);
      await set(`brand = '{"colors": {}}', "designTemplate" = 'TECNOLOGICA', "brandVersion" = 1`); await receipt("STORE_BRAND", '{"version": 1}');
      await assert.rejects(receipt("STORE_BRAND", '{"title": "Protege tu celular"}'), /store_operations_valid/); await assert.rejects(receipt("OTRO", "{}"), /store_operations_valid/);
      assert.deepEqual((await preflight())[5], [{ con_plantilla_nueva: "1", con_marca: "1" }]);
    });
    await check("The store of a closed account does not take a brand", async () => {
      await db.accountClosureJob.create({ data: { userId: closed, phase: "COMPLETE", catalogIds: [old], scanQueue: [], pendingPaths: [] } });
      await assert.rejects(db.$executeRaw`UPDATE catalogs SET brand = '{}'::jsonb WHERE id = ${old}`, /ACCOUNT_CLOSED/);
    });
    console.log(JSON.stringify({ migration: MIGRATION, passed }, null, 2));
  } finally { await close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
