import { precioVigente, type PricedTerms } from "./current-price";

const MAX_PRODUCT_PRICE = 2_147_483_647n;

type PublicPriceSource = {
  price: number;
  inventoryItem?: { userId: string; commercialTerms: (PricedTerms & { userId: string }) | null } | null;
  publication?: { userId: string; priceOverride: number | null } | null;
};

/** The price of a catalog product; offerApplied: it is the offer of its inventory variant. Null: the product cannot be shown nor ordered. */
export function resolvePublicPrice(product: PublicPriceSource, catalogUserId: string, day?: string) {
  if (product.inventoryItem == null) return { price: product.price, offerApplied: false };
  if (product.inventoryItem.userId !== catalogUserId) return null;
  const override = product.publication?.userId === catalogUserId ? product.publication.priceOverride : null;
  if (override !== null) return { price: override, offerApplied: false };
  const terms = product.inventoryItem.commercialTerms;
  if (!terms || terms.userId !== catalogUserId) return null;
  const { currentPrice, offerApplied } = precioVigente(terms, day);
  if (currentPrice < 0n || currentPrice > MAX_PRODUCT_PRICE) return null;
  return { price: Number(currentPrice), offerApplied };
}
export function resolvePublicProductPrice(product: PublicPriceSource, catalogUserId: string, day?: string) {
  const resolved = resolvePublicPrice(product, catalogUserId, day);
  return resolved === null ? null : resolved.price;
}
