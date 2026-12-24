import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import type { CreateCustomerInput, UpdateCustomerInput, CustomerListQuery } from "../schemas/customer.schema";
import { lockInventoryOwner } from "./account-lock";
import { recordActivity } from "./business-activity";

export const CUSTOMER_PAGE_SIZE = 25;
export function customerListWhere(ownerId: string, query: CustomerListQuery): Prisma.CustomerWhereInput {
  const term = query.q.replace(/[\\%_]/g, "\\$&");
  const phone = /^\+?[0-9() .-]+$/.test(query.q) ? query.q.replace(/[^0-9]/g, "") : "";
  return {
    ownerId,
    ...(query.status === "active" ? { archivedAt: null } : query.status === "archived" ? { archivedAt: { not: null } } : {}),
    ...(term ? { OR: [
      { fullName: { contains: term, mode: "insensitive" } },
      ...(phone ? [{ phone: { contains: phone } }] : []),
    ] } : {}),
  };
}

async function phoneMatch(tx: Prisma.TransactionClient, ownerId: string, phone: string, excludeId?: string) {
  // Serialize equal phone writes so concurrent creates also receive the advisory warning.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"customer-phone-v1:" + ownerId}), hashtext(${phone}))`;
  return Boolean(await tx.customer.findFirst({
    where: { ownerId, phone, ...(excludeId ? { id: { not: excludeId } } : {}) }, select: { id: true },
  }));
}

/**
 * customers."creditLimit" (F2-1) is a BigInt, which JSON cannot carry: every customer that reaches a response goes
 * through presentCustomer, which writes it as a string (null = no limit). Since F2-2 it is part of every customer
 * response; the sales routes write it as a string with the rest of their BigInts.
 */
export function presentCustomer<T extends { creditLimit: bigint | null }>(customer: T): Omit<T, "creditLimit"> & { creditLimit: string | null } {
  return { ...customer, creditLimit: customer.creditLimit === null ? null : customer.creditLimit.toString() };
}

export function makeCustomerRepository(database = prisma) {
  return {
    async create(ownerId: string, input: CreateCustomerInput) {
      return database.$transaction(async tx => {
        await lockInventoryOwner(tx, ownerId);
        const duplicatePhone = await phoneMatch(tx, ownerId, input.phone);
        const customer = await tx.customer.create({ data: {
          ownerId, fullName: input.fullName, phone: input.phone,
          email: input.email, address: input.address, notes: input.notes,
        } });
        await recordActivity(tx, ownerId, "CUSTOMER_CREATED", "CUSTOMER", customer.id);
        return { customer: presentCustomer(customer), duplicatePhone };
      });
    },
    async list(ownerId: string, query: CustomerListQuery) {
      const rows = await database.customer.findMany({
        where: customerListWhere(ownerId, query),
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (query.page - 1) * CUSTOMER_PAGE_SIZE, take: CUSTOMER_PAGE_SIZE + 1,
      });
      return { customers: rows.slice(0, CUSTOMER_PAGE_SIZE).map(presentCustomer), page: query.page, pageSize: CUSTOMER_PAGE_SIZE, hasMore: rows.length > CUSTOMER_PAGE_SIZE };
    },
    async detail(ownerId: string, id: string) {
      const customer = await database.customer.findFirst({ where: { id, ownerId } });
      return customer ? presentCustomer(customer) : null;
    },
    async update(ownerId: string, id: string, input: UpdateCustomerInput) {
      return database.$transaction(async tx => {
        await lockInventoryOwner(tx, ownerId);
        const current = await tx.customer.findFirst({ where: { id, ownerId }, select: { id: true, anonymizedAt: true } });
        if (!current) throw new Error("CUSTOMER_NOT_FOUND");
        // S-3: an anonymized customer is never edited again (trigger customer_privacy_guard).
        if (current.anonymizedAt) throw new Error("CUSTOMER_ANONYMIZED");
        const duplicatePhone = input.phone === undefined ? false : await phoneMatch(tx, ownerId, input.phone, id);
        const updated = await tx.customer.updateMany({ where: { id, ownerId }, data: {
          fullName: input.fullName, phone: input.phone, email: input.email, address: input.address, notes: input.notes, creditLimit: input.creditLimit,
        } });
        if (!updated.count) throw new Error("CUSTOMER_NOT_FOUND");
        await recordActivity(tx, ownerId, "CUSTOMER_UPDATED", "CUSTOMER", id);
        const customer = await tx.customer.findFirstOrThrow({ where: { id, ownerId } });
        return { customer: presentCustomer(customer), duplicatePhone };
      });
    },
    async setArchived(ownerId: string, id: string, archived: boolean) {
      return database.$transaction(async tx => {
        await lockInventoryOwner(tx, ownerId);
        // Repeated archive/reactivate calls keep the original state timestamp. S-3: an anonymized customer stays archived.
        if ((await tx.customer.findFirst({ where: { id, ownerId }, select: { anonymizedAt: true } }))?.anonymizedAt) throw new Error("CUSTOMER_ANONYMIZED");
        const changed = await tx.customer.updateMany({
          where: { id, ownerId, archivedAt: archived ? null : { not: null } },
          data: { archivedAt: archived ? new Date() : null },
        });
        const customer = await tx.customer.findFirst({ where: { id, ownerId } });
        if (!customer) throw new Error("CUSTOMER_NOT_FOUND");
        if (changed.count) await recordActivity(tx, ownerId, archived ? "CUSTOMER_ARCHIVED" : "CUSTOMER_REACTIVATED", "CUSTOMER", id);
        return presentCustomer(customer);
      });
    },
  };
}
