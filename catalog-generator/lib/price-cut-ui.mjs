// V-1: a product's price cut with its reason in Vender (docs/sales-contract.md 15). Pure helpers; the server computes and validates
// every amount (unitDiscount = list price − final price), these only prepare what the ticket sends and how it reads.
import { formatPesos } from "./pos-ui.mjs";

const MAX = 1000000000000n;
/** The quick reasons; «Otro» opens a text. The labels are what the server copies on the line. */
export const DISCOUNT_REASONS = [
  { code: "NEGOTIATION", label: "Negociación con el cliente" },
  { code: "FREQUENT_CUSTOMER", label: "Cliente frecuente" },
  { code: "PRODUCT_DETAIL", label: "Producto con detalle" },
  { code: "OTHER", label: "Otro" },
];
const LABELS = new Map(DISCOUNT_REASONS.map(reason => [reason.code, reason.label]));

/** «60.000», «$ 60.000» or «60000» → "60000"; never above the price of today (`listPrice`: the list price, or the offer). */
export function parseFinalPrice(input, listPrice, offerApplied = false) {
  const raw = String(input ?? "").trim().replace(/[.\s$]/g, "");
  if (!/^\d{1,13}$/.test(raw)) return { error: "Escribe el precio final en pesos, sin decimales." };
  const value = BigInt(raw);
  if (value > MAX) return { error: "El precio no puede pasar de $ 1.000.000.000.000." };
  if (value > BigInt(listPrice)) return { error: `El precio final no puede ser mayor que el de ${offerApplied ? "oferta" : "lista"} (${formatPesos(listPrice)}).` };
  return { price: value.toString() };
}

/**
 * What «Aplicar» puts on the ticket line: null when the final price is the list price (no cut), the cut with its reason, or the
 * errors to show. A quick reason sends its label; «Otro» sends the typed text (3 to 200 characters).
 */
export function checkCut({ listPrice, finalText, code, other, offerApplied }) {
  const parsed = parseFinalPrice(finalText, listPrice, offerApplied);
  if (parsed.error) return { errors: [parsed.error], cut: null };
  if (parsed.price === BigInt(listPrice).toString()) return { errors: [], cut: null };
  if (!code || !LABELS.has(code)) return { errors: ["Elige el motivo de la rebaja."], cut: null };
  const reason = code === "OTHER" ? String(other ?? "").trim() : LABELS.get(code);
  if (code === "OTHER" && (reason.length < 3 || reason.length > 200)) return { errors: ["Escribe el motivo de la rebaja (de 3 a 200 caracteres)."], cut: null };
  return { errors: [], cut: { finalPrice: parsed.price, reason, reasonCode: code } };
}

/** «$ 65.000 → $ 60.000 · rebaja $ 5.000». */
export function cutText(listPrice, finalPrice) {
  return `${formatPesos(listPrice)} → ${formatPesos(finalPrice)} · rebaja ${formatPesos(BigInt(listPrice) - BigInt(finalPrice))}`;
}

/** A preview while typing: true when the final price is below the reference cost the server returned for the line. */
export function belowCost(finalPrice, unitCost) {
  return unitCost !== null && unitCost !== undefined && /^\d+$/.test(String(finalPrice)) && BigInt(finalPrice) < BigInt(unitCost);
}

/** The cut of a saved product line (detail, Historial and a restored ticket), or null. Service lines change their price (I-7). */
export function lineCut(line) {
  if (line.listPrice !== null && line.listPrice !== undefined) return null;
  if (!line.unitDiscount || line.unitDiscount === "0") return null;
  const finalPrice = (BigInt(line.unitPrice) - BigInt(line.unitDiscount)).toString();
  return { listPrice: line.unitPrice, finalPrice, discount: line.unitDiscount, reason: line.discountReason ?? null, reasonCode: line.discountReasonCode ?? null };
}

/** «Con rebaja» in Historial: some product line was sold below its list price. */
export function hasCut(sale) {
  return (sale.lines ?? []).some(line => lineCut(line) !== null);
}

/** The BELOW_COST warning the server sent for a saved line, or null. */
export function belowCostWarning(sale, saleLineId) {
  const list = Array.isArray(sale?.warnings) ? sale.warnings : [];
  const found = list.find(warning => warning && warning.code === "BELOW_COST" && warning.saleLineId === saleLineId && /^\d+$/.test(String(warning.unitCost)));
  return found ? { unitCost: String(found.unitCost) } : null;
}

/** The fields of a ticket line in PATCH /sales/:id: a cut sends its final price and reason; otherwise unitDiscount as before. */
export function cutFields(line) {
  return line.cut ? { finalUnitPrice: line.cut.finalPrice, discountReason: line.cut.reason, discountReasonCode: line.cut.reasonCode } : { unitDiscount: line.unitDiscount };
}

/** True when the saved line holds what the ticket line wants (final price and reason, or the plain discount). */
export function sameCut(saved, wanted) {
  if (wanted.finalUnitPrice === undefined) return saved.unitDiscount === wanted.unitDiscount;
  return (BigInt(saved.unitPrice) - BigInt(saved.unitDiscount)).toString() === wanted.finalUnitPrice
    && (saved.discountReason ?? null) === wanted.discountReason && (saved.discountReasonCode ?? null) === wanted.discountReasonCode;
}
