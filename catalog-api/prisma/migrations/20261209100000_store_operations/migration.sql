-- Catálogo, C-7b: the idempotency receipts of the store get their own table, without personal data (docs/catalog-contract.md, 7).
--   store_operations: new. Receipts of the deletion of a catalog (C-1b), the store (C-6) and «Mi negocio» (C-7). `result` keeps only
--     ids, states and counts (CHECK). UPDATE is refused; DELETE only for a closed account (the closure worker).
--   compatibility_operations: its store receipts are copied without personal data and then deleted; the ones of an account already
--     closed are only deleted (its closure is over and it cannot repeat an operation). Its immutability trigger is
--     disabled only around that DELETE, inside this transaction, and it is the same trigger afterwards. A new trigger refuses store
--     receipts there from now on. The receipts of Inventario and Garantías are not touched.
-- One transaction: either everything or nothing.
BEGIN;
-- Fail fast instead of queueing behind a long transaction (DISABLE TRIGGER takes SHARE ROW EXCLUSIVE until COMMIT).
SET LOCAL lock_timeout = '5s';

-- ---- New table ----

-- CreateTable
CREATE TABLE "store_operations" (
    "ownerId" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "requestHash" VARCHAR(64) NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_operations_pkey" PRIMARY KEY ("ownerId","operationId")
);

-- AddForeignKey
ALTER TABLE "store_operations" ADD CONSTRAINT "store_operations_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Known kinds, a sha-256 and a flat object: every value a number or a boolean, except the keys ending in «Id», which hold an
-- identifier (letters, digits, «-» and «_», at most 64). No text of the business nor of a person fits.
ALTER TABLE "store_operations" ADD CONSTRAINT "store_operations_valid" CHECK (
  "kind" IN ('CATALOG_DELETE', 'STORE_CREATE', 'STORE_PUBLICATION', 'STORE_FEATURED', 'STORE_CATEGORIES', 'BUSINESS_PROFILE', 'BUSINESS_LOGO')
  AND "requestHash" ~ '^[a-f0-9]{64}$'
  AND jsonb_typeof("result") = 'object'
  AND NOT jsonb_path_exists("result", 'strict $.keyvalue() ? (!(@.value.type() == "number" || @.value.type() == "boolean" || (@.key like_regex "Id$" && @.value.type() == "string" && @.value like_regex "^[A-Za-z0-9_-]{1,64}$")))'));

-- A receipt never changes. It is deleted only with its account, once closed: the worker of the closure does it (contract 7).
CREATE FUNCTION store_operation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND EXISTS (SELECT 1 FROM users WHERE id = OLD."ownerId" AND "closedAt" IS NOT NULL) THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'STORE_OPERATION_IMMUTABLE' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER store_operation_guard BEFORE UPDATE OR DELETE ON "store_operations" FOR EACH ROW EXECUTE FUNCTION store_operation_guard();

-- ---- Move the store receipts ----

-- Only what the new code keeps. The receipts of C-6 kept the whole store (name, WhatsApp, phone, address...) and the ones of the
-- categories their names: only the id, the state or the count stays. A shape that is not known leaves a null, the CHECK refuses it and
-- the whole migration rolls back. Accounts already closed are left out.
INSERT INTO "store_operations" ("ownerId", "operationId", "kind", "requestHash", "result", "createdAt")
SELECT o."ownerId", o."operationId", o."resourceKind", o."requestHash",
  CASE o."resourceKind"
    WHEN 'CATALOG_DELETE' THEN jsonb_build_object('products', s->'products', 'photos', s->'photos', 'categories', s->'categories', 'banners', s->'banners',
      'reviews', s->'reviews', 'orders', s->'orders', 'files', s->'files')
    WHEN 'STORE_CREATE' THEN jsonb_build_object('storeId', coalesce(s->'storeId', s->'store'->'id'))
    WHEN 'STORE_PUBLICATION' THEN jsonb_build_object('published', coalesce(s->'published', s->'store'->'published'))
    WHEN 'STORE_FEATURED' THEN jsonb_build_object('productId', s->'productId', 'featured', s->'featured', 'count', s->'count')
    WHEN 'STORE_CATEGORIES' THEN jsonb_build_object('count', CASE WHEN jsonb_typeof(s->'categories') = 'array' THEN to_jsonb(jsonb_array_length(s->'categories')) END)
    ELSE jsonb_build_object('version', s->'version')
  END,
  o."createdAt"
