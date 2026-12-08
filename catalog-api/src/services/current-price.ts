import { bogotaToday, fromDbDate } from "./expense-dates";

/**
 * The one price function (docs/catalog-contract.md, 4.3): what a variant costs on a Bogotá day, its list price or its offer.
 * Vender, the orders, the store and the reads of Inventario take the price from here; nothing else compares an offer with
 * the list price or with the calendar. Only what edits or copies the list price itself reads `unitSalePrice` directly.
 */
export type PricedTerms = { unitSalePrice: bigint; offerPrice: bigint | null; offerStartsOn: Date | null; offerEndsOn: Date | null };
/** For the Prisma reads that choose columns: an offer is never left out of the query. */
export const pricedTermsSelect = { unitSalePrice: true, offerPrice: true, offerStartsOn: true, offerEndsOn: true } as const;

/** ACTIVE: it is charged today. SCHEDULED: not started. EXPIRED: over. PAUSED: in its days, but the list price is not above it. */
export type OfferStatus = "ACTIVE" | "SCHEDULED" | "EXPIRED" | "PAUSED";
export type CurrentPrice = {
  listPrice: bigint;
  currentPrice: bigint;
  offerApplied: boolean;
  offer: { price: bigint; startsOn: string; endsOn: string; status: OfferStatus } | null;
};

/** `day` is a Bogotá calendar day (YYYY-MM-DD); both days of the offer are included. */
export function precioVigente(terms: PricedTerms, day: string = bogotaToday()): CurrentPrice {
  const listPrice = terms.unitSalePrice;
  if (terms.offerPrice == null || terms.offerStartsOn == null || terms.offerEndsOn == null) return { listPrice, currentPrice: listPrice, offerApplied: false, offer: null };
  const startsOn = fromDbDate(terms.offerStartsOn), endsOn = fromDbDate(terms.offerEndsOn);
  const status: OfferStatus = day < startsOn ? "SCHEDULED" : day > endsOn ? "EXPIRED" : terms.offerPrice < listPrice ? "ACTIVE" : "PAUSED";
  const offerApplied = status === "ACTIVE";
  return { listPrice, currentPrice: offerApplied ? terms.offerPrice : listPrice, offerApplied, offer: { price: terms.offerPrice, startsOn, endsOn, status } };
}

/** The fields every read of a price adds, with money as text. A variant without a price has no current price. */
export function currentPriceView(terms: PricedTerms | null | undefined, day?: string) {
  if (!terms) return { currentPrice: null, offerApplied: false, offer: null };
  const { currentPrice, offerApplied, offer } = precioVigente(terms, day);
  return { currentPrice: currentPrice.toString(), offerApplied, offer: offer && { ...offer, price: offer.price.toString() } };
}
