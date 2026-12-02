// Inventario v2, I-2 (docs/inventory-v2-contract.md): pure rules shared by the repository, the routes and the tests.

export type VariantAttribute = { name: string; value: string };
export type InventoryKind = "UNIT" | "QUANTITY" | "SERVICE";
export type InventoryCondition = "NEW" | "USED" | "REFURBISHED";

/** Longest visible variant name, the same limit as an item name today (inventoryItemSchema). */
export const VARIANT_NAME_MAX = 160;

/** Visible name of a variant: reference name plus attribute values, «Forro iPhone 13 Pro · Mármol negro» (contract 3.2). */
export function variantName(referenceName: string, attributes: VariantAttribute[]) {
  return [referenceName.trim(), ...attributes.map(attribute => attribute.value.trim())].join(" · ");
}

/** Warranty filled in when a variant is created (contract 1.1): UNIT new 180, UNIT used or refurbished 30, else 0. */
export function defaultWarrantyDays(kind: InventoryKind, condition: InventoryCondition) {
  if (kind !== "UNIT") return 0;
  return condition === "NEW" ? 180 : 30;
}

/** The three attribute pairs of a row as a list, in order. */
export function attributesOf(row: { attribute1Name: string | null; attribute1Value: string | null; attribute2Name: string | null; attribute2Value: string | null; attribute3Name: string | null; attribute3Value: string | null }) {
  const pairs: VariantAttribute[] = [];
  for (const [name, value] of [[row.attribute1Name, row.attribute1Value], [row.attribute2Name, row.attribute2Value], [row.attribute3Name, row.attribute3Value]] as const) {
    if (name !== null && value !== null) pairs.push({ name, value });
  }
  return pairs;
}

/** The columns of a list of attributes (up to 3), unused pairs set to null. */
export function attributeColumns(attributes: VariantAttribute[]) {
  const at = (index: number) => attributes[index] ?? null;
  return {
    attribute1Name: at(0)?.name ?? null, attribute1Value: at(0)?.value ?? null,
    attribute2Name: at(1)?.name ?? null, attribute2Value: at(1)?.value ?? null,
    attribute3Name: at(2)?.name ?? null, attribute3Value: at(2)?.value ?? null,
  };
}

