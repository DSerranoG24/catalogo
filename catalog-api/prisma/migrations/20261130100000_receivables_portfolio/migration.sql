-- Cartera por cobrar F2-1 (docs/sales-payments-cartera-contract.md, sections 3.4-3.6, 5.5, 5.6 and 19). Schema only:
-- no API, no UI, the fiado switch stays off. Additive, one transaction:
--   1 enum value (RECEIPT_ALLOCATION) and 1 enum (OpeningDebtStatus);
--   "customers"."creditLimit" (nullable); 3 new tables: customer_opening_debts, customer_receipts and
--   receivable_due_date_changes;
--   the sale ledger gains openingDebtId and receiptId (saleId becomes nullable: exactly one document per entry);
--   the customer credit ledger gains openingDebtId;
--   CHECKs, composite FKs per owner (ON DELETE RESTRICT), indexes to list the portfolio, append-only and insert guards,
--   and deferred invariants (document balance, receipt = sum of its parts, due date changed only with its record).
-- No row is rewritten and no existing column becomes required: the published API and frontend keep working.
-- PostgreSQL cannot use an enum value added by ALTER TYPE ... ADD VALUE inside the same transaction, so every CHECK
-- that names RECEIPT_ALLOCATION compares "kind"::text. Function bodies run after COMMIT and may name it directly.
BEGIN;
-- Fail fast instead of queueing behind a long transaction (ALTER TABLE takes ACCESS EXCLUSIVE until COMMIT).
SET LOCAL lock_timeout = '5s';

-- AlterEnum
ALTER TYPE "SalePaymentEntryKind" ADD VALUE 'RECEIPT_ALLOCATION';

-- CreateEnum
CREATE TYPE "OpeningDebtStatus" AS ENUM ('ACTIVE', 'VOIDED');

-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "creditLimit" BIGINT;

-- AlterTable
ALTER TABLE "sale_payment_entries" ADD COLUMN     "openingDebtId" TEXT,
ADD COLUMN     "receiptId" TEXT,
ALTER COLUMN "saleId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "customer_credit_entries" ADD COLUMN     "openingDebtId" TEXT;

-- CreateTable
CREATE TABLE "customer_opening_debts" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "dueDate" DATE NOT NULL,
    "note" VARCHAR(300),
    "status" "OpeningDebtStatus" NOT NULL DEFAULT 'ACTIVE',
    "voidedAt" TIMESTAMP(3),
    "voidReason" VARCHAR(300),
    "version" INTEGER NOT NULL DEFAULT 1,
    "operationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_opening_debts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_receipts" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "method" "SalePaymentMethod" NOT NULL,
    "methodNote" VARCHAR(80),
    "reference" VARCHAR(100),
    "cashReceived" BIGINT,
    "receivedOn" DATE NOT NULL,
    "targetSaleId" TEXT,
    "targetOpeningDebtId" TEXT,
    "operationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "receivable_due_date_changes" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "saleId" TEXT,
    "openingDebtId" TEXT,
    "previousDueDate" DATE NOT NULL,
    "newDueDate" DATE NOT NULL,
    "reason" VARCHAR(300) NOT NULL,
    "operationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "receivable_due_date_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "customer_opening_debts_ownerId_customerId_dueDate_idx" ON "customer_opening_debts"("ownerId", "customerId", "dueDate");

