const { spawnSync } = require("node:child_process");
const os = require("node:os");
const path = require("node:path");

const testFiles = [
  "src/repositories/compatibility.test.ts",
  "src/repositories/customer-sales.test.ts",
  "src/repositories/order-customer.test.ts",
  "src/services/sale-customer.test.ts",
  "src/services/sale-integrity.test.ts",
  "src/services/sale-payment.test.ts",
  "src/services/receivables.test.ts",
  "src/services/expense.test.ts",
  "src/services/profit.test.ts",
  "../scripts/respaldo/respaldo.test.mjs",
  "src/services/expense-overview.test.ts",
  "src/services/scheduled-expense.test.ts",
  "src/routes/customer.routes.test.ts",
  "src/services/public-store.test.ts",
  "src/services/item-compatibilities.test.ts",
  "src/services/model-match.test.ts",
  "src/services/spare-parts.test.ts",
  "src/services/purchases.test.ts",
  "src/services/payables.test.ts",
  "src/services/supplier-returns.test.ts",
  "src/services/dashboard-purchases.test.ts",
  "src/services/current-price.test.ts",
  "src/legacy-catalog-models.test.ts",
  "src/services/owner-store.test.ts",
  "src/services/store-brand.test.ts",
  "src/services/business-profile.test.ts",
  "src/schemas/sales.schema.test.ts",
  "src/services/inventory-import.test.ts",
  "src/routes/inventory-import.routes.test.ts",
  "src/services/inventory-batch.test.ts",
  "src/scripts/verify-inventory-postgres.test.ts",
  "src/services/inventory.test.ts",
  "src/services/inventory-v2.test.ts",
  "src/services/inventory-sku.test.ts",
  "src/services/inventory-photos.test.ts",
  "src/services/inventory-units.test.ts",
  "src/services/warranties.test.ts",
  "src/services/service-secret.test.ts",
  "src/services/service-orders.test.ts",
  "src/routes/inventory-v2.routes.test.ts",
  "src/scripts/report-product-image-orphans.test.ts",
  "src/services/product-image-cleanup.test.ts",
  "src/services/storage-orphans.test.ts",
  "src/repositories/catalog-deletion.test.ts",
  "src/repositories/store-operations.test.ts",
  "src/services/inventory-publication-image.test.ts",
  "src/services/sale-conversion.test.ts",
  "src/controllers/order-conversion.controller.test.ts",
  "src/repositories/order-privacy.test.ts",
  "src/services/account-closure.test.ts",
  "src/scripts/verify-catalog-highlights-postgres.test.ts",
  "src/services/catalog-highlights.test.ts",
  "src/scripts/verify-platform-metrics-postgres.test.ts",
  "src/scripts/verify-catalog-theme-postgres.test.ts",
  "src/repositories/admin-metrics.test.ts",
  "src/routes/admin.routes.test.ts",
  "src/services/dashboard-summary.test.ts",
  "src/services/account-mail.test.ts",
  "src/services/account-action.test.ts",
  "src/repositories/account-action.repository.test.ts",
  "src/app.test.ts",
  "src/schemas/catalog.schema.test.ts",
  "src/repositories/catalog-theme.test.ts",
  "src/schemas/order.schema.test.ts",
  "src/repositories/order-idempotency.test.ts",
  "src/utils/image-validation.test.ts",
  "src/services/photo-urls.test.ts",
  "src/services/storage/storage.test.ts",
  "src/middlewares/upload.middleware.test.ts",
  "src/utils/safe-log.test.ts",
  "src/services/quotation-pdf.test.ts",
  "src/services/service-receipt-pdf.test.ts",
  "src/repositories/order-quotation.test.ts",
  "src/controllers/quotation.controller.test.ts",
  "src/schemas/quotation-fields.test.ts",
  "src/controllers/public-order-resilience.test.ts",
  "src/repositories/quotation-issue.test.ts",
  "src/proxy-rate-limit.test.ts",
  "src/testing/local-database-guard.test.ts",
  "src/config/database-recovery.test.ts",
  "src/config/business-context.test.ts",
];

function isUserInfoSystemError(error) {
  return error !== null
    && typeof error === "object"
    && "code" in error
    && error.code === "ERR_SYSTEM_ERROR"
    && "syscall" in error
    && error.syscall === "uv_os_get_passwd";
}

if (require.main !== module) {
  if (process.platform === "win32" && typeof process.geteuid !== "function") {
    process.geteuid = () => 1;
  }
} else {
  // Tests never use the caller's database or secrets, and never read a .env file (docs/testing.md).
  // The API variables are removed from the inherited environment and replaced by harmless values;
  // DATABASE_URL points to a local port where nothing listens, so a stray query fails instead of connecting.
  const { require: requireTs } = require("tsx/cjs/api");
  const { API_VARIABLES, UNIT_TEST_DATABASE_URL, harmlessTestSecrets } = requireTs("../src/testing/local-database-guard.ts", __filename);
  const env = { ...process.env };
  for (const name of [...API_VARIABLES, "ALLOW_LOCAL_DB_TESTS"]) delete env[name];
  Object.assign(env, { DATABASE_URL: UNIT_TEST_DATABASE_URL }, harmlessTestSecrets());
  const guardPath = path.resolve(__dirname, "unit-test-guard.cjs").replaceAll(path.sep, "/");
  env.NODE_OPTIONS = [env.NODE_OPTIONS, `--require="${guardPath}"`].filter(Boolean).join(" ");
  const needsWindowsFallback = process.platform === "win32" && typeof process.geteuid !== "function";

  if (needsWindowsFallback) {
    try {
      os.userInfo();
    } catch (error) {
      if (!isUserInfoSystemError(error)) throw error;

      const preloadPath = path.resolve(__filename).replaceAll(path.sep, "/");
      const preloadOption = `--require="${preloadPath}"`;
      env.NODE_OPTIONS = [env.NODE_OPTIONS, preloadOption].filter(Boolean).join(" ");
      process.stderr.write("[test] Workaround de Windows activado para uv_os_get_passwd en el directorio temporal de tsx.\n");
    }
  }

  const tsxCli = require.resolve("tsx/cli");
  const result = spawnSync(process.execPath, [tsxCli, "--test", ...testFiles, ...process.argv.slice(2)], {
    env,
    stdio: "inherit",
  });

  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