FROM "compatibility_operations" o CROSS JOIN LATERAL (SELECT o."responseSnapshot" AS s) r
WHERE o."resourceKind" IN ('CATALOG_DELETE', 'STORE_CREATE', 'STORE_PUBLICATION', 'STORE_FEATURED', 'STORE_CATEGORIES', 'BUSINESS_PROFILE', 'BUSINESS_LOGO')
  AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u.id = o."ownerId" AND u."closedAt" IS NOT NULL);

-- The immutability of compatibility_operations is lifted only for this DELETE: the lock taken by DISABLE TRIGGER keeps every other
-- write waiting until COMMIT, and no other session ever sees the trigger disabled. The counts are checked before enabling it again.
DO $$
DECLARE kept_before BIGINT; moving BIGINT; of_closed BIGINT; copied BIGINT; deleted BIGINT; kept_after BIGINT;
BEGIN
  ALTER TABLE "compatibility_operations" DISABLE TRIGGER compatibility_receipt_immutable;
  SELECT count(*) FILTER (WHERE "resourceKind" NOT IN ('CATALOG_DELETE', 'STORE_CREATE', 'STORE_PUBLICATION', 'STORE_FEATURED', 'STORE_CATEGORIES', 'BUSINESS_PROFILE', 'BUSINESS_LOGO')),
         count(*) FILTER (WHERE "resourceKind" IN ('CATALOG_DELETE', 'STORE_CREATE', 'STORE_PUBLICATION', 'STORE_FEATURED', 'STORE_CATEGORIES', 'BUSINESS_PROFILE', 'BUSINESS_LOGO'))
    INTO kept_before, moving FROM "compatibility_operations";
  SELECT count(*) INTO of_closed FROM "compatibility_operations" o JOIN "users" u ON u.id = o."ownerId"
   WHERE u."closedAt" IS NOT NULL AND o."resourceKind" IN ('CATALOG_DELETE', 'STORE_CREATE', 'STORE_PUBLICATION', 'STORE_FEATURED', 'STORE_CATEGORIES', 'BUSINESS_PROFILE', 'BUSINESS_LOGO');
  SELECT count(*) INTO copied FROM "store_operations";
  DELETE FROM "compatibility_operations"
   WHERE "resourceKind" IN ('CATALOG_DELETE', 'STORE_CREATE', 'STORE_PUBLICATION', 'STORE_FEATURED', 'STORE_CATEGORIES', 'BUSINESS_PROFILE', 'BUSINESS_LOGO');
  GET DIAGNOSTICS deleted = ROW_COUNT;
  SELECT count(*) INTO kept_after FROM "compatibility_operations";
  IF deleted <> moving OR deleted <> copied + of_closed OR kept_after <> kept_before THEN
    RAISE EXCEPTION 'C7B_RECEIPT_COUNTS moving=% copied=% closed=% deleted=% kept_before=% kept_after=%', moving, copied, of_closed, deleted, kept_before, kept_after;
  END IF;
  ALTER TABLE "compatibility_operations" ENABLE TRIGGER compatibility_receipt_immutable;
END $$;

-- An API published before C-7b would keep writing store receipts here, where they could never be deleted. It is refused instead.
CREATE FUNCTION compatibility_operations_no_store_receipts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'STORE_RECEIPT_MOVED' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER compatibility_operations_no_store_receipts BEFORE INSERT ON "compatibility_operations" FOR EACH ROW
  WHEN (NEW."resourceKind" IN ('CATALOG_DELETE', 'STORE_CREATE', 'STORE_PUBLICATION', 'STORE_FEATURED', 'STORE_CATEGORIES', 'BUSINESS_PROFILE', 'BUSINESS_LOGO'))
  EXECUTE FUNCTION compatibility_operations_no_store_receipts();

COMMIT;