-- CreateIndex
CREATE UNIQUE INDEX "customer_opening_debts_id_ownerId_key" ON "customer_opening_debts"("id", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "customer_opening_debts_id_customerId_key" ON "customer_opening_debts"("id", "customerId");

-- CreateIndex
CREATE UNIQUE INDEX "customer_opening_debts_ownerId_operationId_key" ON "customer_opening_debts"("ownerId", "operationId");

-- CreateIndex
CREATE INDEX "customer_receipts_ownerId_customerId_createdAt_idx" ON "customer_receipts"("ownerId", "customerId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "customer_receipts_id_ownerId_key" ON "customer_receipts"("id", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "customer_receipts_ownerId_operationId_key" ON "customer_receipts"("ownerId", "operationId");

-- CreateIndex
CREATE INDEX "receivable_due_date_changes_ownerId_saleId_createdAt_idx" ON "receivable_due_date_changes"("ownerId", "saleId", "createdAt");

-- CreateIndex
CREATE INDEX "receivable_due_date_changes_ownerId_openingDebtId_createdAt_idx" ON "receivable_due_date_changes"("ownerId", "openingDebtId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "receivable_due_date_changes_ownerId_operationId_key" ON "receivable_due_date_changes"("ownerId", "operationId");

-- CreateIndex
CREATE INDEX "sale_payment_entries_ownerId_openingDebtId_createdAt_idx" ON "sale_payment_entries"("ownerId", "openingDebtId", "createdAt");

-- CreateIndex
CREATE INDEX "sale_payment_entries_receiptId_ownerId_idx" ON "sale_payment_entries"("receiptId", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "sale_payment_entries_id_openingDebtId_key" ON "sale_payment_entries"("id", "openingDebtId");

-- CreateIndex
CREATE UNIQUE INDEX "sale_payment_entries_ownerId_operationId_openingDebtId_posi_key" ON "sale_payment_entries"("ownerId", "operationId", "openingDebtId", "position");

-- CreateIndex
CREATE INDEX "customer_credit_entries_openingDebtId_ownerId_idx" ON "customer_credit_entries"("openingDebtId", "ownerId");

-- AddForeignKey
ALTER TABLE "customer_opening_debts" ADD CONSTRAINT "customer_opening_debts_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_opening_debts" ADD CONSTRAINT "customer_opening_debts_customerId_ownerId_fkey" FOREIGN KEY ("customerId", "ownerId") REFERENCES "customers"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_customerId_ownerId_fkey" FOREIGN KEY ("customerId", "ownerId") REFERENCES "customers"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_targetSaleId_ownerId_fkey" FOREIGN KEY ("targetSaleId", "ownerId") REFERENCES "Sale"("id", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_targetOpeningDebtId_customerId_fkey" FOREIGN KEY ("targetOpeningDebtId", "customerId") REFERENCES "customer_opening_debts"("id", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "receivable_due_date_changes" ADD CONSTRAINT "receivable_due_date_changes_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receivable_due_date_changes" ADD CONSTRAINT "receivable_due_date_changes_saleId_ownerId_fkey" FOREIGN KEY ("saleId", "ownerId") REFERENCES "Sale"("id", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "receivable_due_date_changes" ADD CONSTRAINT "receivable_due_date_changes_openingDebtId_ownerId_fkey" FOREIGN KEY ("openingDebtId", "ownerId") REFERENCES "customer_opening_debts"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sale_payment_entries" ADD CONSTRAINT "sale_payment_entries_openingDebtId_ownerId_fkey" FOREIGN KEY ("openingDebtId", "ownerId") REFERENCES "customer_opening_debts"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sale_payment_entries" ADD CONSTRAINT "sale_payment_entries_receiptId_ownerId_fkey" FOREIGN KEY ("receiptId", "ownerId") REFERENCES "customer_receipts"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sale_payment_entries" ADD CONSTRAINT "sale_payment_entries_reversesEntryId_openingDebtId_fkey" FOREIGN KEY ("reversesEntryId", "openingDebtId") REFERENCES "sale_payment_entries"("id", "openingDebtId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "customer_credit_entries" ADD CONSTRAINT "customer_credit_entries_openingDebtId_customerId_fkey" FOREIGN KEY ("openingDebtId", "customerId") REFERENCES "customer_opening_debts"("id", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT;



-- ---- Rules Prisma cannot represent ----

-- Credit limit (cupo): NULL = no limit; 0 to 1e12 COP. Exceeding it only warns (contract decision 5).
ALTER TABLE "customers" ADD CONSTRAINT "customers_creditLimit_check" CHECK (
  "creditLimit" IS NULL OR ("creditLimit" >= 0 AND "creditLimit" <= 1000000000000));

-- Opening debt (deuda inicial, contract 3.5): amount never edited; ACTIVE or VOIDED (terminal, with reason).
ALTER TABLE "customer_opening_debts" ADD CONSTRAINT "customer_opening_debts_valid_check" CHECK (
  "amount" > 0 AND "amount" <= 1000000000000
  AND "dueDate" BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'
  AND ("note" IS NULL OR length(btrim("note")) BETWEEN 1 AND 300)
  AND "version" > 0
  AND length("operationId") BETWEEN 1 AND 64
  AND (("status" = 'ACTIVE') = ("voidedAt" IS NULL))
  AND (("status" = 'ACTIVE') = ("voidReason" IS NULL))
  AND ("voidReason" IS NULL OR length(btrim("voidReason")) BETWEEN 3 AND 300));

-- Receipt (abono, contract 3.4): money received from a customer for its debt, split into RECEIPT_ALLOCATION entries.
-- At most one chosen document; none = oldest due date first.
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_valid_check" CHECK (
  "amount" > 0 AND "amount" <= 1000000000000
  AND length("operationId") BETWEEN 1 AND 64
  AND (("method" = 'OTHER') = ("methodNote" IS NOT NULL))
  AND ("methodNote" IS NULL OR length(btrim("methodNote")) BETWEEN 3 AND 80)
  AND ("reference" IS NULL OR length(btrim("reference")) BETWEEN 1 AND 100)
  AND ("cashReceived" IS NULL OR ("method" = 'CASH' AND "cashReceived" >= "amount" AND "cashReceived" <= 1000000000000))
  AND "receivedOn" >= DATE '2000-01-01'
  AND ("targetSaleId" IS NULL OR "targetOpeningDebtId" IS NULL));

-- Due date change (contract 3.6, decision 4): one document, a real change and a reason.
ALTER TABLE "receivable_due_date_changes" ADD CONSTRAINT "receivable_due_date_changes_valid_check" CHECK (
  ("saleId" IS NULL) <> ("openingDebtId" IS NULL)
  AND "previousDueDate" BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'
  AND "newDueDate" BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'
  AND "previousDueDate" <> "newDueDate"
  AND length(btrim("reason")) BETWEEN 3 AND 300
  AND length("operationId") BETWEEN 1 AND 64);

-- Sale ledger: every entry belongs to exactly one document, a sale or an opening debt.
ALTER TABLE "sale_payment_entries" ADD CONSTRAINT "sale_payment_entries_document_check" CHECK (
  ("saleId" IS NULL) <> ("openingDebtId" IS NULL));
-- Columns allowed per kind (replaces the F2a-1 rule with RECEIPT_ALLOCATION: the part of a receipt applied to this
-- document; its method lives on the receipt). Only RECEIPT_ALLOCATION carries receiptId; its reversal is found
-- through reversesEntryId.
ALTER TABLE "sale_payment_entries" DROP CONSTRAINT "sale_payment_entries_kind_check";
ALTER TABLE "sale_payment_entries" ADD CONSTRAINT "sale_payment_entries_kind_check" CHECK (
  ("receiptId" IS NOT NULL) = ("kind"::text = 'RECEIPT_ALLOCATION')
  AND (
       ("kind"::text = 'PAYMENT' AND "method" IS NOT NULL AND "creditEntryId" IS NULL AND "reversesEntryId" IS NULL AND "reason" IS NULL)
    OR ("kind"::text = 'SALE_REFUND' AND "method" IS NOT NULL AND "creditEntryId" IS NULL AND "reversesEntryId" IS NULL)
    OR ("kind"::text IN ('CREDIT_USE', 'EXCESS_TO_CREDIT') AND "method" IS NULL AND "reference" IS NULL AND "creditEntryId" IS NOT NULL
        AND "reversesEntryId" IS NULL AND "reason" IS NULL)
    OR ("kind"::text = 'RECEIPT_ALLOCATION' AND "method" IS NULL AND "reference" IS NULL AND "creditEntryId" IS NULL
        AND "reversesEntryId" IS NULL AND "reason" IS NULL)
    OR ("kind"::text = 'REVERSAL' AND "method" IS NULL AND "reference" IS NULL AND "reversesEntryId" IS NOT NULL AND "reason" IS NOT NULL)));

-- Customer credit ledger: FROM_SALE and USED name exactly one document (a sale or, from F2-1, an opening debt:
-- crossing the credit balance against it, or the net paid of a voided one). REFUND names none.
ALTER TABLE "customer_credit_entries" DROP CONSTRAINT "customer_credit_entries_kind_check";
ALTER TABLE "customer_credit_entries" ADD CONSTRAINT "customer_credit_entries_kind_check" CHECK (
     ("kind" IN ('FROM_SALE', 'USED') AND ("saleId" IS NULL) <> ("openingDebtId" IS NULL) AND "method" IS NULL AND "reference" IS NULL
      AND "reversesEntryId" IS NULL AND "reason" IS NULL)
  OR ("kind" = 'REFUND' AND "saleId" IS NULL AND "openingDebtId" IS NULL AND "method" IS NOT NULL AND "reversesEntryId" IS NULL)
  OR ("kind" = 'REVERSAL' AND ("saleId" IS NULL OR "openingDebtId" IS NULL) AND "method" IS NULL AND "reference" IS NULL
      AND "reversesEntryId" IS NOT NULL AND "reason" IS NOT NULL));

-- Portfolio lists: delivered TRACKED sales by due date, for the account and per customer (LEGACY sales never enter).
-- The balance is derived from the ledger (contract section 2), read per document through its ledger index.
CREATE INDEX "Sale_receivables_due_idx" ON "Sale"("userId", "paymentDueDate", "id")
  WHERE "paymentMode" = 'TRACKED' AND "status" = 'DELIVERED';
CREATE INDEX "Sale_receivables_customer_due_idx" ON "Sale"("userId", "customerId", "paymentDueDate", "id")
  WHERE "paymentMode" = 'TRACKED' AND "status" = 'DELIVERED';
-- Active opening debts by due date for the account.
CREATE INDEX "customer_opening_debts_active_due_idx" ON "customer_opening_debts"("ownerId", "dueDate", "id")
  WHERE "status" = 'ACTIVE';

-- Append-only: receipts and due date changes are never updated, deleted or truncated (contract 3.4 and 3.6).
CREATE TRIGGER customer_receipts_append_only BEFORE UPDATE OR DELETE ON "customer_receipts"
  FOR EACH ROW EXECUTE FUNCTION money_append_only_guard();
CREATE TRIGGER customer_receipts_no_truncate BEFORE TRUNCATE ON "customer_receipts"
  FOR EACH STATEMENT EXECUTE FUNCTION money_append_only_guard();
CREATE TRIGGER receivable_due_date_changes_append_only BEFORE UPDATE OR DELETE ON "receivable_due_date_changes"
  FOR EACH ROW EXECUTE FUNCTION money_append_only_guard();
CREATE TRIGGER receivable_due_date_changes_no_truncate BEFORE TRUNCATE ON "receivable_due_date_changes"
  FOR EACH STATEMENT EXECUTE FUNCTION money_append_only_guard();
CREATE TRIGGER customer_opening_debts_no_truncate BEFORE TRUNCATE ON "customer_opening_debts"
  FOR EACH STATEMENT EXECUTE FUNCTION money_append_only_guard();

-- Opening debt: never deleted; only its due date changes (with its record) and ACTIVE -> VOIDED (terminal). Every
-- change raises the version, which the API compares with expectedVersion.
CREATE FUNCTION customer_opening_debt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'OPENING_DEBT_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."ownerId" IS DISTINCT FROM OLD."ownerId" OR NEW."customerId" IS DISTINCT FROM OLD."customerId"
     OR NEW."amount" IS DISTINCT FROM OLD."amount" OR NEW."note" IS DISTINCT FROM OLD."note"
     OR NEW."operationId" IS DISTINCT FROM OLD."operationId" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'OPENING_DEBT_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'VOIDED' THEN
    RAISE EXCEPTION 'OPENING_DEBT_VOIDED' USING ERRCODE = '23514';
  END IF;
  IF NEW."version" <= OLD."version" THEN
    RAISE EXCEPTION 'OPENING_DEBT_VERSION' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customer_opening_debt_guard BEFORE UPDATE OR DELETE ON "customer_opening_debts"
  FOR EACH ROW EXECUTE FUNCTION customer_opening_debt_guard();

-- Receipt insert: never dated in the future (Bogotá); a chosen sale is a delivered TRACKED sale of the same customer,
-- a chosen opening debt is active (its customer is enforced by the composite FK).
CREATE FUNCTION customer_receipt_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target RECORD;
BEGIN
  IF NEW."receivedOn" > (now() AT TIME ZONE 'America/Bogota')::date THEN
    RAISE EXCEPTION 'RECEIPT_DATE_IN_FUTURE' USING ERRCODE = '23514';
  END IF;
  IF NEW."targetSaleId" IS NOT NULL THEN
    SELECT "status"::text AS status, "paymentMode"::text AS mode, "customerId" INTO target FROM "Sale" WHERE "id" = NEW."targetSaleId";
    IF target.mode IS DISTINCT FROM 'TRACKED' OR target.status IS DISTINCT FROM 'DELIVERED' OR target."customerId" IS DISTINCT FROM NEW."customerId" THEN
      RAISE EXCEPTION 'RECEIPT_TARGET_INVALID' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."targetOpeningDebtId" IS NOT NULL
     AND (SELECT "status"::text FROM "customer_opening_debts" WHERE "id" = NEW."targetOpeningDebtId") IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'RECEIPT_TARGET_INVALID' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customer_receipts_insert_guard BEFORE INSERT ON "customer_receipts"
  FOR EACH ROW EXECUTE FUNCTION customer_receipt_insert_guard();

-- Due date change insert: a delivered TRACKED sale or an active opening debt.
CREATE FUNCTION receivable_due_date_change_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."saleId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Sale" WHERE "id" = NEW."saleId" AND "paymentMode" = 'TRACKED' AND "status" = 'DELIVERED') THEN
    RAISE EXCEPTION 'DUE_DATE_CHANGE_INVALID' USING ERRCODE = '23514';
  END IF;
  IF NEW."openingDebtId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "customer_opening_debts" WHERE "id" = NEW."openingDebtId" AND "status" = 'ACTIVE') THEN
    RAISE EXCEPTION 'DUE_DATE_CHANGE_INVALID' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER receivable_due_date_changes_insert_guard BEFORE INSERT ON "receivable_due_date_changes"
  FOR EACH ROW EXECUTE FUNCTION receivable_due_date_change_insert_guard();

-- Sale ledger insert rules (replaces F2a-1). Sales: as before (only TRACKED, non-draft; SALE_REFUND only without a
-- customer). Opening debts: paid with receipts and credit balance; voiding moves the net paid to the credit balance
-- (EXCESS_TO_CREDIT); a voided debt takes no new payment. RECEIPT_ALLOCATION: the receipt's customer is the
-- document's customer, a sale must be DELIVERED (the debt is born at delivery), and a receipt with a chosen document
-- only goes to it. Reversals and credit pairing as before, per document.
CREATE OR REPLACE FUNCTION sale_payment_entry_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE doc RECORD; reversed RECORD; credit RECORD; receipt RECORD;
BEGIN
  IF NEW."saleId" IS NOT NULL THEN
    SELECT "status"::text AS status, "paymentMode"::text AS mode, "customerId" INTO doc FROM "Sale" WHERE "id" = NEW."saleId";
    IF doc.mode IS DISTINCT FROM 'TRACKED' OR doc.status = 'DRAFT' THEN
      RAISE EXCEPTION 'SALE_PAYMENTS_NOT_TRACKED' USING ERRCODE = '23514';
    END IF;
    IF NEW."kind"::text = 'SALE_REFUND' AND doc."customerId" IS NOT NULL THEN
      RAISE EXCEPTION 'SALE_REFUND_REQUIRES_NO_CUSTOMER' USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT "status"::text AS status, "customerId" INTO doc FROM "customer_opening_debts" WHERE "id" = NEW."openingDebtId";
    IF NEW."kind"::text NOT IN ('RECEIPT_ALLOCATION', 'CREDIT_USE', 'EXCESS_TO_CREDIT', 'REVERSAL') THEN
      RAISE EXCEPTION 'OPENING_DEBT_ENTRY_INVALID' USING ERRCODE = '23514';
    END IF;
    IF doc.status = 'VOIDED' AND NEW."kind"::text IN ('RECEIPT_ALLOCATION', 'CREDIT_USE') THEN
      RAISE EXCEPTION 'OPENING_DEBT_VOIDED' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."kind"::text = 'RECEIPT_ALLOCATION' THEN
    SELECT "customerId", "targetSaleId", "targetOpeningDebtId" INTO receipt FROM "customer_receipts" WHERE "id" = NEW."receiptId";
    IF receipt."customerId" IS DISTINCT FROM doc."customerId"
       OR (NEW."saleId" IS NOT NULL AND doc.status <> 'DELIVERED')
       OR (receipt."targetSaleId" IS NOT NULL AND receipt."targetSaleId" IS DISTINCT FROM NEW."saleId")
       OR (receipt."targetOpeningDebtId" IS NOT NULL AND receipt."targetOpeningDebtId" IS DISTINCT FROM NEW."openingDebtId") THEN
      RAISE EXCEPTION 'RECEIPT_ALLOCATION_INVALID' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."kind"::text = 'REVERSAL' THEN
    SELECT "kind"::text AS kind, "amount", "creditEntryId" INTO reversed FROM "sale_payment_entries" WHERE "id" = NEW."reversesEntryId";
    IF reversed.kind = 'REVERSAL' OR reversed."amount" <> NEW."amount"
       OR (reversed."creditEntryId" IS NULL) <> (NEW."creditEntryId" IS NULL) THEN
      RAISE EXCEPTION 'SALE_PAYMENT_REVERSAL_INVALID' USING ERRCODE = '23514';
    END IF;
    IF NEW."creditEntryId" IS NOT NULL THEN
      SELECT "kind"::text AS kind, "reversesEntryId" INTO credit FROM "customer_credit_entries" WHERE "id" = NEW."creditEntryId";
      IF credit.kind <> 'REVERSAL' OR credit."reversesEntryId" IS DISTINCT FROM reversed."creditEntryId" THEN
        RAISE EXCEPTION 'SALE_PAYMENT_CREDIT_MISMATCH' USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSIF NEW."creditEntryId" IS NOT NULL THEN
    SELECT "kind"::text AS kind, "amount", "saleId", "openingDebtId", "customerId" INTO credit FROM "customer_credit_entries" WHERE "id" = NEW."creditEntryId";
    IF credit.kind <> (CASE NEW."kind"::text WHEN 'CREDIT_USE' THEN 'USED' ELSE 'FROM_SALE' END)
       OR credit."amount" <> NEW."amount" OR credit."saleId" IS DISTINCT FROM NEW."saleId"
       OR credit."openingDebtId" IS DISTINCT FROM NEW."openingDebtId"
       OR credit."customerId" IS DISTINCT FROM doc."customerId" THEN
      RAISE EXCEPTION 'SALE_PAYMENT_CREDIT_MISMATCH' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Customer credit insert rules (replaces F2a-1): a reversal names the same document as the entry it undoes.
CREATE OR REPLACE FUNCTION customer_credit_entry_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE reversed RECORD;
BEGIN
  IF NEW."kind" = 'REVERSAL' THEN
    SELECT "kind", "amount", "saleId", "openingDebtId" INTO reversed FROM "customer_credit_entries" WHERE "id" = NEW."reversesEntryId";
    IF reversed."kind" = 'REVERSAL' OR reversed."amount" <> NEW."amount" OR NEW."saleId" IS DISTINCT FROM reversed."saleId"
       OR NEW."openingDebtId" IS DISTINCT FROM reversed."openingDebtId" THEN
      RAISE EXCEPTION 'CUSTOMER_CREDIT_REVERSAL_INVALID' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Net paid of one document (contract 5.1): PAYMENT, CREDIT_USE and RECEIPT_ALLOCATION add; EXCESS_TO_CREDIT and
-- SALE_REFUND subtract; a REVERSAL counts against the entry it undoes.
CREATE FUNCTION receivable_entry_signed(kind TEXT, reversed_kind TEXT, amount BIGINT) RETURNS NUMERIC LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN kind IN ('PAYMENT', 'CREDIT_USE', 'RECEIPT_ALLOCATION') THEN amount
    WHEN kind IN ('EXCESS_TO_CREDIT', 'SALE_REFUND') THEN -amount
    WHEN reversed_kind IN ('PAYMENT', 'CREDIT_USE', 'RECEIPT_ALLOCATION') THEN -amount
    ELSE amount END::numeric
$$;

-- Balance of one TRACKED sale at commit (replaces F2a-1 to count RECEIPT_ALLOCATION; the rest is unchanged).
CREATE OR REPLACE FUNCTION sale_payment_balance_check(sid TEXT) RETURNS void LANGUAGE plpgsql AS $$
DECLARE sale RECORD; returned NUMERIC; effective NUMERIC; paid NUMERIC;
BEGIN
  SELECT "status", "paymentMode", "customerId", "total" INTO sale FROM "Sale" WHERE "id" = sid;
  IF sale."paymentMode" IS DISTINCT FROM 'TRACKED' THEN RETURN; END IF;
  SELECT coalesce(sum((l."unitPrice" - l."unitDiscount") * rl."receivedQuantity"), 0) INTO returned
    FROM "SaleReturnLine" rl JOIN "SaleReturn" r ON r."id" = rl."returnId" JOIN "SaleLine" l ON l."id" = rl."saleLineId"
   WHERE r."saleId" = sid;
  effective := CASE WHEN sale."status" IN ('CANCELLED', 'RETURNED') THEN 0 ELSE sale."total" - returned END;
  SELECT coalesce(sum(receivable_entry_signed(e."kind"::text, o."kind"::text, e."amount")), 0) INTO paid
    FROM "sale_payment_entries" e LEFT JOIN "sale_payment_entries" o ON o."id" = e."reversesEntryId"
   WHERE e."saleId" = sid;
  IF paid < 0 OR paid > sale."total" OR (sale."customerId" IS NOT NULL AND paid > effective) THEN
    RAISE EXCEPTION 'SALE_PAYMENT_BALANCE_INVALID' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM "sale_payment_entries" e JOIN "customer_credit_entries" c ON c."id" = e."creditEntryId"
              WHERE e."saleId" = sid AND e."kind" IN ('CREDIT_USE', 'EXCESS_TO_CREDIT')
                AND c."customerId" IS DISTINCT FROM sale."customerId"
                AND NOT EXISTS (SELECT 1 FROM "sale_payment_entries" r WHERE r."reversesEntryId" = e."id")) THEN
    RAISE EXCEPTION 'SALE_PAYMENT_CUSTOMER_MISMATCH' USING ERRCODE = '23514';
  END IF;
END $$;

-- Balance of one opening debt at commit (contract 3.5): effective = amount, 0 once VOIDED; 0 <= paid <= effective.
-- A receipt or credit use above the debt is rejected; voiding requires the net paid to move to the credit balance.
CREATE FUNCTION opening_debt_balance_check(did TEXT) RETURNS void LANGUAGE plpgsql AS $$
DECLARE debt RECORD; paid NUMERIC; effective NUMERIC;
BEGIN
  SELECT "status"::text AS status, "amount" INTO debt FROM "customer_opening_debts" WHERE "id" = did;
  IF NOT FOUND THEN RETURN; END IF;
  effective := CASE WHEN debt.status = 'VOIDED' THEN 0 ELSE debt."amount" END;
  SELECT coalesce(sum(receivable_entry_signed(e."kind"::text, o."kind"::text, e."amount")), 0) INTO paid
    FROM "sale_payment_entries" e LEFT JOIN "sale_payment_entries" o ON o."id" = e."reversesEntryId"
   WHERE e."openingDebtId" = did;
  IF paid < 0 OR paid > effective THEN
    RAISE EXCEPTION 'OPENING_DEBT_BALANCE_INVALID' USING ERRCODE = '23514';
  END IF;
END $$;

-- Dispatcher of the deferred balance triggers (replaces F2a-1): ledger rows check their document.
CREATE OR REPLACE FUNCTION sale_payment_balance_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'sale_payment_entries' AND to_jsonb(NEW) ->> 'openingDebtId' IS NOT NULL THEN
    PERFORM opening_debt_balance_check(to_jsonb(NEW) ->> 'openingDebtId');
    RETURN NULL;
  END IF;
  PERFORM sale_payment_balance_check(CASE TG_TABLE_NAME
    WHEN 'sale_payment_entries' THEN to_jsonb(NEW) ->> 'saleId'
    WHEN 'Sale' THEN to_jsonb(NEW) ->> 'id'
    ELSE (SELECT r."saleId" FROM "SaleReturn" r WHERE r."id" = to_jsonb(NEW) ->> 'returnId') END);
  RETURN NULL;
END $$;

CREATE FUNCTION opening_debt_balance_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM opening_debt_balance_check(NEW."id");
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER customer_opening_debts_balance AFTER UPDATE OF "status" ON "customer_opening_debts"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION opening_debt_balance_trigger();

-- Customer credit balance at commit (replaces F2a-1): never negative, and every entry with a document is paired
-- with an entry of that document's ledger.
CREATE OR REPLACE FUNCTION customer_credit_balance_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE balance NUMERIC;
BEGIN
  SELECT coalesce(sum(CASE
      WHEN c."kind" = 'FROM_SALE' THEN c."amount"
      WHEN c."kind" IN ('USED', 'REFUND') THEN -c."amount"
      WHEN o."kind" = 'FROM_SALE' THEN -c."amount"
      ELSE c."amount" END), 0) INTO balance
    FROM "customer_credit_entries" c LEFT JOIN "customer_credit_entries" o ON o."id" = c."reversesEntryId"
   WHERE c."customerId" = NEW."customerId";
  IF balance < 0 THEN RAISE EXCEPTION 'CUSTOMER_CREDIT_NEGATIVE' USING ERRCODE = '23514'; END IF;
  IF (NEW."saleId" IS NOT NULL OR NEW."openingDebtId" IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM "sale_payment_entries" e WHERE e."creditEntryId" = NEW."id") THEN
    RAISE EXCEPTION 'CUSTOMER_CREDIT_UNPAIRED' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

-- Receipt at commit (invariant 7): amount = sum of its RECEIPT_ALLOCATION parts. Since every part keeps its document
-- within 0 <= paid <= effective, a receipt above what the customer owes cannot commit.
CREATE FUNCTION customer_receipt_allocation_check(rid TEXT) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT "amount" FROM "customer_receipts" WHERE "id" = rid) IS DISTINCT FROM
     (SELECT sum(e."amount") FROM "sale_payment_entries" e WHERE e."receiptId" = rid AND e."kind"::text = 'RECEIPT_ALLOCATION') THEN
    RAISE EXCEPTION 'RECEIPT_ALLOCATION_MISMATCH' USING ERRCODE = '23514';
  END IF;
END $$;
CREATE FUNCTION customer_receipt_allocation_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM customer_receipt_allocation_check(CASE TG_TABLE_NAME WHEN 'customer_receipts' THEN NEW."id" ELSE to_jsonb(NEW) ->> 'receiptId' END);
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER customer_receipts_allocation AFTER INSERT ON "customer_receipts"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer_receipt_allocation_trigger();
CREATE CONSTRAINT TRIGGER sale_payment_entries_receipt_allocation AFTER INSERT ON "sale_payment_entries"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."receiptId" IS NOT NULL) EXECUTE FUNCTION customer_receipt_allocation_trigger();

-- Due date changed only with its record (decision 4): setting it at delivery needs none; changing a set due date of
-- a sale or an opening debt needs a receivable_due_date_changes row with the same previous and new dates.
CREATE FUNCTION receivable_due_date_logged_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE old_date DATE; new_date DATE;
BEGIN
  IF TG_TABLE_NAME = 'Sale' THEN
    old_date := OLD."paymentDueDate"; new_date := NEW."paymentDueDate";
    IF NOT EXISTS (SELECT 1 FROM "receivable_due_date_changes" c WHERE c."saleId" = NEW."id"
                    AND c."previousDueDate" = old_date AND c."newDueDate" = new_date) THEN
      RAISE EXCEPTION 'DUE_DATE_CHANGE_UNLOGGED' USING ERRCODE = '23514';
    END IF;
  ELSE
    old_date := OLD."dueDate"; new_date := NEW."dueDate";
    IF NOT EXISTS (SELECT 1 FROM "receivable_due_date_changes" c WHERE c."openingDebtId" = NEW."id"
                    AND c."previousDueDate" = old_date AND c."newDueDate" = new_date) THEN
      RAISE EXCEPTION 'DUE_DATE_CHANGE_UNLOGGED' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER sale_due_date_logged AFTER UPDATE OF "paymentDueDate" ON "Sale"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD."paymentDueDate" IS NOT NULL AND NEW."paymentDueDate" IS DISTINCT FROM OLD."paymentDueDate")
  EXECUTE FUNCTION receivable_due_date_logged_trigger();
CREATE CONSTRAINT TRIGGER customer_opening_debts_due_date_logged AFTER UPDATE OF "dueDate" ON "customer_opening_debts"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW."dueDate" IS DISTINCT FROM OLD."dueDate")
  EXECUTE FUNCTION receivable_due_date_logged_trigger();

COMMIT;