// Same table as the SQL function inventory_search_normalize (migration 20261201100000_inventory_v2_base).
const FROM = "ÁÀÂÄÃÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇáàâäãéèêëíìîïóòôöõúùûüñç";
const TO = "AAAAAEEEEIIIIOOOOOUUUUNCaaaaaeeeeiiiiooooouuuunc";
/** Compact form used by searchKey: no accents, lower case, only a-z and 0-9 («13 Pro» = «13pro», «Mármol» = «marmol»). */
export function searchNormalize(value: string) {
  let translated = "";
  for (const character of value) { const index = FROM.indexOf(character); translated += index === -1 ? character : TO[index]; }
  return translated.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/**
 * Terms of a search box: the whole text in compact form («iphone 13 pro» → «iphone13pro») and its words, each compact
 * (at most 6). A variant matches when its key contains the compact text or every word.
 */
export function searchTerms(q: string) {
  const compact = searchNormalize(q);
  const words = [...new Set(q.split(/\s+/).map(searchNormalize).filter(Boolean))].slice(0, 6);
  return { compact, words };
}

export type PriceChange = { mode: "SET"; price: string } | { mode: "ADD"; amount: string } | { mode: "PERCENT"; percent: string };
/** Highest price the terms accept (BigInt column, the same bound as inventoryMoney). */
export const PRICE_MAX = 9223372036854775807n;

/**
 * New price of a bulk change, in whole pesos. SET replaces it; ADD adds a signed amount; PERCENT applies a signed
 * percentage with up to two decimals («-10», «12.5»), rounded half away from zero. Null when the result is below 0 or
 * above PRICE_MAX. ADD and PERCENT need a current price.
 */
export function adjustPrice(current: bigint | null, change: PriceChange): bigint | null | "PRICE_REQUIRED" {
  let next: bigint;
  if (change.mode === "SET") next = BigInt(change.price);
  else if (current === null) return "PRICE_REQUIRED";
  else if (change.mode === "ADD") next = current + BigInt(change.amount);
  else {
    const [whole, fraction = ""] = change.percent.replace(/^[-+]/, "").split(".");
    const basisPoints = BigInt(`${whole}${fraction.padEnd(2, "0")}`) * (change.percent.startsWith("-") ? -1n : 1n);
    const scaled = current * (10000n + basisPoints);
    const quotient = scaled / 10000n, remainder = scaled % 10000n;
    next = remainder * 2n >= 10000n ? quotient + 1n : remainder * 2n <= -10000n ? quotient - 1n : quotient;
  }
  return next < 0n || next > PRICE_MAX ? null : next;
}

/** Stable JSON of a request for the idempotency hash: keys sorted, requestId and operationId left out. */
export function canonicalRequest(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalRequest).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value).filter(([key, entry]) => key !== "requestId" && key !== "operationId" && entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => `${JSON.stringify(key)}:${canonicalRequest(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Compatibility copy when grouping (owner's decision of 02/12/2026, no migration): every variant of the reference ends
 * with the union of the active compatibilities (PENDING or VERIFIED) of all its variants. For each variant and model it
 * lacks, the source is the best one (VERIFIED over PENDING, then the oldest). A variant that already has that model
 * keeps its own row; when its row is REJECTED or WITHDRAWN and another variant has it active, it is reported, not changed.
 */
export type CompatibilityRow = { id: string; itemId: string; setId: string; modelId: string; status: "PENDING" | "VERIFIED" | "REJECTED" | "WITHDRAWN"; createdAt: Date };
export function planCompatibilityCopies(itemIds: string[], rows: CompatibilityRow[]) {
  const best = new Map<string, CompatibilityRow>();
  const rank = (row: CompatibilityRow) => row.status === "VERIFIED" ? 0 : 1;
  for (const row of rows) {
    if (row.status !== "PENDING" && row.status !== "VERIFIED") continue;
    const current = best.get(row.modelId);
    if (!current || rank(row) < rank(current) || (rank(row) === rank(current) && (row.createdAt < current.createdAt || (row.createdAt.getTime() === current.createdAt.getTime() && row.id < current.id)))) best.set(row.modelId, row);
  }
  const copies: { itemId: string; source: CompatibilityRow }[] = [];
  const conflicts: { itemId: string; modelId: string; status: string; sourceCompatibilityId: string }[] = [];
  for (const itemId of [...itemIds].sort()) {
    const own = new Map(rows.filter(row => row.itemId === itemId).map(row => [row.modelId, row]));
    for (const [modelId, source] of [...best.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const existing = own.get(modelId);
      if (!existing) copies.push({ itemId, source });
      else if (existing.status === "REJECTED" || existing.status === "WITHDRAWN") conflicts.push({ itemId, modelId, status: existing.status, sourceCompatibilityId: source.id });
    }
  }
  return { copies, conflicts };
}

// ---- I-4: buckets (contract 3.6 and 4) ----
export type Bucket = "AVAILABLE" | "DAMAGED" | "AT_SUPPLIER";
export type BucketAction = "DAMAGE" | "REPAIR" | "SEND_TO_SUPPLIER" | "RETURN_FROM_SUPPLIER" | "SUPPLIER_WRITE_OFF" | "WRITE_OFF";
/** The table of section 4 for QUANTITY: a transfer from one bucket to another, or a write-off (OUT) of a bucket. */
export const BUCKET_ACTIONS: Record<BucketAction, { from: Bucket; to: Bucket | null; supplier: boolean }> = {
  DAMAGE: { from: "AVAILABLE", to: "DAMAGED", supplier: false },
  REPAIR: { from: "DAMAGED", to: "AVAILABLE", supplier: false },
  SEND_TO_SUPPLIER: { from: "DAMAGED", to: "AT_SUPPLIER", supplier: true },
  RETURN_FROM_SUPPLIER: { from: "AT_SUPPLIER", to: "AVAILABLE", supplier: true },
  SUPPLIER_WRITE_OFF: { from: "AT_SUPPLIER", to: null, supplier: true },
  WRITE_OFF: { from: "DAMAGED", to: null, supplier: false },
};
export const BUCKET_COLUMN: Record<Bucket, "stock" | "damagedStock" | "atSupplierStock"> = { AVAILABLE: "stock", DAMAGED: "damagedStock", AT_SUPPLIER: "atSupplierStock" };
const INT_MAX = 2147483647;

/**
 * The rows of a bucket action: each balances against its own bucket (previous and resulting balance of that bucket). A write-off
 * copies the loss: the reference cost × quantity, or no loss when there is no cost. Errors: INSUFFICIENT_BUCKET_STOCK (with the
 * bucket and what it holds) and BUCKET_LIMIT when a bucket would pass the integer limit.
 */
export function planBucketAction(counters: Record<"stock" | "damagedStock" | "atSupplierStock", number>, action: BucketAction, quantity: number, unitCost: bigint | null) {
  const rule = BUCKET_ACTIONS[action];
  const from = counters[BUCKET_COLUMN[rule.from]];
  if (quantity > from) return { error: "INSUFFICIENT_BUCKET_STOCK" as const, bucket: rule.from, available: from };
  const rows: { bucket: Bucket; type: "TRANSFER" | "OUT"; previousStock: number; resultingStock: number }[] = [
    { bucket: rule.from, type: rule.to ? "TRANSFER" : "OUT", previousStock: from, resultingStock: from - quantity },
  ];
  if (rule.to) {
    const to = counters[BUCKET_COLUMN[rule.to]];
    if (to + quantity > INT_MAX) return { error: "BUCKET_LIMIT" as const, bucket: rule.to, available: to };
    rows.push({ bucket: rule.to, type: "TRANSFER", previousStock: to, resultingStock: to + quantity });
  }
  const loss = rule.to === null && unitCost !== null ? { unitCost, total: unitCost * BigInt(quantity) } : null;
  const next = { ...counters };
  for (const row of rows) next[BUCKET_COLUMN[row.bucket]] = row.resultingStock;
  return { rows, loss, counters: next, writeOff: rule.to === null };
}
