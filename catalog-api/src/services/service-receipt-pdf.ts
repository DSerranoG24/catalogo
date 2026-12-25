import { PDFDocument } from "pdfkit";
import type { ServiceOrderOutcome, ServiceOrderStatus, ServiceOrderType } from "@prisma/client";
import { ACCESSORIES } from "../schemas/service-order.schema";
import { orderCode, STATUS_LABELS } from "./service-orders";

/**
 * «Orden de servicio» (F4-8, docs/service-contract.md, 24): the only document of an order. It is made again whenever it is asked, with what there is until then:
 * reception, work and delivery; a part that has not happened says «Pendiente». The data are named one by one, so nothing that is only for the workshop gets
 * here: no password (not even that there is one), no internal notes, no costs, no colleague and no reason of a change.
 */
export type ServiceReport = {
  number: number; type: ServiceOrderType; status: ServiceOrderStatus; outcome: ServiceOrderOutcome | null; printedAt: Date; receivedAt: Date;
  /** The last correction of something printed here (F4-2b): this copy may differ from the one the customer took. */
  correctedAt: Date | null;
  /** The copy of «Mi negocio» and the terms that the order keeps since that day. */
  seller: { name: string | null; phone: string | null; address: string | null; nit: string | null };
  terms: string | null; abandonDays: number;
  customer: { name: string | null; phone: string | null } | null;
  device: { name: string; color: string | null; imei: string | null; serial: string | null } | null;
  /** F4-6: what the warranty is of («la reparación OS-0012»). Null in any other order. */
  warrantyOf: string | null;
  accessories: string[]; accessoriesNote: string | null; checklist: Record<string, string>; reportedFault: string | null; diagnosticPrice: bigint | null;
  /** The one in force and, if it changed, the one before. */
  estimate: { amount: bigint; note: string | null; previous: bigint | null } | null;
  advances: { label: string; amount: bigint; at: Date }[];
  workDescription: string | null; notes: string[];
  /** The parts that stay in the device and the products included: without a price of their own. The products charged, with theirs. */
  included: Row[]; products: (Row & { total: bigint })[];
  /** What the customer pays as the order is now: null while there is no quote, and in an order that charges nothing. */
  service: bigint | null; total: bigint | null;
  delivery: null | {
    at: Date; pickupName: string | null; finalApproved: boolean;
    /** The payments that are in force and the balance, as they are when the PDF is made. `returned`: its sale was given back. */
    payments: { label: string; amount: bigint; at: Date }[]; balance: bigint; dueDate: string | null; returned: boolean;
    warranty: { days: number; endsOn: string; note: string | null } | null;
  };
};
type Row = { name: string; quantity: number };

const ACCESSORY_LABELS: Record<(typeof ACCESSORIES)[number], string> = { CHARGER: "Cargador", CASE: "Forro", SIM: "SIM", MEMORY_CARD: "Memoria", OTHER: "Otro" };
/** Same words as the panel (catalog-generator/lib/service-ui.mjs). */
export const CHECKLIST_LABELS: Record<string, string> = { powersOn: "Enciende", screen: "Pantalla", touch: "Táctil", cameras: "Cámaras", buttons: "Botones", charging: "Carga", audio: "Audio", signal: "Señal", scratches: "Rayones o golpes", moisture: "Humedad" };
const SEEN: Record<string, [string, string]> = { powersOn: ["Sí", "No"], charging: ["Sí", "No"], scratches: ["No tiene", "Sí tiene"], moisture: ["No tiene", "Sí tiene"] };
const reviewed = (key: string, value: string | undefined) => value === "OK" ? SEEN[key]?.[0] ?? "Bien" : SEEN[key]?.[1] ?? "Con daño";

const shortDay = (value: Date) => new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "2-digit", month: "2-digit" }).format(value);
const money = (amount: bigint) => `$ ${amount.toLocaleString("es-CO")}`;
const date = (value: Date) => new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", dateStyle: "long", timeStyle: "short" }).format(value);
const moment = (value: Date) => new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", dateStyle: "medium", timeStyle: "short" }).format(value);
// The built-in print font covers Spanish text; what it has no glyph for is shown as «?», as in the quotations.
const printable = (value: string) => value.normalize("NFC").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, "\"").replace(/[\u2013\u2014\u2022]/g, "-").replace(/[\u202f\u2009]/g, " ").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").replace(/[^\u0020-\u00ff\n\t]/gu, "?");
/** How long the customer has, always printed: the terms of the owner may not say it (decision D8). */
export const pickupText = (days: number) => `Cuando te avisemos que el equipo está listo, tienes ${days} ${days === 1 ? "día" : "días"} para recogerlo. Después de ese plazo, el negocio puede tratarlo como abandonado.`;

