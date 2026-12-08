import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { resolvePublicPrice } from "./public-product-price";
import { pricedTermsSelect } from "./current-price";
import { bogotaToday } from "./expense-dates";
import { getPublicProductPricing } from "./product-pricing";
import { publicAvailability } from "./public-availability";
import { calculatePublicOrder } from "./order-calculation";

export class QuoteChangedError extends Error {
  constructor(readonly quote: Awaited<ReturnType<typeof resolveCartQuote>> | null, readonly code = "QUOTE_CHANGED") {
    super(code);
  }
}

/** The quote the buyer sees and, apart, the products charged at the offer of their variant: that never leaves the server nor enters the token. */
export async function resolveCart(
  tx: Prisma.TransactionClient,
  catalog: { id: string; userId: string },
  requested: { productId: string; quantity: number }[],
  now = new Date(),
) {
  const products = await tx.product.findMany({
    where: { catalogId: catalog.id, active: true, id: { in: requested.map(item => item.productId) } },
    select: {
      id: true, name: true, stock: true, price: true, salePrice: true, saleStartsAt: true, saleEndsAt: true,
      inventoryItemId: true,
      inventoryItem: { select: { userId: true, stock: true, minimumStock: true, commercialTerms: { select: { userId: true, ...pricedTermsSelect } } } },
      publication: { select: { id: true, userId: true, inventoryItemId: true, status: true, priceOverride: true } },
    },
  });
  const offers = new Set<string>();
  const lines = [...requested].sort((a, b) => a.productId.localeCompare(b.productId)).map(item => {
    const product = products.find(product => product.id === item.productId);
    const base = product ? resolvePublicPrice(product, catalog.userId, bogotaToday(now)) : null;
    if (!product || base === null) return { productId: item.productId, quantity: item.quantity, product: null };
    const basePrice = base.price, pricing = getPublicProductPricing({ ...product, price: basePrice }, now);
    // A promotion of the catalog product below the offer is what the buyer pays: then the offer was not the price.
    if (base.offerApplied && pricing.price === basePrice) offers.add(product.id);
    const stock = product.inventoryItem?.stock ?? product.stock;
    return {
      productId: item.productId, quantity: item.quantity,
      product: { id: product.id, name: product.name, ...pricing, stock, availability: publicAvailability(stock, product.inventoryItem?.minimumStock) },
      inventoryItemId: product.inventoryItemId ?? null,
      publication: product.publication ?? null,
      basePrice,
      promotion: pricing.regularPrice === null ? null : {
        salePrice: product.salePrice, startsAt: product.saleStartsAt, endsAt: product.saleEndsAt,
      },
    };
  });
  // Stock is informative and can be ordered at 0: a sale at the counter must not invalidate what the buyer confirmed.
  const confirmed = lines.map(line => line.product === null ? line : { ...line, product: { ...line.product, stock: undefined, availability: undefined } });
  const token = "q1." + createHash("sha256").update(JSON.stringify({ catalogId: catalog.id, owner: catalog.userId, lines: confirmed })).digest("hex");
  return { offers, quote: { token, lines: lines.map(({ productId, quantity, product }) => ({ productId, quantity, product })), available: lines.every(line => line.product !== null) } };
}
export const resolveCartQuote = async (...input: Parameters<typeof resolveCart>) => (await resolveCart(...input)).quote;

// Only when creating the order: lock all mutable sources until it commits. Product locks also protect its inventory relationship.
export async function lockCartQuote(tx: Prisma.TransactionClient, catalogId: string, items: { productId: string }[]) {
  const ids = Prisma.join(items.map(item => item.productId));
  await tx.$queryRaw(Prisma.sql`SELECT id FROM catalogs WHERE id = ${catalogId} FOR SHARE`);
  await tx.$queryRaw(Prisma.sql`SELECT id FROM "InventoryPublication" WHERE "catalogId" = ${catalogId} AND "productId" IN (${ids}) ORDER BY id FOR SHARE`);
  await tx.$queryRaw(Prisma.sql`SELECT id FROM products WHERE "catalogId" = ${catalogId} AND id IN (${ids}) ORDER BY id FOR UPDATE`);
  await tx.$queryRaw(Prisma.sql`SELECT i.id FROM inventory_items i JOIN products p ON p."inventoryItemId" = i.id WHERE p."catalogId" = ${catalogId} AND p.id IN (${ids}) ORDER BY i.id FOR UPDATE OF i`);
  await tx.$queryRaw(Prisma.sql`SELECT t."itemId" FROM item_commercial_terms t JOIN products p ON p."inventoryItemId" = t."itemId" WHERE p."catalogId" = ${catalogId} AND p.id IN (${ids}) ORDER BY t."itemId" FOR SHARE OF t`);
}

/** Anonymous read: one consistent snapshot and no row locks, so it never waits for a sale nor delays one. The order checks it again. */
export async function getCartQuote(publicId: string, items: { productId: string; quantity: number }[], database = prisma) {
  return database.$transaction(async tx => {
    const catalog = await tx.catalog.findFirst({ where: { publicId, active: true, archivedAt: null }, select: { id: true, userId: true } });
    if (!catalog) throw new Error("CATALOG_NOT_FOUND");
    return resolveCartQuote(tx, catalog, items);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

export function quoteOrder(quote: Awaited<ReturnType<typeof resolveCartQuote>>, offers: ReadonlySet<string> = new Set()) {
  const order = calculatePublicOrder(quote.lines.map(line => ({ productId: line.productId, quantity: line.quantity })), quote.lines.flatMap(line => line.product ? [{ ...line.product, salePrice: null, saleStartsAt: null, saleEndsAt: null }] : []));
  return { ...order, items: order.items.map(item => ({ ...item, offerApplied: offers.has(item.productId) })) };
}
