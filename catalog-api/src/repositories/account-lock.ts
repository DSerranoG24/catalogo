import type { Prisma } from "@prisma/client";
import { authorIn, closedBusinessError } from "../config/business-context";

/**
 * Single lock order for every operation that moves money or stock (docs/sales-payments-cartera-contract.md, 15.A;
 * Agents.md). One account at a time per owner:
 *
 *   1. pg_advisory_xact_lock(hashtext('account-money-v1'), hashtext(ownerId))   <- this helper, always first
 *   2. businesses and the membership of who acts, FOR SHARE: an open business and an active member (A-1b) <- this helper
 *   3. other per-owner advisory locks (inventory-identity-v1, ...)
 *   4. rows FOR UPDATE, by kind and then by id: order -> customer -> sale -> warranty claim (I-6) -> service order (F4-1) -> supplier -> purchase -> supplier opening debt (F2c-1) -> expense rows -> batch -> inventory items -> units (I-5a)
 *
 * Account closure takes step 1 and then its own orders -> catalogs -> users FOR UPDATE (accountClosureMoneyLock).
 * Since A-1a that update of users closes the business too (trigger user_closes_business): always users, then businesses.
 * Whoever changes a member (closure today, A-2 later) takes step 1 of that business first: when it answers, no money operation of that person is halfway.
 * The users row cannot come first for closure: guard_closed_catalog_write takes users FOR SHARE after the order or
 * catalog row in quotations, order status, anonymization, public orders and catalog edits. The advisory lock is the
 * common point before any row, so closure and order conversion (which locks the business before the order) serialize there.
 */
export async function lockAccountForMoney(tx: Prisma.TransactionClient, ownerId: string) {
  await accountClosureMoneyLock(tx, ownerId);
  await lockInventoryOwner(tx, ownerId);
}

/**
 * Step 2 alone: the open business and the active membership of the person of the session, FOR SHARE. Closure and a deactivation update those rows; a stale
 * request waits for them and is refused. Both rows are locked, so that a request that waited sees the membership as it was left.
 *
 * A-1c: here the transaction also says who acts (app.actor_id, only until it ends), and every row it writes in the tables with "actorId" takes it
 * by default (docs/business-contract.md, 8). Every write of those tables passes by here first: none has to remember the author.
 */
export async function lockInventoryOwner(tx: Prisma.TransactionClient, userId: string) {
  const open = await tx.$queryRaw<{ id: string }[]>`SELECT b.id, set_config('app.actor_id', m."userId", true) FROM businesses b JOIN business_members m ON m."businessId" = b.id AND m."userId" = ${authorIn(userId)} AND m.status = 'ACTIVE'
    WHERE b.id = ${userId} AND b."closedAt" IS NULL FOR SHARE OF b, m`;
  if (!open.length) throw closedBusinessError(userId);
}

/** The same check for a READ ONLY transaction, which cannot lock rows. */
export async function requireOpenBusiness(tx: Prisma.TransactionClient, businessId: string) {
  if (!await tx.businessMember.findFirst({ where: { businessId, userId: authorIn(businessId), status: "ACTIVE", business: { closedAt: null } }, select: { id: true } })) throw closedBusinessError(businessId);
}

/** Step 1 only, for account closure, which then locks orders -> catalogs -> users FOR UPDATE. */
export async function accountClosureMoneyLock(tx: Prisma.TransactionClient, ownerId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('account-money-v1'), hashtext(${ownerId}))`;
}
