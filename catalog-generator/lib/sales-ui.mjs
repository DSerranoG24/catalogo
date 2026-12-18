// Pure helpers for the Sales panel. Money is always a decimal string or BigInt, never a Number.

const MAX_BIGINT = 9223372036854775807n;
const MAX_INT = 2147483647;
const uuid = v => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const moneyText = v => typeof v === "string" && /^(0|[1-9][0-9]*)$/.test(v);
const optionalDate = v => v === null || v === undefined || (typeof v === "string" && Number.isFinite(Date.parse(v)));
const text = v => v === null || v === undefined || typeof v === "string";
const count = v => Number.isSafeInteger(v) && v >= 0;

export const SALE_STATUSES = ["DRAFT", "CONFIRMED", "DELIVERED", "PARTIALLY_RETURNED", "RETURNED", "CANCELLED"];
export const STATUS_LABELS = {
  DRAFT: "Borrador", CONFIRMED: "Confirmada", DELIVERED: "Entregada",
  PARTIALLY_RETURNED: "Devuelta parcialmente", RETURNED: "Devuelta", CANCELLED: "Cancelada",
};
// Text and background pairs keep at least 4.5:1 contrast.
export const STATUS_TONES = {
  DRAFT: "border-[#cfd6cf] bg-[#f3f5f2] text-[#3f4a43]",
  CONFIRMED: "border-[#b9d3ec] bg-[#eef5fc] text-[#1f4f7a]",
  DELIVERED: "border-[#b8dcc6] bg-[#ecf7f0] text-[#1f5b37]",
  PARTIALLY_RETURNED: "border-[#ecd3a3] bg-[#fdf5e6] text-[#7a4f0b]",
  RETURNED: "border-[#d6c7ea] bg-[#f5f0fb] text-[#55337c]",
  CANCELLED: "border-[#efc2bd] bg-[#fdf0ee] text-[#8a2b20]",
};

