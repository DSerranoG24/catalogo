// Servicio técnico, F4-2 (docs/service-contract.md, 4 and 5): pure rules of an order, shared by the service and its tests. The database
// (migration 20261215100000_service_orders) enforces the same ones; here they get a clear answer before writing.
import { createHash } from "node:crypto";
import type { ServiceOrderOutcome, ServiceOrderStatus, ServiceOrderType } from "@prisma/client";

export class ServiceOrderError extends Error {
  /** `text`: a message more precise than the one of the code. Never with personal data. */
  constructor(readonly code: string, readonly details: Record<string, unknown> = {}, readonly text?: string) { super(code); this.name = "ServiceOrderError"; }
}
const fail = (code: string, details?: Record<string, unknown>, text?: string): never => { throw new ServiceOrderError(code, details, text); };

export const STATUS_LABELS: Record<ServiceOrderStatus, string> = {
  RECEIVED: "Recibido", DIAGNOSING: "En diagnóstico", QUOTED: "Presupuestado", APPROVED: "Aprobado", REJECTED: "Presupuesto rechazado", IN_REPAIR: "En reparación",
  AT_COLLEAGUE: "Donde un colega", NOT_REPAIRABLE: "Sin arreglo", READY: "Listo", DELIVERED: "Entregado", ABANDONED: "Abandonado", CANCELLED: "Cancelado",
};
/**
 * The filters of the design (docs/diseno/servicio.png). Every open order is in exactly one, so they add up to `open`. `ready` also has the ones to
 * give back without repairing; the ones at a colleague are in «En taller», not in «En reparación».
 */
export const STATUS_GROUPS = {
  toDiagnose: ["RECEIVED", "DIAGNOSING"], waitingApproval: ["QUOTED"], inRepair: ["APPROVED", "IN_REPAIR"], atColleague: ["AT_COLLEAGUE"], ready: ["REJECTED", "NOT_REPAIRABLE", "READY"],
} satisfies Record<string, ServiceOrderStatus[]>;
/** The card «En taller»: what has work pending in the workshop or at a colleague. */
export const WORKSHOP_STATUSES: ServiceOrderStatus[] = [...STATUS_GROUPS.toDiagnose, ...STATUS_GROUPS.inRepair, ...STATUS_GROUPS.atColleague];
/** «Para abandono»: ready for as many days as the order says (the same limit the database asks before ABANDONED). It is still in `ready`. */
export const isToAbandon = (order: { status: ServiceOrderStatus; readyAt: Date | null; abandonDays: number }, now = new Date()) =>
  order.status === "READY" && order.readyAt !== null && order.readyAt.getTime() + order.abandonDays * 86_400_000 <= now.getTime();
export const OPEN_STATUSES: ServiceOrderStatus[] = Object.values(STATUS_GROUPS).flat() as ServiceOrderStatus[];
export const isFinal = (status: ServiceOrderStatus) => !OPEN_STATUSES.includes(status);

export const orderCode = (number: number) => `OS-${String(number).padStart(4, "0")}`;

// ---- Status ----

/** The transitions of this phase. AT_COLLEAGUE, ABANDONED and WARRANTY orders arrive with F4-6; DELIVERED, with F4-5. */
type Transitions = Partial<Record<ServiceOrderStatus, ServiceOrderStatus[]>>;
const REPAIR: Transitions = {
  RECEIVED: ["DIAGNOSING", "NOT_REPAIRABLE", "CANCELLED"], DIAGNOSING: ["QUOTED", "NOT_REPAIRABLE", "CANCELLED"], QUOTED: ["APPROVED", "REJECTED", "NOT_REPAIRABLE", "CANCELLED"],
  APPROVED: ["IN_REPAIR", "NOT_REPAIRABLE", "CANCELLED"], REJECTED: ["READY", "NOT_REPAIRABLE", "CANCELLED"], IN_REPAIR: ["READY", "NOT_REPAIRABLE", "CANCELLED"],
  NOT_REPAIRABLE: ["READY", "CANCELLED"], READY: ["CANCELLED"],
};
const QUICK: Transitions = { RECEIVED: ["READY", "CANCELLED"], READY: ["CANCELLED"] };
/** What the owner can do now with an order; the panel shows these buttons. Going back to QUOTED is not here: it comes from raising the price. */
export const nextStatuses = (type: ServiceOrderType, status: ServiceOrderStatus): ServiceOrderStatus[] => (type === "REPAIR" ? REPAIR : type === "QUICK" ? QUICK : {})[status] ?? [];

export function assertOpen(order: { status: ServiceOrderStatus }) {
  if (isFinal(order.status)) fail("SERVICE_ORDER_FINAL", { status: order.status }, `La orden está en «${STATUS_LABELS[order.status]}» y ya no cambia.`);
}
export function assertTransition(order: { type: ServiceOrderType; status: ServiceOrderStatus }, to: ServiceOrderStatus) {
  assertOpen(order);
  const allowed = nextStatuses(order.type, order.status);
  if (!allowed.includes(to)) fail("SERVICE_TRANSITION_INVALID", { status: order.status, to, allowed }, `La orden está en «${STATUS_LABELS[order.status]}» y no puede pasar a «${STATUS_LABELS[to]}».`);
}

