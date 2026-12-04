-- Ventas, V-1: price cut with a reason in Vender (docs/sales-contract.md 15). Additive, one transaction.
--   "SaleLine"."discountReason": why the price of a product line was cut (unitDiscount > 0), copied when the line is saved
--   (3 to 200 characters). "SaleLine"."discountReasonCode": the quick reason chosen, or OTHER when the text was typed.
--   The list price stays in "unitPrice" and the cut in "unitDiscount", as before: the final price is unitPrice - unitDiscount.
-- No rule here requires a reason: the published API saves discounts without one and must keep working while it is replaced.
-- The new API requires it (DISCOUNT_REASON_REQUIRED). No row is rewritten: both columns are nullable and NULL on every line.
BEGIN;
-- Fail fast instead of queueing behind a long transaction (ALTER TABLE takes ACCESS EXCLUSIVE until COMMIT).
SET LOCAL lock_timeout = '5s';

-- AlterTable (nullable: metadata only, no table rewrite)
ALTER TABLE "SaleLine" ADD COLUMN "discountReason" VARCHAR(200), ADD COLUMN "discountReasonCode" VARCHAR(30);

-- A reason is 3 to 200 characters, only on a line with a cut, never on a service line (its price is edited directly, I-7).
ALTER TABLE "SaleLine" ADD CONSTRAINT "SaleLine_discount_reason_check" CHECK (
  "discountReason" IS NULL OR (char_length(btrim("discountReason")) BETWEEN 3 AND 200 AND "unitDiscount" > 0 AND "listPrice" IS NULL));
-- The code is one of the quick reasons (or OTHER) and always comes with its text.
ALTER TABLE "SaleLine" ADD CONSTRAINT "SaleLine_discount_reason_code_check" CHECK (
  "discountReasonCode" IS NULL OR ("discountReasonCode" IN ('NEGOTIATION', 'FREQUENT_CUSTOMER', 'PRODUCT_DETAIL', 'OTHER') AND "discountReason" IS NOT NULL));

COMMIT;