const LEFT = 48, WIDTH = 499, BOTTOM = 762, BLUE = "#0450E5", INK = "#0B1B3B", MUTED = "#5B6B8C";

type Sheet = { section: (text: string, pending?: boolean) => void; write: (text: string, options?: { x?: number; width?: number; fontSize?: number; bold?: boolean; color?: string; gap?: number }) => void; title: (text: string) => void; grid: (cells: [string, string][], columns?: number) => void; signatures: (names: string[]) => void };
/** The business with its logo, the name of the document and the numbered pages. */
async function sheet(data: { number: number; seller: ServiceReport["seller"]; name: string; at: Date; subtitle: string }, content: (sheet: Sheet) => void, logo?: Buffer): Promise<Buffer> {
  const code = orderCode(data.number);
  const doc = new PDFDocument({ size: "A4", margin: LEFT, bufferPages: true, info: { Title: `${data.name} ${code}`, Author: printable(data.seller.name ?? "Vitrinaya"), CreationDate: data.at } });
  const chunks: Buffer[] = [];
  let size = 0;
  const completed = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer) => { size += chunk.length; if (size > 8 * 1024 * 1024) doc.destroy(new Error("SERVICE_RECEIPT_TOO_LARGE")); else chunks.push(chunk); });
    doc.once("error", reject); doc.once("end", () => resolve(Buffer.concat(chunks)));
  });
  try {
    if (logo) { try { doc.image(logo, 447, 44, { fit: [100, 60], align: "right" }); } catch { /* Without its logo the receipt is still valid. */ } }
    let y = 46;
    const room = (height: number) => { if (y + height > BOTTOM) { doc.addPage(); y = 48; } };
    const write = (text: string, { x = LEFT, width = WIDTH, fontSize = 10, bold = false, color = INK, gap = 5 } = {}) => {
      const value = printable(text);
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(fontSize);
      const height = doc.heightOfString(value, { width, lineGap: 2 });
      // A long text goes on in the next page by itself; a short one moves whole.
      if (height < BOTTOM - 48) room(height);
      doc.fillColor(color).text(value, x, y, { width, lineGap: 2 });
      y = doc.y + gap;
    };
    const title = (text: string) => { room(42); y += 5; write(text, { fontSize: 9, bold: true, color: MUTED, gap: 3 }); };
    /** One of the three parts of the document. */
    const section = (text: string, pending = false) => {
      room(pending ? 34 : 110); y += 9;
      doc.rect(LEFT, y, WIDTH, 22).fill(pending ? "#F4F6FB" : "#E8EFFE");
      doc.font("Helvetica-Bold").fontSize(11).fillColor(pending ? MUTED : BLUE).text(text, LEFT + 10, y + 6.5, { width: 300, lineBreak: false });
      if (pending) doc.font("Helvetica").fontSize(10).fillColor(MUTED).text("Pendiente", LEFT, y + 7, { width: WIDTH - 10, align: "right", lineBreak: false });
      y += 28;
    };
    /** Columns of «label: value»; a row is as high as its tallest cell. */
    const grid = (cells: [string, string][], columns = 2) => {
      const step = (WIDTH + 13) / columns, width = step - 13;
      for (let index = 0; index < cells.length; index += columns) {
        const pair = cells.slice(index, index + columns);
        const heights = pair.map(([, value]) => { doc.font("Helvetica").fontSize(10.5); return doc.heightOfString(printable(value), { width, lineGap: 2 }) + 13; });
        room(Math.max(...heights) + 6);
        const start = y;
        pair.forEach(([name, value], column) => {
          const x = LEFT + column * step;
          doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(printable(name), x, start, { width });
          doc.font("Helvetica").fontSize(10.5).fillColor(INK).text(printable(value), x, start + 12, { width, lineGap: 2 });
        });
        y = start + Math.max(...heights) + 6;
      }
    };

    write(data.seller.name ?? "Servicio técnico", { fontSize: 15, bold: true, width: 380, gap: 3 });
    const contact = [data.seller.nit && `NIT ${data.seller.nit}`, data.seller.phone && `Tel. ${data.seller.phone}`, data.seller.address].filter((value): value is string => Boolean(value));
    if (contact.length) write(contact.join("  ·  "), { fontSize: 9, color: MUTED, width: 380 });
    y = Math.max(y, logo ? 112 : y) + 8;
    write(`${data.name} ${code}`, { fontSize: 19, bold: true, color: BLUE, gap: 2 });
    write(data.subtitle, { fontSize: 9.5, color: MUTED });

    /** With room above each line to sign by hand. */
    const signatures = (names: string[]) => {
      room(76); y += 50;
      const step = (WIDTH + 16) / names.length;
      for (const [index, text] of names.entries()) {
        const x = LEFT + index * step;
        doc.strokeColor(MUTED).lineWidth(0.8).moveTo(x, y).lineTo(x + step - 16, y).stroke();
        doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(text, x, y + 5, { width: step - 16 });
      }
      y += 22;
    };
    content({ section, write, title, grid, signatures });
    const pages = doc.bufferedPageRange();
    for (let page = pages.start; page < pages.start + pages.count; page++) {
      doc.switchToPage(page);
      doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(`${code}  ·  ${page + 1}/${pages.count}`, LEFT, 780, { width: WIDTH, align: "center", lineBreak: false });
    }
    doc.end();
  } catch (error) { doc.destroy(error instanceof Error ? error : new Error("SERVICE_RECEIPT_FAILED")); }
  return completed;
}