// ---- Price ----

type Prices = { diagnosticPrice: bigint | null; repairPrice: bigint | null };
/** How an order ends when it is READY, by the status it comes from. */
export const outcomeFrom = (status: ServiceOrderStatus): ServiceOrderOutcome => status === "REJECTED" || status === "NOT_REPAIRABLE" ? "NOT_REPAIRED" : "REPAIRED";

/**
 * What the customer pays (D2): repaired, the larger of the diagnosis and the repair; not repaired, only the diagnosis (0 without one); a quick
 * service, its price; a warranty, 0.
 */
export function serviceTotal(order: Prices & { type: ServiceOrderType; outcome: ServiceOrderOutcome }): bigint {
  const diagnosis = order.diagnosticPrice ?? 0n, repair = order.repairPrice ?? 0n;
  if (order.type === "WARRANTY") return 0n;
  if (order.type === "QUICK") return repair;
  return order.outcome === "REPAIRED" && repair > diagnosis ? repair : diagnosis;
}

/**
 * «Paga el cliente» (docs/diseno/servicio.png): what the order would charge as it is now. READY and later, its total. A repair has none before its
 * quote, and a cancelled order charges nothing: null.
 */
export function customerPays(order: Prices & { type: ServiceOrderType; status: ServiceOrderStatus; total: bigint | null }): bigint | null {
  if (order.total !== null) return order.total;
  if (order.status === "CANCELLED" || (order.type === "REPAIR" && order.status !== "NOT_REPAIRABLE" && order.repairPrice === null)) return null;
  return serviceTotal({ ...order, outcome: outcomeFrom(order.status) });
}

/** EDIT: nobody has answered yet, it just changes. LOWER: it goes down with its event and without a new approval. REQUOTE: it goes up, so it has to be approved again. */
export type PriceChange = { kind: "EDIT" | "LOWER" | "REQUOTE" } & Prices;
/** `undefined` keeps a price. */
export function planPriceChange(order: Prices & { type: ServiceOrderType; status: ServiceOrderStatus; approvedAt: Date | null }, input: { diagnosticPrice?: bigint | null; repairPrice?: bigint }): PriceChange {
  assertOpen(order);
  const { type, status } = order, beforeQuote = status === "RECEIVED" || status === "DIAGNOSING";
  const next: Prices = { diagnosticPrice: input.diagnosticPrice === undefined ? order.diagnosticPrice : input.diagnosticPrice, repairPrice: input.repairPrice ?? order.repairPrice };
  if (type === "WARRANTY") fail("SERVICE_PRICE_LOCKED", { status }, "Una garantía no se cobra.");
  if (type === "QUICK" && next.diagnosticPrice !== null) fail("SERVICE_PRICE_LOCKED", { status }, "Un servicio rápido no lleva diagnóstico: solo tiene un precio.");
  if (type === "REPAIR" && beforeQuote && next.repairPrice !== order.repairPrice) fail("SERVICE_QUOTE_FIRST", { status });
  // No diagnosis is worth 0. No repair price is below every one: writing the first one is a rise.
  const was = { diagnosis: order.diagnosticPrice ?? 0n, repair: order.repairPrice ?? -1n }, is = { diagnosis: next.diagnosticPrice ?? 0n, repair: next.repairPrice ?? -1n };
  if (was.diagnosis === is.diagnosis && was.repair === is.repair) fail("SERVICE_PRICE_UNCHANGED");
  if (beforeQuote || status === "QUOTED") return { kind: "EDIT", ...next };
  if (is.diagnosis > was.diagnosis || is.repair > was.repair) {
    if (status === "READY") fail("SERVICE_PRICE_READY", { status });
    if (status === "REJECTED" || status === "NOT_REPAIRABLE") fail("SERVICE_PRICE_LOCKED", { status });
    return { kind: "REQUOTE", ...next };
  }
  if (type === "REPAIR" && is.repair < was.repair && !order.approvedAt) fail("SERVICE_PRICE_LOCKED", { status });
  return { kind: "LOWER", ...next };
}

// ---- Logbook ----

/**
 * A note is never edited: another one annuls it. No column links them: the id of the note that annuls X is derived from X, so the primary key
 * lets X be annulled only once, also by two requests at the same time. UUID of version 8, the one RFC 9562 leaves for each application.
 */
export function annullingNoteId(noteId: string) {
  const hex = createHash("sha256").update(`service-note-annuls:v1:${noteId.toLowerCase()}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
/** Each note with the one it annuls and the one that annuls it. */
export function linkNotes<T extends { id: string }>(notes: T[]): (T & { annulsId: string | null; annulledById: string | null })[] {
  const ids = new Set(notes.map(note => note.id)), annuls = new Map(notes.map(note => [annullingNoteId(note.id), note.id]));
  return notes.map(note => { const by = annullingNoteId(note.id); return { ...note, annulsId: annuls.get(note.id) ?? null, annulledById: ids.has(by) ? by : null }; });
}
