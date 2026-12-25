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

/** A quick service may be delivered as it is received; a warranty is not quoted. Since F4-6 a repair may go to a colleague, and ABANDONED is asked apart (nextStatuses). */
type Transitions = Partial<Record<ServiceOrderStatus, ServiceOrderStatus[]>>;
const REPAIR: Transitions = {
  RECEIVED: ["DIAGNOSING", "NOT_REPAIRABLE", "CANCELLED"], DIAGNOSING: ["QUOTED", "NOT_REPAIRABLE", "CANCELLED"], QUOTED: ["APPROVED", "REJECTED", "NOT_REPAIRABLE", "CANCELLED"],
  APPROVED: ["IN_REPAIR", "NOT_REPAIRABLE", "CANCELLED"], REJECTED: ["READY", "NOT_REPAIRABLE", "CANCELLED"], IN_REPAIR: ["READY", "AT_COLLEAGUE", "NOT_REPAIRABLE", "CANCELLED"],
  AT_COLLEAGUE: ["READY", "IN_REPAIR", "NOT_REPAIRABLE"], NOT_REPAIRABLE: ["READY", "CANCELLED"], READY: ["DELIVERED", "CANCELLED"],
};
const WARRANTY: Transitions = { ...REPAIR, DIAGNOSING: ["IN_REPAIR", "NOT_REPAIRABLE", "CANCELLED"], QUOTED: [], APPROVED: [], REJECTED: [] };
const QUICK: Transitions = { RECEIVED: ["READY", "DELIVERED", "CANCELLED"], READY: ["DELIVERED", "CANCELLED"] };
/**
 * What the owner can do now with an order; the panel shows these buttons. Going back to QUOTED is not here: it comes from raising the price.
 * `late`: the days of the order passed since it is ready (isToAbandon), so it can also be left as abandoned.
 */
export const nextStatuses = (type: ServiceOrderType, status: ServiceOrderStatus, late = false): ServiceOrderStatus[] =>
  [...({ REPAIR, QUICK, WARRANTY }[type][status] ?? []), ...(late && status === "READY" ? ["ABANDONED" as const] : [])];

export function assertOpen(order: { status: ServiceOrderStatus }) {
  if (isFinal(order.status)) fail("SERVICE_ORDER_FINAL", { status: order.status }, `La orden está en «${STATUS_LABELS[order.status]}» y ya no cambia.`);
}
export function assertTransition(order: { type: ServiceOrderType; status: ServiceOrderStatus }, to: ServiceOrderStatus) {
  assertOpen(order);
  // Where the device is comes first: its return has what the colleague charged (service-order-colleague.ts).
  if (order.status === "AT_COLLEAGUE") fail("SERVICE_COLLEAGUE_FIRST");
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
 * What the customer pays for the service as the order is now. READY and later, its total. A repair has none before its quote, and an order that
 * was cancelled or abandoned charges nothing: null.
 */
export function servicePays(order: Prices & { type: ServiceOrderType; status: ServiceOrderStatus; total: bigint | null }): bigint | null {
  if (order.status === "CANCELLED" || order.status === "ABANDONED") return null;
  if (order.total !== null) return order.total;
  if ( (order.type === "REPAIR" && order.status !== "NOT_REPAIRABLE" && order.repairPrice === null)) return null;
  return serviceTotal({ ...order, outcome: outcomeFrom(order.status) });
}
type Charged = { billing: string | null; quantity: number | null; unitPrice: bigint | null; unitDiscount: bigint; restockedAt: Date | null };
/** F4-6: the products of the order that the customer pays, at the price agreed the day they were added. */
export const productsPay = (costs: Charged[]) => costs.filter(row => row.billing === "CHARGED" && !row.restockedAt).reduce((sum, row) => sum + (row.unitPrice! - row.unitDiscount) * BigInt(row.quantity!), 0n);
/** «Paga el cliente» (docs/diseno/servicio.png): the service plus the products charged. Without a quote there is no figure yet. */
export function customerPays(order: Parameters<typeof servicePays>[0], products = 0n): bigint | null {
  const service = servicePays(order);
  return service === null ? null : service + products;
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
    if (status === "AT_COLLEAGUE") fail("SERVICE_COLLEAGUE_FIRST");
    if (status === "READY") fail("SERVICE_PRICE_READY", { status });
    if (status === "REJECTED" || status === "NOT_REPAIRABLE") fail("SERVICE_PRICE_LOCKED", { status });
    return { kind: "REQUOTE", ...next };
  }
  if (type === "REPAIR" && is.repair < was.repair && !order.approvedAt) fail("SERVICE_PRICE_LOCKED", { status });
  return { kind: "LOWER", ...next };
}

// ---- Estimated value (F4-8) ----

