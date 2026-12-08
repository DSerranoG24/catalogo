// Pure helpers of Vender › Nueva venta (F2a-3a): availability of a product and the payment box of the ticket.
// Money is a decimal string or BigInt, never a Number. The total is always the server's (the saved draft);
// these helpers only split it among payment rows, they never compute what a sale costs.

/**
 * Payment methods the API accepts (F2a-2b), plus CREDIT for «Saldo a favor» (sent as customerCreditAmount) and FIADO
 * (F2-4a): the part left on credit, never a payment. At delivery it is sent as creditAmount; otherwise it is simply
 * what is still to collect.
 */
export const PAYMENT_METHODS = ["CASH", "NEQUI", "DAVIPLATA", "BANK_TRANSFER", "CARD", "CREDIT", "FIADO"];
export const TRANSFER_METHODS = ["NEQUI", "DAVIPLATA", "BANK_TRANSFER"];
export const METHOD_LABELS = { CASH: "Efectivo", NEQUI: "Nequi", DAVIPLATA: "Daviplata", BANK_TRANSFER: "Transferencia bancaria", CARD: "Tarjeta", CREDIT: "Saldo a favor", FIADO: "Fiado" };
/**
 * The buttons of the payment box, in the design's order (docs/diseno/vender-escritorio.png). Transferencia opens as Nequi
 * and can switch to Daviplata or banco. Fiado only when the API has it on; Saldo a favor only when the customer has some.
 */
export const METHOD_BUTTONS = [
  { id: "CASH", label: "Efectivo", method: "CASH" },
  { id: "TRANSFER", label: "Transferencia", method: "NEQUI" },
  { id: "CARD", label: "Tarjeta", method: "CARD" },
  { id: "FIADO", label: "Fiado", method: "FIADO" },
  { id: "CREDIT", label: "Saldo a favor", method: "CREDIT" },
];
const MAX = 1_000_000_000_000n;

