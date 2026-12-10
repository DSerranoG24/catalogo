import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

/**
 * C-8b (docs/despliegue-c-8b.md): no code of the API uses the catalog before C-4. The second deployment drops its tables (migration
 * 20261210200000_drop_legacy_catalog) and its models from schema.prisma; this keeps them from coming back.
 */
const MODELS = ["product", "productImage", "productReview", "category", "inventoryPublication"];
const METHODS = "findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|findMany|create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany|count|aggregate|groupBy";
const RULES: [string, RegExp][] = [
  ["a Prisma delegate", new RegExp(String.raw`\.(?:${MODELS.join("|")})\??\.(?:${METHODS})\(`)],
  ["a test double of a delegate", new RegExp(String.raw`\b(?:${MODELS.join("|")})\s*:\s*\{\s*(?:${METHODS})\s*:`)],
  ["a Prisma type", /\bPrisma\.(?!ProductImageCleanupTask)(?:ProductImage|ProductReview|Product|Category|InventoryPublication)(?:[A-Z]\w*)?\b|(?<!")\b(?:ReviewStatus|InventoryPublicationStatus)\b(?!")/],
  ["a model imported from @prisma/client", /import[^;]*\{[^}]*\b(?:Product|ProductImage|ProductReview|Category|InventoryPublication)\b[^}]*\}\s*from\s*"@prisma\/client"/],
  ["SQL on a table", /\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+(?:"[\w$]+"\.|"\$\{[^}]+\}"\.|\$\{[^}]+\}\.)?(?:"?(?:products|categories|product_images|product_reviews)"?|"InventoryPublication")(?![\w"])/i],
  ["SQL on an enum", /(?:\bTYPE|::)\s*"(?:ReviewStatus|InventoryPublicationStatus)"/],
  ["a test double asked by name", new RegExp(String.raw`key\s*===\s*"(?:${MODELS.join("|")})"`)],
  ["an order line of a catalog product", /\bproductId\s*:\s*[^,}]+,\s*productName\s*:\s*[^,}]+,\s*quantity\b/],
];
/** Rehearsals of migrations of the past: they write rows of that time with SQL, before the migration they check, and delete them. */
const HISTORICAL_SQL = new Set(["scripts/verify-inventory-postgres.ts", "scripts/verify-catalog-highlights-postgres.ts", "scripts/verify-c-8b-code-postgres.ts", "scripts/verify-c-8b-migration-postgres.ts"]);
const SELF = "legacy-catalog-models.test.ts";

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(path.join(dir, entry.name)) : entry.name.endsWith(".ts") ? [path.join(dir, entry.name)] : []);
}

test("each rule recognizes the code it forbids, and not the inventory", () => {
  const forbidden = ["await tx.product.findMany({", "db.inventoryPublication.count({", "productImage: { count: async () => 1 }", 'if (key === "product" || key === "category") return', "Prisma.ProductWhereInput", "args: Prisma.ProductImageFindFirstArgs", "ReviewStatus.PENDING", 'DROP TYPE "ReviewStatus"', "'APPROVED'::\"ReviewStatus\"",
    'import { Product } from "@prisma/client";', "SELECT stock FROM products WHERE", 'DROP TABLE "InventoryPublication"', "DELETE FROM \"${schema}\".product_images",
    "items: { create: { productId: product.id, productName: \"X\", quantity: 1 } }"];
  for (const sample of forbidden) assert.ok(RULES.some(([, rule]) => rule.test(sample)), sample);
  const allowed = ["await tx.inventoryProduct.findMany({", "tx.inventoryCategory.count(", "FROM inventory_products p", "JOIN inventory_categories c", "row.category?.storeSettings",
    "{ productId: input.productId, featured: true }", "{ productId: hit.productId, productName: hit.productName, variantId: hit.itemId }", 'FROM "SaleLine"', "store_category_settings", "Prisma.ProductImageCleanupTaskWhereInput", "Prisma.InventoryProductWhereInput", 'if (key === "productImageCleanupTask") return', "SELECT i.\"productId\" FROM inventory_items i"];
  for (const sample of allowed) assert.ok(!RULES.some(([, rule]) => rule.test(sample)), sample);
});

test("no file of the API reads or writes the tables of the catalog before C-4", () => {
  const root = path.join(__dirname);
  const offenders = files(root).flatMap(file => {
    const name = path.relative(root, file).split(path.sep).join("/");
    if (name === SELF) return [];
    const text = readFileSync(file, "utf8");
    return RULES.filter(([kind, rule]) => !(kind.startsWith("SQL on") && HISTORICAL_SQL.has(name)) && rule.test(text)).map(([kind]) => `${name}: ${kind}`);
  });
  assert.deepEqual(offenders, []);
});
