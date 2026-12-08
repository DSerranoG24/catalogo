import { OrderStatus, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { recoverIdempotentOrder } from "./order-idempotency";
import { lockCartQuote, resolveCart, quoteOrder, QuoteChangedError } from "../services/cart-quote";
import { deletedOrderKeyHash } from "./order-privacy.repository";
import { storeReadsInventory } from "../config/store-source";
import { bogotaToday } from "../services/expense-dates";
import { storeUpdated, variantOrder } from "../services/public-store";
import { readVariantCart } from "./public-store.repository";

type CatalogLine = { productId: string; quantity: number };
type VariantLine = { inventoryItemId: string; quantity: number; unitPrice: string };
const areVariants = (items: CatalogLine[] | VariantLine[]): items is VariantLine[] => "inventoryItemId" in items[0]!;

/** C-4: the variants, at the price of today and only if it is the one the buyer saw. Nothing is locked: the order keeps a copy and moves no stock. */
async function variantLines(tx: Prisma.TransactionClient, ownerId: string, items: VariantLine[]) {
  const day = bogotaToday();
  return variantOrder(await readVariantCart(tx, ownerId, items, day), day);
}

/** The products of the catalog (STORE_SOURCE=legacy), with the quote the buyer confirmed. */
async function catalogLines(tx: Prisma.TransactionClient, catalog: { id: string; userId: string }, requested: CatalogLine[], quoteToken?: string) {
  await lockCartQuote(tx, catalog.id, requested);
  const currentCatalog = await tx.catalog.findFirst({
    where: { id: catalog.id, userId: catalog.userId, active: true, archivedAt: null }, select: { id: true },
  });
  if (!currentCatalog) throw new QuoteChangedError(null);
  const { quote, offers } = await resolveCart(tx, catalog, requested);
  if (!quoteToken) throw new QuoteChangedError(quote, "QUOTE_REQUIRED");
  if (!/^q1\.[a-f0-9]{64}$/.test(quoteToken)) throw new QuoteChangedError(quote, "QUOTE_INVALID");
  if (quote.token !== quoteToken || !quote.available) throw new QuoteChangedError(quote);
  return quoteOrder(quote, offers);
}

const publicOrderReceipt = {
  id: true,
  status: true,
  total: true,
  createdAt: true,
  items: { select: { productName: true, quantity: true, unitPrice: true, subtotal: true } },
} satisfies Prisma.OrderSelect;

export async function createPublicOrder(
  publicId: string,
  data: {
    customerName: string;
    customerPhone: string;
    customerEmail?: string;
    customerAddress: string;
    consent: true;
    customerConsentVersion?: string | null;
    notes?: string;
    idempotencyKey?: string;
    quoteToken?: string;
    items: CatalogLine[] | VariantLine[];
  },
  database = prisma
) {
  const idempotencyKey = data.idempotencyKey;
  return recoverIdempotentOrder(idempotencyKey, () => database.$transaction(async (transaction) => {
    const catalog = await transaction.catalog.findFirst({
      where: { publicId, active: true, archivedAt: null },
      select: { id: true, userId: true },
    });
    if (!catalog) throw new Error("CATALOG_NOT_FOUND");

    if (idempotencyKey) {
      // Serialize create/delete on the catalog, including absent order keys.
      await transaction.$queryRaw`SELECT id FROM catalogs WHERE id = ${catalog.id} FOR UPDATE`;
      const deleted = await transaction.orderDeletionMarker.findUnique({
        where: { catalogId_keyHash: { catalogId: catalog.id, keyHash: deletedOrderKeyHash(idempotencyKey) } }, select: { keyHash: true },
      });
      if (deleted) throw new Error("ORDER_DELETED");
      const existing = await transaction.order.findUnique({
        where: { catalogId_idempotencyKey: { catalogId: catalog.id, idempotencyKey } },
        select: publicOrderReceipt,
      });
      if (existing) return existing;
    }

    // After the receipt: an order already created is answered even if the store changed its source meanwhile.
    if (areVariants(data.items) !== storeReadsInventory()) throw storeUpdated();
    const { items, total } = areVariants(data.items)
      ? await variantLines(transaction, catalog.userId, data.items)
      : await catalogLines(transaction, catalog, data.items, data.quoteToken);

    return transaction.order.create({
      data: {
        catalogId: catalog.id,
        idempotencyKey,
        customerName: data.customerName,
        customerPhone: data.customerPhone,
        customerEmail: data.customerEmail || null,
        customerAddress: data.customerAddress,
        customerConsentAt: new Date(),
        customerConsentVersion: data.customerConsentVersion ?? null,
        notes: data.notes,
        total,
        items: { create: items },
      },
      select: publicOrderReceipt,
    });
  }), async () => {
    if (!idempotencyKey) return null;
    const catalog = await database.catalog.findFirst({ where: { publicId, active: true, archivedAt: null }, select: { id: true } });
    if (!catalog) return null;
    const existing = await database.order.findUnique({
      where: { catalogId_idempotencyKey: { catalogId: catalog.id, idempotencyKey } },
      select: publicOrderReceipt,
    });
    return existing;
  });
}

export async function findOrdersByCatalog(catalogId: string, userId: string, cursor?: string, database = prisma) {
  if (cursor && !await database.order.findFirst({ where: { id: cursor, catalogId, catalog: { userId } }, select: { id: true } })) throw new Error("ORDER_CURSOR_NOT_FOUND");
  return database.order.findMany({
    where: { catalogId, catalog: { userId } },
    select: {
      id: true,
      customerName: true,
      customerPhone: true,
      customerEmail: true,
      customerAddress: true,
      customerConsentAt: true,
      customerConsentVersion: true,
      anonymizedAt: true,
      notes: true,
      status: true,
      total: true,
      createdAt: true,
      quotationNumber: true,
      quotationSellerSnapshot: true,
      convertedSale: { select: { id: true, status: true, version: true, total: true, lines: { select: { itemName: true, quantity: true, unitPrice: true, unitDiscount: true, lineTotal: true } } } },
      items: { select: { productName: true, quantity: true, unitPrice: true, subtotal: true } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    take: 100,
  });
}

export async function findOrderByIdForOwner(id: string, userId: string) {
  return prisma.order.findFirst({
    where: { id, catalog: { userId } },
    select: { id: true, status: true },
  });
}

export async function changeOrderStatus(
  id: string,
  userId: string,
  currentStatus: OrderStatus,
  status: OrderStatus,
  database = prisma
) {
  return database.$transaction(async tx => {
    const result = await tx.order.updateMany({
      where: { id, status: currentStatus, catalog: { userId } },
      data: { status },
    });
    if (result.count === 1 && currentStatus === "PENDING" && status === "CONFIRMED") {
      const [clock] = await tx.$queryRaw<{ confirmedAt: Date }[]>`SELECT CURRENT_TIMESTAMP AS "confirmedAt"`;
      if (!clock) throw new Error("ORDER_CONFIRMATION_CLOCK_UNAVAILABLE");
      await tx.order.updateMany({ where: { id, catalog: { userId }, firstConfirmedAt: null }, data: { firstConfirmedAt: clock.confirmedAt } });
    }
    return result;
  });
}