/** Digits of an amount typed with thousands separators ("12.345" → 12345n). Empty, commas or letters → null. */
export function parseAmountText(text) {
  const raw = String(text ?? "").trim().replaceAll(".", "");
  if (!/^[0-9]+$/.test(raw)) return null;
  const value = BigInt(raw);
  return value > MAX ? null : value;
}
/** 12345n → "12.345" (the format of the amount fields). */
export function amountText(value) {
  return BigInt(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** Sum of the valid row amounts. Invalid rows count as 0 here and are reported by validatePayments. */
export function paidOf(rows) {
  return rows.reduce((sum, row) => sum + (parseAmountText(row.amount) ?? 0n), 0n);
}
/** What is missing or left over against the server total. */
export function paymentStatus(total, rows) {
  const due = BigInt(total), paid = paidOf(rows);
  const remaining = due > paid ? due - paid : 0n, excess = paid > due ? paid - due : 0n;
  // `paid` covers every row (so «Completo» includes the part on credit); `fiado` is that part.
  const fiado = paidOf(rows.filter(row => row.method === "FIADO"));
  return { total: due, paid, remaining, excess, complete: paid === due, fiado };
}
/** Change of one cash row: received − amount, or null when nothing (or too little) was received. */
export function cashChange(row) {
  if (row.method !== "CASH") return null;
  const amount = parseAmountText(row.amount), received = parseAmountText(row.received);
  if (amount === null || received === null || received < amount) return null;
  return received - amount;
}
export const totalChange = rows => rows.reduce((sum, row) => sum + (cashChange(row) ?? 0n), 0n);

/**
 * Adds the row of a method with what is still missing as its default amount (0 when complete). «Saldo a favor» is
 * a single row and never proposes more than the customer has; tapping it again does nothing.
 */
export function addPaymentRow(rows, button, total, creditAvailable, key) {
  if ((button.method === "CREDIT" || button.method === "FIADO") && rows.some(row => row.method === button.method)) return rows;
  const { remaining } = paymentStatus(total, rows);
  let amount = remaining;
  if (button.method === "CREDIT") amount = remaining < BigInt(creditAvailable ?? 0) ? remaining : BigInt(creditAvailable ?? 0);
  return [...rows, { key, method: button.method, amount: amount > 0n ? amountText(amount) : "", received: "" }];
}

/**
 * Checks the rows against the server total. `deliver` (Cobrar y entregar) needs exactly the total, the part on credit
 * (Fiado) included; `later` (Confirmar, entregar después) accepts an advance from 0 up to the total. Fiado needs a
 * customer (`hasCustomer`); `fiadoEnabled` only changes the explanation of a missing amount.
 */
export function validatePayments(total, rows, creditAvailable, { fiadoEnabled = false, hasCustomer = false } = {}) {
  const errors = [];
  if (rows.some(row => { const value = parseAmountText(row.amount); return value === null || value < 1n; })) errors.push("Escribe el importe de cada pago (mínimo $ 1).");
  if (rows.some(row => row.method === "CASH" && row.received && parseAmountText(row.received) === null)) errors.push("Revisa el efectivo recibido: solo números.");
  if (rows.some(row => row.method === "CASH" && parseAmountText(row.received) !== null && parseAmountText(row.amount) !== null && parseAmountText(row.received) < parseAmountText(row.amount)))
    errors.push("El efectivo recibido no alcanza para el pago en efectivo.");
  const credit = rows.filter(row => row.method === "CREDIT").reduce((sum, row) => sum + (parseAmountText(row.amount) ?? 0n), 0n);
  if (credit > BigInt(creditAvailable ?? 0)) errors.push(`El saldo a favor disponible es ${formatPesos(creditAvailable ?? 0)}.`);
  const status = paymentStatus(total, rows);
  if (status.excess > 0n) errors.push(`Los pagos superan el total por ${formatPesos(status.excess)}. Si te dieron de más en efectivo, escríbelo en «Recibido».`);
  const needsCustomer = status.fiado > 0n && !hasCustomer;
  const valid = errors.length === 0 && !needsCustomer;
  return {
    errors, status, needsCustomer,
    canDeliver: valid && status.complete,
    canConfirmLater: valid,
    deliverBlockedReason: !valid ? null : status.complete ? null : fiadoEnabled
      ? `Falta ${formatPesos(status.remaining)}. Registra otro pago, fía el resto o usa «Confirmar, entregar después».`
      : `Falta ${formatPesos(status.remaining)}. Por ahora la venta se entrega pagada por completo: registra el resto o usa «Confirmar, entregar después».`,
  };
}

/**
 * «Pagar el total»: keeps the rows in order and trims them so they add up to exactly what is due (the ticket total or
 * the balance of a sale). Rows that end at 0 are dropped; cash keeps its «Recibido» (the change grows accordingly).
 */
export function payExactly(rows, total) {
  let left = BigInt(total);
  const kept = [];
  for (const row of rows) {
    const amount = parseAmountText(row.amount) ?? 0n;
    if (left <= 0n || amount <= 0n) continue;
    const take = amount < left ? amount : left;
    left -= take;
    kept.push({ ...row, amount: amountText(take) });
  }
  return kept;
}

/**
 * Stock after a confirmed sale, applied at once to the product cards from the server's confirmed lines, before the
 * list is read again (so «Quedan n» / «Agotado» never shows the stock from before the sale).
 */
export function applySoldLines(items, lines) {
  const sold = new Map();
  for (const line of lines) sold.set(line.inventoryItemId, (sold.get(line.inventoryItemId) ?? 0) + line.quantity);
  return items.map(item => sold.has(item.id) ? { ...item, stock: Math.max(item.stock - sold.get(item.id), 0) } : item);
}

/**
 * Body fields of confirm and deliver (F2a-2b): payments always present (so the sale is TRACKED), credit balance apart.
 * Fiado (F2-4a) is no payment: at delivery it goes as creditAmount, which the server checks equals what is left;
 * without delivery (`deliver: false`) it is not sent and stays as what the order still owes.
 */
export function paymentsBody(rows, { deliver = true } = {}) {
  const payments = rows.filter(row => row.method !== "CREDIT" && row.method !== "FIADO").map(row => {
    const amount = parseAmountText(row.amount).toString(), received = row.method === "CASH" ? parseAmountText(row.received) : null;
    return { method: row.method, amount, ...(received !== null && received >= BigInt(amount) ? { cashReceived: received.toString() } : {}) };
  });
  const credit = rows.filter(row => row.method === "CREDIT").reduce((sum, row) => sum + parseAmountText(row.amount), 0n);
  const fiado = rows.filter(row => row.method === "FIADO").reduce((sum, row) => sum + parseAmountText(row.amount), 0n);
  return { payments, ...(credit > 0n ? { customerCreditAmount: credit.toString() } : {}), ...(deliver && fiado > 0n ? { creditAmount: fiado.toString() } : {}) };
}

/** "$ 12.345" with a non-breaking space, like formatCop in sales-ui. */
export function formatPesos(value) {
  const amount = BigInt(value), negative = amount < 0n;
  return `${negative ? "−" : ""}$ ${amountText(negative ? -amount : amount)}`;
}

/** One availability fact per product card: Agotado (red), Quedan n (orange, at or under the minimum or ≤ 3) or n disponibles. */
export function availability(stock, minimumStock = 0) {
  if (stock <= 0) return { tone: "out", label: "Agotado" };
  if (stock <= Math.max(minimumStock, 3)) return { tone: "low", label: `Quedan ${stock}` };
  return { tone: "ok", label: `${stock} disponible${stock === 1 ? "" : "s"}` };
}

/** Inventory items for the product grid (GET /inventory/items). Items without price can't be sold. */
export function parsePosItems(value) {
  const items = value?.result?.items;
  if (!Array.isArray(items)) throw new Error("No se pudo validar la lista de productos.");
  return items.map(raw => {
    if (!raw || typeof raw.id !== "string" || typeof raw.name !== "string" || typeof raw.sku !== "string" || !Number.isSafeInteger(raw.stock)) throw new Error("No se pudo validar la lista de productos.");
    const list = raw.commercialTerms?.unitSalePrice, listPrice = typeof list === "string" && /^[0-9]+$/.test(list) ? list : null;
    return { id: raw.id, name: raw.name, sku: raw.sku, stock: raw.stock, minimumStock: Number.isSafeInteger(raw.minimumStock) ? raw.minimumStock : 0,
      // C-5: the price of today, the offer included (an API before C-3 only has the list price).
      price: typeof raw.currentPrice === "string" && /^[0-9]+$/.test(raw.currentPrice) ? raw.currentPrice : listPrice, listPrice, offerApplied: raw.offerApplied === true,
      // I-5b: UNIT (a phone by IMEI) asks for its units before confirming; an older API sends no kind (QUANTITY).
      kind: ["UNIT", "QUANTITY", "SERVICE"].includes(raw.kind) ? raw.kind : "QUANTITY", imageUrl: typeof raw.imageUrl === "string" ? raw.imageUrl : null };
  });
}
/** GET /customers/:id/credit → balance as a decimal string. */
export function parseCreditBalance(value) {
  const balance = value?.result?.balance;
  if (typeof balance !== "string" || !/^[0-9]+$/.test(balance)) throw new Error("No se pudo leer el saldo a favor.");
  return balance;
}