/** "$ 200.000" (non-breaking space). Accepts a decimal string or a BigInt. */
export function formatCop(value) {
  const amount = typeof value === "bigint" ? value : BigInt(String(value));
  const negative = amount < 0n;
  const digits = (negative ? -amount : amount).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negative ? "-" : ""}$ ${digits}`;
}

/** Digits only, within BIGINT; returns the normalized string or null. */
export function parseMoneyInput(raw) {
  const value = String(raw ?? "").trim();
  if (!/^\d{1,19}$/.test(value)) return null;
  const amount = BigInt(value);
  return amount <= MAX_BIGINT ? amount.toString() : null;
}

export function parseQuantityInput(raw) {
  const value = String(raw ?? "").trim();
  if (!/^[1-9]\d{0,9}$/.test(value)) return null;
  const quantity = Number(value);
  return quantity <= MAX_INT ? quantity : null;
}

// F4-4: a workshop line (F4-5) has no product, so no item id and maybe no SKU; this panel must already read it (f4-diagnostico 5, 6).
function validLine(l) {
  return object(l) && uuid(l.id) && (l.inventoryItemId === null || l.inventoryItemId === undefined || uuid(l.inventoryItemId)) && Number.isSafeInteger(l.quantity) && l.quantity > 0
    && typeof l.itemName === "string" && (typeof l.sku === "string" || ((l.sku === null || l.sku === undefined) && !l.inventoryItemId))
    && moneyText(l.unitPrice) && moneyText(l.unitDiscount) && moneyText(l.lineTotal) && (l.unitCost === null || l.unitCost === undefined || moneyText(l.unitCost)) && (l.listPrice === null || l.listPrice === undefined || moneyText(l.listPrice))
    && (l.discountReason === null || l.discountReason === undefined || typeof l.discountReason === "string") && (l.discountReasonCode === null || l.discountReasonCode === undefined || typeof l.discountReasonCode === "string");
}
function validReturn(r) {
  return object(r) && uuid(r.id) && typeof r.reason === "string" && optionalDate(r.createdAt) && Array.isArray(r.lines)
    && r.lines.every(l => object(l) && uuid(l.saleLineId) && count(l.receivedQuantity) && count(l.resellableQuantity) && count(l.damagedQuantity));
}
const RAW_STATUSES = ["DRAFT", "CONFIRMED", "DELIVERED", "CANCELLED", "RETURNED"];

/** Validates a sale DTO from the API. Missing `returns` (old receipts) is treated as none. */
export function parseSale(value) {
  const ok = object(value) && uuid(value.id) && RAW_STATUSES.includes(value.status) && Number.isSafeInteger(value.version) && value.version > 0
    && value.currency === "COP" && moneyText(value.subtotal) && moneyText(value.discountTotal) && moneyText(value.total)
    && optionalDate(value.createdAt) && optionalDate(value.confirmedAt) && optionalDate(value.deliveredAt) && optionalDate(value.cancelledAt) && optionalDate(value.returnedAt)
    && text(value.customerNameSnapshot) && text(value.customerName) && Array.isArray(value.lines) && value.lines.every(validLine)
    && (value.returns === undefined || (Array.isArray(value.returns) && value.returns.every(validReturn)));
  if (!ok) throw new Error("La respuesta de ventas no es válida. Recarga antes de continuar.");
  return { ...value, returns: value.returns ?? [], lines: value.lines.map(line => line.inventoryItemId ? line : { ...line, inventoryItemId: null, sku: line.sku ?? "" }) };
}
export function parseSaleList(value) {
  if (!object(value) || !Array.isArray(value.result)) throw new Error("La lista de ventas no es válida. Recarga antes de continuar.");
  return value.result.map(parseSale);
}

/** Sold, returned and pending units per sale line id. */
export function lineBalances(sale) {
  const returned = new Map();
  for (const ret of sale.returns ?? []) for (const line of ret.lines) returned.set(line.saleLineId, (returned.get(line.saleLineId) ?? 0) + line.receivedQuantity);
  return new Map(sale.lines.map(line => { const r = returned.get(line.id) ?? 0; return [line.id, { sold: line.quantity, returned: r, pending: Math.max(line.quantity - r, 0) }]; }));
}
export function hasPendingUnits(sale) { return [...lineBalances(sale).values()].some(b => b.pending > 0); }

/** Status shown to the user: a DELIVERED sale with some returns is "Devuelta parcialmente". */
export function displayStatus(sale) {
  if (sale.status === "DELIVERED" && (sale.returns ?? []).some(r => r.lines.length)) return "PARTIALLY_RETURNED";
  return sale.status;
}

/** Which actions the panel offers for this sale. The server enforces them again. */
export function allowedActions(sale) {
  const draft = sale.status === "DRAFT";
  return {
    editDraft: draft,
    confirm: draft && sale.lines.length > 0,
    confirmAndDeliver: draft && sale.lines.length > 0,
    deliver: sale.status === "CONFIRMED",
    cancel: sale.status === "CONFIRMED",
    registerReturn: sale.status === "DELIVERED" && hasPendingUnits(sale),
  };
}

export function itemCount(sale) { return sale.lines.reduce((sum, line) => sum + line.quantity, 0); }
export function buyerName(sale) { return sale.customerNameSnapshot ?? sale.customerName ?? sale.customer?.fullName ?? null; }

/** Client-side estimate while editing a draft; the server recomputes on save. */
export function draftEstimate(lines) {
  let subtotal = 0n, discountTotal = 0n;
  const rows = lines.map(line => {
    const quantity = parseQuantityInput(line.quantity), discount = parseMoneyInput(line.unitDiscount);
    if (line.unitPrice === null || quantity === null || discount === null) return { lineTotal: null };
    const price = BigInt(line.unitPrice), q = BigInt(quantity), d = BigInt(discount);
    if (d > price) return { lineTotal: null };
    subtotal += price * q; discountTotal += d * q;
    return { lineTotal: ((price - d) * q).toString() };
  });
  return { rows, subtotal: subtotal.toString(), discountTotal: discountTotal.toString(), total: (subtotal - discountTotal).toString() };
}

/** Errors that block saving a draft (Spanish). Returns [] when valid. */
export function validateDraft(lines) {
  const errors = [];
  if (!lines.length) errors.push("Añade al menos un artículo.");
  if (lines.length > 100) errors.push("Una venta admite como máximo 100 artículos distintos.");
  const seen = new Set();
  for (const line of lines) {
    if (seen.has(line.inventoryItemId)) errors.push(`${line.itemName} está repetido; usa una sola línea.`);
    seen.add(line.inventoryItemId);
    if (line.unitPrice === null) { errors.push(`${line.itemName} no tiene ficha comercial: configura su precio en Inventario.`); continue; }
    if (parseQuantityInput(line.quantity) === null) errors.push(`Cantidad no válida en ${line.itemName}: usa un entero mayor que cero.`);
    const discount = parseMoneyInput(line.unitDiscount);
    if (discount === null) errors.push(`Descuento no válido en ${line.itemName}: usa pesos enteros sin puntos.`);
    else if (BigInt(discount) > BigInt(line.unitPrice)) errors.push(`El descuento de ${line.itemName} supera su precio.`);
  }
  return errors;
}

/** Builds the return payload; at most the pending units of each line. */
export function buildReturn(sale, rows, reason) {
  const errors = [], lines = [];
  const balances = lineBalances(sale);
  for (const line of sale.lines) {
    const row = rows[line.id] ?? { resellable: "0", damaged: "0" };
    const resellable = /^\d+$/.test(String(row.resellable).trim()) ? Number(String(row.resellable).trim()) : NaN;
    const damaged = /^\d+$/.test(String(row.damaged).trim()) ? Number(String(row.damaged).trim()) : NaN;
    if (!Number.isSafeInteger(resellable) || !Number.isSafeInteger(damaged)) { errors.push(`Cantidades no válidas en ${line.itemName}.`); continue; }
    const received = resellable + damaged, pending = balances.get(line.id).pending;
    if (received > pending) errors.push(`${line.itemName}: como máximo ${pending} pendiente${pending === 1 ? "" : "s"}.`);
    else if (received > 0) lines.push({ saleLineId: line.id, receivedQuantity: received, resellableQuantity: resellable, damagedQuantity: damaged });
  }
  if (!lines.length && !errors.length) errors.push("Indica al menos una unidad devuelta.");
  const trimmed = String(reason ?? "").trim();
  if (trimmed.length < 3 || trimmed.length > 300) errors.push("Escribe un motivo de 3 a 300 caracteres.");
  return { errors, lines, reason: trimmed };
}

/** Same intention => same fingerprint => same operationId. */
export function intentFingerprint(action, saleId, body) { return JSON.stringify({ action, saleId, body }); }

const ERRORS = {
  STOCK_INSUFFICIENT: { title: "No hay existencias suficientes", detail: "Algún artículo no tiene unidades para esta venta.", action: "reload" },
  PRICE_CHANGED: { title: "El precio de un artículo cambió", detail: "Cambió su precio, o su oferta empezó o terminó, después de guardar el ticket. Actualiza los precios, revisa el total y cobra de nuevo.", action: "refreshPrices" },
  VERSION_CONFLICT: { title: "La venta cambió", detail: "Otra pestaña o persona la modificó. Recarga la venta y revisa antes de seguir.", action: "reload" },
  INVALID_TRANSITION: { title: "Esa acción ya no está disponible", detail: "La venta cambió de estado. Recarga para ver su estado actual.", action: "reload" },
  RETURN_EXCEEDS_SOLD: { title: "Devolverías más de lo pendiente", detail: "Ya se registró otra devolución. Recarga la venta para ver lo pendiente por línea.", action: "reload" },
  IDEMPOTENCY_CONFLICT: { title: "Operación ya registrada con otros datos", detail: "Recarga la venta antes de repetir la acción.", action: "reload" },
  PRICE_REQUIRED: { title: "Falta la ficha comercial", detail: "Un artículo no tiene precio configurado. Configúralo en Inventario.", action: null },
  INVALID_DISCOUNT: { title: "Descuento no válido", detail: "El descuento unitario no puede superar el precio.", action: null },
  // V-1: the price cut with its reason; I-7: the price of a service.
  DISCOUNT_REASON_REQUIRED: { title: "Falta el motivo de la rebaja", detail: "Toca el precio de la línea rebajada y elige o escribe el motivo.", action: null },
  PRICE_ABOVE_LIST: { title: "Precio final no válido", detail: "El precio final no puede ser mayor que el precio de hoy (el de lista o el de oferta). Toca el precio y corrígelo.", action: null },
  DISCOUNT_NOT_FOR_SERVICE: { title: "Rebaja no válida", detail: "El precio de un servicio se cambia directamente en su línea.", action: null },
  PRICE_NOT_EDITABLE: { title: "Precio no editable", detail: "Solo el precio de un servicio se cambia directamente; a un producto se le hace una rebaja con motivo.", action: null },
  SERVICE_PRICE_OUT_OF_RANGE: { title: "Precio del servicio no válido", detail: "Escribe un valor entero entre $ 0 y $ 1.000.000.000.000.", action: null },
  PART_NOT_SELLABLE: { title: "Un repuesto no se vende suelto", detail: "Un artículo de la venta es ahora un repuesto. Quítalo, o pásalo de nuevo a Inventario desde su ficha en Repuestos.", action: null },
  // I-12: archived with «Quitar variante» after the ticket was saved.
  VARIANT_ARCHIVED: { title: "Un producto se quitó del inventario", detail: "Una variante de la venta está archivada. Quítala de la venta, o reactívala en «Variantes quitadas» de su producto en Inventario.", action: null },
  ITEM_NOT_FOUND: { title: "Artículo no disponible", detail: "Un artículo ya no está en tu inventario. Quítalo del borrador.", action: null },
  RETURN_LINE_DUPLICATE: { title: "Línea repetida", detail: "Cada línea solo puede aparecer una vez por devolución.", action: null },
  RETURN_LINE_NOT_FOUND: { title: "Línea no encontrada", detail: "Recarga la venta e intenta de nuevo.", action: "reload" },
  CUSTOMER_ARCHIVED: { title: "Cliente archivado", detail: "Elige otro cliente o deja la venta sin cliente.", action: null },
  CUSTOMER_NOT_FOUND: { title: "Cliente no encontrado", detail: "Elige otro cliente o deja la venta sin cliente.", action: null },
  NOT_FOUND: { title: "Venta no encontrada", detail: "Puede que ya no exista en tu cuenta. Vuelve al listado.", action: "reload" },
  // Payments of a sale (F2a-2b).
  SALE_BALANCE_DUE: { title: "Falta dinero para entregar", detail: "Registra el resto del pago, fíalo a un cliente (si el fiado está disponible) o confirma la venta para entregar después.", action: null },
  PAYMENT_EXCEEDS_BALANCE: { title: "Los pagos superan lo que falta", detail: "La venta ya tenía pagos o su total cambió. Recarga, revisa los importes o usa «Pagar el total».", action: "reload" },
  CREDIT_INSUFFICIENT: { title: "El saldo a favor no alcanza", detail: "El cliente tiene menos saldo a favor del que intentas usar. Revisa el importe o usa otro medio.", action: "reload" },
  CUSTOMER_REQUIRED_FOR_CREDIT: { title: "Falta el cliente", detail: "Para fiar o usar saldo a favor, la venta necesita un cliente. Búscalo o créalo y vuelve a intentarlo.", action: null },
  LEGACY_SALE_PAYMENTS_UNSUPPORTED: { title: "Esta venta no registra pagos", detail: "Es una venta anterior al registro de pagos. Gestiónala desde Historial.", action: null },
  INVALID_PAYMENT_STATE: { title: "La venta ya no admite este pago", detail: "Cambió de estado. Recarga para ver su estado actual.", action: "reload" },
  INVALID_PAYMENT_INPUT: { title: "Revisa los datos", detail: "Algún importe, medio de pago, plazo (0 a 365 días), fecha o motivo no es válido. Corrígelo e intenta de nuevo.", action: null },
  INVALID_SALE_INPUT: { title: "Revisa los datos de la venta", detail: "Algún dato del ticket no es válido. Corrígelo e intenta de nuevo.", action: null },
  CREDIT_ALREADY_USED: { title: "Ese saldo a favor ya se usó", detail: "Recarga para ver el saldo actual del cliente.", action: "reload" },
  CUSTOMER_CHANGE_BLOCKED: { title: "No se puede cambiar el cliente", detail: "La venta ya se entregó o usa saldo a favor del cliente anterior.", action: "reload" },
  // Fiado (F2-2 API, F2-4a screens). CREDIT_LIMIT_EXCEEDED is normally shown with its figures and «Fiar de todas formas».
  CREDIT_LIMIT_EXCEEDED: { title: "Supera el cupo del cliente", detail: "Esta venta deja al cliente por encima de su cupo de fiado. Confirma si quieres fiarle de todas formas.", action: null },
  CREDIT_AMOUNT_MISMATCH: { title: "El fiado no coincide con lo que falta", detail: "El saldo de la venta cambió. Recarga, revisa los pagos y vuelve a intentarlo.", action: "reload" },
  CREDIT_NOT_ENABLED: { title: "El fiado no está disponible", detail: "Cobra el total o confirma la venta para entregar después.", action: null },
  DUE_DATE_UNCHANGED: { title: "Esa ya es la fecha de vencimiento", detail: "Elige otra fecha para cambiarla.", action: null },
  RECEIVABLES_UNAVAILABLE: { title: "No se pudo completar la operación", detail: "Reintenta: se enviará la misma operación y no se duplicará.", action: "retry" },
  // Cartera (F2-2 API, F2-4b page). RECEIPT_EXCEEDS_DEBT is normally shown with «Abonar el total».
  RECEIPT_EXCEEDS_DEBT: { title: "El abono supera lo que debe", detail: "Revisa el monto o abona el total de la deuda.", action: null },
  NO_OPEN_DEBT: { title: "No hay deuda pendiente", detail: "Ese documento ya está pagado o anulado. Recarga la cuenta del cliente.", action: "reload" },
  BALANCE_CHANGED: { title: "El saldo cambió", detail: "Otra operación cambió el saldo mientras registrabas. Recarga y revisa las cifras.", action: "reload" },
  RECEIPT_NOT_FOUND: { title: "Abono no encontrado", detail: "Recarga la cuenta del cliente.", action: "reload" },
  OPENING_DEBT_NOT_FOUND: { title: "Deuda inicial no encontrada", detail: "Recarga la cuenta del cliente.", action: "reload" },
  OPENING_DEBT_ALREADY_VOIDED: { title: "Esa deuda inicial ya está anulada", detail: "Recarga la cuenta del cliente.", action: "reload" },
  INVALID_RECEIVABLES_QUERY: { title: "No se pudo filtrar la lista", detail: "Quita los filtros y vuelve a intentarlo.", action: null },
  // F2a-3c rules.
  VOID_REQUIRES_REPLACEMENT: { title: "En una venta entregada, anula y registra el pago correcto", detail: "Usa «Anular y reemplazar»: la venta entregada no puede quedar con saldo.", action: "reload" },
  REPLACEMENT_AMOUNT_MISMATCH: { title: "El pago correcto debe ser por el mismo monto", detail: "Recarga la venta: el pago que reemplaza es por el mismo monto que el anulado.", action: "reload" },
  PAYMENTS_REQUIRED: { title: "Falta indicar cómo se pagó", detail: "Toda venta se confirma con sus pagos; para entregar después, el anticipo puede ser de $ 0.", action: null },
  // Corrections of the payments book (F2a-3b).
  PAYMENT_NOT_FOUND: { title: "Pago no encontrado", detail: "Recarga la venta para ver sus pagos actuales.", action: "reload" },
  PAYMENT_ALREADY_VOIDED: { title: "Ese pago ya está anulado", detail: "Recarga la venta para ver sus pagos actuales.", action: "reload" },
  PAYMENT_NOT_VOIDABLE: { title: "Ese movimiento no se anula", detail: "Solo se anulan pagos, usos de saldo a favor y devoluciones de dinero.", action: null },
  PAYMENT_ALREADY_REFUNDED: { title: "Ese dinero ya se devolvió", detail: "Primero anula la devolución de dinero y después el pago.", action: "reload" },
  REFUND_EXCEEDS_DUE: { title: "Devolverías más de lo pendiente", detail: "El dinero por devolver cambió. Recarga la venta y revisa el importe.", action: "reload" },
  REFUND_REQUIRES_NO_CUSTOMER: { title: "La venta tiene cliente", detail: "Con cliente, el dinero queda como saldo a favor; devuélveselo desde su saldo a favor.", action: "reload" },
  CREDIT_ENTRY_NOT_FOUND: { title: "Movimiento no encontrado", detail: "Recarga para ver el saldo a favor actual del cliente.", action: "reload" },
  // Phones by IMEI (I-5a API, I-5b screens).
  UNITS_REQUIRED: { title: "Elige los equipos", detail: "Cada celular de la venta necesita su equipo (IMEI): elige uno por cada unidad.", action: null },
  UNIT_NOT_AVAILABLE: { title: "Ese equipo ya no está disponible", detail: "Otra venta lo tomó o cambió de estado. Elige otro equipo.", action: null },
  UNIT_NOT_FOUND: { title: "No encontramos ese equipo", detail: "Puede que sea de otro producto. Elige de nuevo.", action: null },
  UNIT_REPEATED: { title: "Elegiste el mismo equipo dos veces", detail: "Cada unidad vendida es un equipo distinto.", action: null },
  UNITS_NOT_ALLOWED: { title: "Ese producto no lleva equipos", detail: "Solo los productos por unidad se venden con IMEI.", action: null },
  RETURN_UNITS_MISMATCH: { title: "Revisa los equipos devueltos", detail: "Marca cada equipo devuelto como revendible o dañado.", action: null },
  UNIT_RETURN_UNSUPPORTED: { title: "Falta el IMEI del equipo devuelto", detail: "Esta línea se vendió antes de registrar equipos: escribe el IMEI de cada equipo devuelto.", action: null },
  IMEI_TAKEN: { title: "Ese IMEI ya está registrado", detail: "Está en otro equipo de tu inventario. Revisa el número.", action: null },
  SERIAL_TAKEN: { title: "Ese serial ya está registrado", detail: "Está en otro equipo de tu inventario. Revisa el número.", action: null },
  IMEI_REPEATED: { title: "Hay un IMEI repetido", detail: "Cada equipo devuelto lleva su propio IMEI.", action: null },
  // Warranty claims (I-6).
  CLAIM_SALE_NOT_DELIVERED: { title: "La venta no está entregada", detail: "Solo se reclaman productos entregados.", action: "reload" },
  CLAIM_LINE_NOT_FOUND: { title: "No encontramos ese producto en la venta", detail: "Recarga la venta.", action: "reload" },
  CLAIM_LINE_RETURNED: { title: "Ese producto ya se devolvió", detail: "Una línea devuelta completa no admite reclamos.", action: "reload" },
  CLAIM_UNIT_REQUIRED: { title: "Elige el equipo del reclamo", detail: "En un celular el reclamo es de un equipo (IMEI).", action: null },
  CLAIM_UNIT_NOT_IN_SALE: { title: "Ese equipo ya no está en la venta", detail: "Recarga la venta.", action: "reload" },
  CLAIM_ALREADY_OPEN: { title: "Ya hay un reclamo abierto para ese producto", detail: "Resuélvelo antes de abrir otro.", action: "reload" },
  OUT_OF_WARRANTY_CONFIRMATION_REQUIRED: { title: "La garantía no está vigente", detail: "Confirma que abres el reclamo fuera de plazo y escribe el motivo.", action: null },
  CLAIM_NOT_FOUND: { title: "No encontramos ese reclamo", detail: "Recarga la venta.", action: "reload" },
  CLAIM_NOT_OPEN: { title: "Ese reclamo ya se resolvió", detail: "Recarga la venta para ver su estado.", action: "reload" },
  CLAIM_NOT_RESOLVED: { title: "El reclamo aún no está resuelto", detail: "Resuélvelo con un cambio o un rechazo antes de cerrarlo.", action: null },
  CLAIM_VERSION_CONFLICT: { title: "El reclamo cambió", detail: "Recarga la venta antes de seguir.", action: "reload" },
  REPLACEMENT_UNIT_REQUIRED: { title: "Elige el equipo nuevo", detail: "Un cambio de celular entrega otro equipo con su IMEI.", action: null },
  REPLACEMENT_UNIT_NOT_FOUND: { title: "No encontramos ese equipo", detail: "Elige otro equipo del mismo producto.", action: null },
  REPLACEMENT_UNIT_NOT_AVAILABLE: { title: "Ese equipo ya no está disponible", detail: "Otra venta lo tomó. Elige otro.", action: null },
  EXCHANGE_NO_STOCK: { title: "No hay unidades para el cambio", detail: "No queda ese producto disponible. Registra una entrada en Inventario o rechaza el reclamo.", action: null },
  CLAIM_UNIT_CHANGED: { title: "El equipo del reclamo ya no está en la venta", detail: "Se devolvió o se cambió. Recarga la venta.", action: "reload" },
};

/** Maps an API or network failure to a Spanish message and a clear next action. */
export function describeFailure(error) {
  const status = typeof error?.status === "number" ? error.status : null;
  if (status === null) return { title: "Sin conexión con el servidor", detail: "No sabemos si la acción se registró. Reintenta: se enviará la misma operación y no se duplicará.", action: "retry" };
  if (status === 401) return { title: "Tu sesión expiró", detail: "Inicia sesión de nuevo para continuar.", action: "login" };
  const known = ERRORS[error.code];
  if (known) return { ...known };
  if (status >= 500) return { title: "El servidor no pudo completar la acción", detail: "Reintenta: se enviará la misma operación y no se duplicará.", action: "retry" };
  return { title: "No se pudo completar la acción", detail: "Revisa los datos e intenta de nuevo.", action: null };
}

/** Items of the sale whose current stock is below the sold quantity (for STOCK_INSUFFICIENT). */
export function insufficientItems(lines, items) {
  return lines.flatMap(line => {
    const item = items.find(candidate => candidate.id === line.inventoryItemId);
    return item && item.stock < line.quantity ? [{ name: line.itemName, sku: line.sku, available: item.stock, requested: line.quantity }] : [];
  });
}

export function formatDate(value) {
  if (!value) return null;
  return new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Bogota" }).format(new Date(value));
}