const calendarDay = (value: string) => new Intl.DateTimeFormat("es-CO", { timeZone: "UTC", dateStyle: "long" }).format(new Date(`${value}T00:00:00Z`));
const units = (row: Row) => row.quantity > 1 ? `${row.quantity} × ${row.name}` : row.name;
export const ESTIMATE_NOTICE = "Valor estimado: puede cambiar tras la revisión.";

/** How the work is, for the customer. A device at a colleague is «En reparación»: who has it is only for the workshop. */
function workState({ status, outcome, type }: ServiceReport) {
  if (type === "QUICK") return status === "CANCELLED" ? "No se hizo el servicio." : null;
  switch (status) {
    case "RECEIVED": case "DIAGNOSING": return "En diagnóstico.";
    case "QUOTED": return "Presupuesto pendiente de la respuesta del cliente.";
    case "APPROVED": return "Presupuesto aprobado. La reparación no ha empezado.";
    case "REJECTED": return "El cliente no aprobó el presupuesto: el equipo se devuelve sin reparar.";
    case "IN_REPAIR": case "AT_COLLEAGUE": return "En reparación.";
    case "NOT_REPAIRABLE": return "El equipo no tiene arreglo.";
    case "CANCELLED": return "La orden se canceló: el equipo se devuelve sin terminar la reparación.";
    default: return outcome === "NOT_REPAIRED" ? "El equipo se entrega sin reparar." : "Reparación terminada.";
  }
}
const valueLabel = (status: ServiceOrderStatus) => ["READY", "DELIVERED", "NOT_REPAIRABLE"].includes(status) ? "Valor final" : ["QUOTED", "REJECTED"].includes(status) ? "Valor presupuestado" : "Valor aprobado";

function reception(data: ServiceReport, { section, write, title, grid }: Sheet) {
  const quick = data.type === "QUICK";
  section("1. Recepción");
  grid([["Recibido", moment(data.receivedAt)], ["Cliente", data.customer?.name || "Sin registrar"], ["Teléfono", data.customer?.phone || "-"],
    ...(data.device ? [["Equipo", data.device.name || "-"], ["Color", data.device.color || "-"], ["IMEI", data.device.imei || "Sin registrar"], ["Serial", data.device.serial || "Sin registrar"]] as [string, string][] : [])], 4);
  if (quick) return;
  if (data.warrantyOf) write(`Se recibe por garantía de ${data.warrantyOf}.`, { bold: true });
  title("Falla reportada por el cliente"); write(data.reportedFault || "-");
  title("Estado en que se recibe");
  const keys = Object.keys(CHECKLIST_LABELS), seen = keys.filter(key => ["OK", "FAIL"].includes(data.checklist[key]!)), rest = keys.filter(key => !seen.includes(key));
  if (seen.length) grid(seen.map(key => [CHECKLIST_LABELS[key]!, reviewed(key, data.checklist[key])]), 5);
  if (rest.length) write(seen.length ? `Sin probar: ${rest.map(key => CHECKLIST_LABELS[key]!.toLowerCase()).join(", ")}.` : "No se revisó el estado físico al recibirlo.", { gap: 4 });
  const left = data.accessories.map(key => ACCESSORY_LABELS[key as (typeof ACCESSORIES)[number]] ?? key);
  write(`Accesorios que deja: ${left.length ? left.join(", ") : "ninguno"}${data.accessoriesNote ? ` (${data.accessoriesNote})` : ""}`);
  if (data.estimate) {
    const { amount, note, previous } = data.estimate;
    title("Valor estimado");
    write(`${money(amount)}${previous === null ? "" : `  (antes ${money(previous)})`}`, { fontSize: 13, bold: true, gap: 2 });
    write(note ? `${ESTIMATE_NOTICE} Nota: ${note}` : ESTIMATE_NOTICE, { fontSize: 9 });
  }
  if (data.diagnosticPrice) { title("Diagnóstico"); write(`${money(data.diagnosticPrice)}. Se cobra si no se hace la reparación; si se hace, ya va incluido en su precio.`, { gap: 3 }); }
  if (data.advances.length) { title("Anticipos"); grid(data.advances.map(entry => [`${entry.label}  ·  ${shortDay(entry.at)}`, money(entry.amount)]), 4); }
  title("Condiciones");
  if (data.terms) write(data.terms, { fontSize: 9 });
  write(pickupText(data.abandonDays), { fontSize: 9, bold: true });
}