export type EstimateInput = { amount: bigint; note?: string | null; reason?: string | null };
/** A repair that is still open, in any status. The first value needs no reason; changing the amount or its note does. An absent note is the one there was. */
export function planEstimate(order: { type: ServiceOrderType; status: ServiceOrderStatus }, last: { amount: bigint; note: string | null } | null, input: EstimateInput) {
  assertOpen(order);
  if (order.type !== "REPAIR") fail("SERVICE_ESTIMATE_TYPE");
  const amount = input.amount, note = input.note === undefined ? last?.note ?? null : input.note, reason = last ? input.reason ?? null : null;
  if (last && amount === last.amount && note === last.note) fail("SERVICE_ESTIMATE_UNCHANGED");
  if (last && !reason) fail("SERVICE_ESTIMATE_REASON");
  return { amount, note, reason };
}
type EstimateRow = { kind: string; amount: bigint; note: string | null };
/** The estimate in force of rows in their order. `previous`: the amount before, if it was another. `needsApproval`: delivering it now asks if the customer approved the value. */
export function estimateView(rows: EstimateRow[], order: { status: ServiceOrderStatus }, pays: bigint | null) {
  const values = rows.filter(row => row.kind === "ESTIMATE"), current = values.at(-1);
  if (!current) return null;
  return { amount: current.amount, note: current.note, previous: values.filter(row => row.amount !== current.amount).at(-1)?.amount ?? null, needsApproval: !isFinal(order.status) && pays !== null && pays > current.amount };
}

// ---- Reception (F4-2b) ----

type Intake = { deviceColor: string | null; deviceImei: string | null; deviceSerial: string | null; accessories: string[]; accessoriesNote: string | null; reportedFault: string | null; intakeNotes: string | null; intakeChecklist: unknown };
type IntakeInput = { color?: string | null; imei?: string | null; serial?: string | null; accessories?: string[]; accessoriesNote?: string | null; reportedFault?: string; intakeNotes?: string | null; checklist?: Record<string, string | undefined> };
/** The columns of a correction, with their names in the API. */
const INTAKE_FIELDS = { color: "deviceColor", imei: "deviceImei", serial: "deviceSerial", accessories: "accessories", accessoriesNote: "accessoriesNote", reportedFault: "reportedFault", intakeNotes: "intakeNotes", checklist: "intakeChecklist" } as const;
/** A list without its order, and a checklist without the one of its keys. */
const comparable = (value: unknown) => JSON.stringify(Array.isArray(value) ? [...value].sort() : value && typeof value === "object" ? Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a < b ? -1 : 1) : value ?? null);
/**
 * What a correction writes, and its event: each field that really changes, with the value before and after. The database asks for exactly these
 * values in the same transaction. A quick service has no reception: only the data of its device, if it has one.
 */
export function planIntakeChange(order: Intake & { type: ServiceOrderType; status: ServiceOrderStatus; deviceModelId: string | null }, input: IntakeInput) {
  assertOpen(order);
  const data: Record<string, unknown> = {}, changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const [field, column] of Object.entries(INTAKE_FIELDS) as [keyof typeof INTAKE_FIELDS, (typeof INTAKE_FIELDS)[keyof typeof INTAKE_FIELDS]][]) {
    const value = input[field];
    if (value === undefined) continue;
    const device = field === "color" || field === "imei" || field === "serial";
    if (device ? !order.deviceModelId : order.type === "QUICK") fail("SERVICE_INTAKE_FIELD", { field }, device ? "Esta orden no tiene un equipo: no se le puede anotar color, IMEI ni serial." : "Un servicio rápido no tiene recepción: solo se puede corregir el color, el IMEI o el serial de su equipo.");
    const to = field === "checklist" ? Object.fromEntries(Object.entries(value as object).filter(([, item]) => item !== undefined)) : value;
    if (comparable(to) === comparable(order[column])) continue;
    data[column] = to; changes[column] = { from: order[column] ?? null, to };
  }
  if (!Object.keys(changes).length) fail("SERVICE_INTAKE_UNCHANGED");
  return { data, changes };
}
type DeviceNames = Record<"deviceBrandId" | "deviceBrandLabel" | "deviceModelId" | "deviceModelLabel", string | null>;
/** F4-5: the brand and the model of an open order that has a device. */
export function planDeviceChange(order: DeviceNames, next: DeviceNames) {
  const keys = (["deviceBrandId", "deviceBrandLabel", "deviceModelId", "deviceModelLabel"] as const).filter(key => next[key] !== order[key]);
  if (!keys.some(key => key === "deviceBrandLabel" || key === "deviceModelLabel")) fail("SERVICE_INTAKE_UNCHANGED");
  return { data: Object.fromEntries(keys.map(key => [key, next[key]])), changes: Object.fromEntries(keys.map(key => [key, { from: order[key], to: next[key] }])) };
}
type Change = { from: unknown; to: unknown };
/** The changes of an event with the names of the API: no id of the dictionary. A part that did not change keeps the text that the order had. */
export const intakeChangesView = (changes: unknown): Record<string, Change> | null => changes && typeof changes === "object"
  ? Object.fromEntries([...Object.entries(INTAKE_FIELDS), ["brand", "deviceBrandLabel"], ["model", "deviceModelLabel"]].flatMap(([field, column]) => column! in changes ? [[field!, (changes as Record<string, Change>)[column!]!]] : [])) : null;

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
