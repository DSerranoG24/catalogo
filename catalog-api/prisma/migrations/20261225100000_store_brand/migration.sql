-- Catálogo, M-1 (docs/catalog-contract.md, 13): the store with its own brand and the template «Tecnológica».
--   catalogs: three new columns, empty for every store that exists. "designTemplate" names the new template; "template" keeps one that
--     the API and the panel before M-1 know, so the store stays up if the code goes back. "brand" is what the owner writes in Apariencia
--     (colours, texts and which sections are on), validated by the API; "brandVersion" refuses two editors saving over each other.
--   store_operations_valid: the same rule, with one more kind of receipt (STORE_BRAND). It still keeps only ids, states and counts.
-- Additive: no row changes. One transaction: either everything or nothing.
BEGIN;
-- Fail fast instead of queueing behind a long transaction.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "catalogs"
  ADD COLUMN "designTemplate" VARCHAR(20),
  ADD COLUMN "brand" JSONB,
  ADD COLUMN "brandVersion" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "catalogs" ADD CONSTRAINT "catalogs_brand_check" CHECK (
  ("designTemplate" IS NULL OR "designTemplate" ~ '^[A-Z][A-Z_]*$')
  AND ("brand" IS NULL OR (jsonb_typeof("brand") = 'object' AND octet_length("brand"::text) <= 16384))
  AND "brandVersion" >= 0);

ALTER TABLE "store_operations" DROP CONSTRAINT "store_operations_valid";
ALTER TABLE "store_operations" ADD CONSTRAINT "store_operations_valid" CHECK (
  "kind" IN ('CATALOG_DELETE', 'STORE_CREATE', 'STORE_PUBLICATION', 'STORE_FEATURED', 'STORE_CATEGORIES', 'STORE_BRAND', 'BUSINESS_PROFILE', 'BUSINESS_LOGO')
  AND "requestHash" ~ '^[a-f0-9]{64}$'
  AND jsonb_typeof("result") = 'object'
  AND NOT jsonb_path_exists("result", 'strict $.keyvalue() ? (!(@.value.type() == "number" || @.value.type() == "boolean" || (@.key like_regex "Id$" && @.value.type() == "string" && @.value like_regex "^[A-Za-z0-9_-]{1,64}$")))'));

COMMIT;