function work(data: ServiceReport, { section, write, title, grid }: Sheet) {
  const quick = data.type === "QUICK", ended = data.status === "CANCELLED" || data.status === "ABANDONED", repaired = data.outcome !== "NOT_REPAIRED" && !["REJECTED", "NOT_REPAIRABLE"].includes(data.status);
  if (data.status === "RECEIVED" && !quick) return section("2. Trabajo realizado", true);
  section("2. Trabajo realizado");
  const state = workState(data); if (state) write(state, { bold: true });
  if (data.workDescription) { title(quick ? "Servicio" : repaired ? "Diagnóstico y trabajo" : "Diagnóstico"); write(data.workDescription); }
  if (data.notes.length) { title("Notas para el cliente"); for (const note of data.notes) write(`-  ${note}`); }
  if (data.included.length) { title("Repuestos y productos incluidos en el valor"); for (const row of data.included) write(`-  ${units(row)}`, { gap: 2 }); }
  if (data.type === "WARRANTY") { title("Valor"); write(data.total ? money(data.total) : "Sin costo para el cliente.", { fontSize: 13, bold: true }); }
  else if (data.total !== null) {
    title(valueLabel(data.status));
    if (data.products.length) grid([...(data.service ? [[quick ? "Servicio" : repaired ? "Reparación" : "Diagnóstico", money(data.service)] as [string, string]] : []), ...data.products.map(row => [units(row), money(row.total)] as [string, string])], 3);
    write(data.total > 0n ? `${data.products.length ? "Total: " : ""}${money(data.total)}` : "Sin costo para el cliente.", { fontSize: 13, bold: true });
    if (data.delivery?.finalApproved) write("El cliente aprobó este valor, mayor que el estimado.", { fontSize: 9, color: MUTED });
  }
  if (ended) return;
  const warranty = data.delivery?.warranty;
  title(quick ? "Garantía del servicio" : "Garantía de la reparación");
  if (warranty) { write(`${warranty.days} ${warranty.days === 1 ? "día" : "días"}, hasta el ${calendarDay(warranty.endsOn)}.`, { bold: true }); if (warranty.note) write(warranty.note, { fontSize: 9.5 }); }
  else write(data.delivery ? "Se entrega sin garantía del taller." : repaired ? "Se define al entregar el equipo." : "No aplica: el equipo no se repara.");
}

function handover(data: ServiceReport, { section, write, title, grid }: Sheet) {
  if (data.status === "CANCELLED" || data.status === "ABANDONED") {
    section("3. Entrega");
    return write(data.status === "CANCELLED" ? "La orden se canceló y no se cobró." : `El equipo no se recogió en los ${data.abandonDays} días acordados y se dejó como abandonado.`, { bold: true });
  }
  if (!data.delivery) return section("3. Entrega", true);
  const { at, pickupName, payments, balance, dueDate, returned } = data.delivery;
  section("3. Entrega");
  grid([["Entregado", moment(at)], ...(pickupName || data.type !== "QUICK" ? [["Quién recoge", pickupName || "Sin registrar"] as [string, string]] : [])], 3);
  if (payments.length) { title("Pagos"); grid(payments.map(payment => [`${payment.label}  ·  ${shortDay(payment.at)}`, money(payment.amount)]), 3); }
  if (returned) write("El cobro de esta orden tuvo una devolución.", { bold: true });
  else write(balance > 0n ? `Saldo pendiente: ${money(balance)}${dueDate ? `  ·  vence el ${calendarDay(dueDate)}` : ""}` : data.total ? "Pagado por completo. Saldo: $ 0" : "No había nada que cobrar.", { fontSize: 11, bold: true });
}

export const generateServiceReportPdf = (data: ServiceReport, logo?: Buffer) => {
  const status = data.status === "AT_COLLEAGUE" ? STATUS_LABELS.IN_REPAIR : STATUS_LABELS[data.status];
  return sheet({ number: data.number, seller: data.seller, name: "Orden de servicio", at: data.printedAt,
    subtitle: [`Estado: ${status}`, `Impresa el ${date(data.printedAt)}`, data.correctedAt && `Datos corregidos el ${shortDay(data.correctedAt)}`].filter(Boolean).join("  ·  ") }, page => {
    reception(data, page); work(data, page); handover(data, page);
    page.signatures([...(data.type === "QUICK" ? [] : ["Firma del cliente al dejar", "Recibido por"]), "Firma del cliente al recoger", "Entregado por"]);
  }, logo);
};
