import { PDFDocument } from "pdfkit";
import { ACCESSORIES } from "../schemas/service-order.schema";
import { orderCode } from "./service-orders";

/**
 * «Comprobante de recibido» (F4-4, docs/service-contract.md, 8 and 20): what the customer takes away when the device stays. The data are named
 * one by one, so nothing that is only for the workshop gets here: no password (not even that there is one), no internal notes, no costs.
 */
export type ServiceReceipt = {
  number: number; receivedAt: Date;
  /** The last correction of something printed here (F4-2b): this copy may differ from the one the customer took. */
  correctedAt?: Date | null;
  /** The copy of «Mi negocio» and the terms that the order keeps since that day. */
  seller: { name: string | null; phone: string | null; address: string | null; nit: string | null };
  terms: string | null; abandonDays: number;
  customer: { name: string | null; phone: string | null } | null;
  device: { name: string; color: string | null; imei: string | null; serial: string | null };
  /** F4-6: what the warranty is of («la reparación OS-0012»). Null in any other order. */
  warrantyOf?: string | null;
  accessories: string[]; accessoriesNote: string | null; checklist: Record<string, string>; reportedFault: string | null; diagnosticPrice: bigint | null;
};

/**
 * «Comprobante de entrega» (F4-5): what was done, how it was paid and until when it has a warranty. With the same care: no password, no costs and
 * only the notes for the customer.
 */
export type ServiceDeliveryReceipt = {
  number: number; receivedAt: Date; deliveredAt: Date; seller: ServiceReceipt["seller"]; customer: ServiceReceipt["customer"]; device: ServiceReceipt["device"] | null;
  warrantyOf?: string | null; reportedFault: string | null; workDescription: string | null; repaired: boolean; notes: string[];
  /** F4-6: the products. The ones included have no price, so that nobody asks for a discount instead. */
  included?: { name: string; quantity: number }[]; products?: { name: string; quantity: number; total: bigint }[]; service?: bigint;
  /** The payments that are in force and the balance, as they are when the PDF is made. `returned`: its sale was given back. */
  total: bigint; payments: { label: string; amount: bigint; at: Date }[]; balance: bigint; dueDate: string | null; returned: boolean;
  warranty: { days: number; endsOn: string; note: string | null } | null;
};

const ACCESSORY_LABELS: Record<(typeof ACCESSORIES)[number], string> = { CHARGER: "Cargador", CASE: "Forro", SIM: "SIM", MEMORY_CARD: "Memoria", OTHER: "Otro" };
/** Same words as the panel (catalog-generator/lib/service-ui.mjs). */
export const CHECKLIST_LABELS: Record<string, string> = { powersOn: "Enciende", screen: "Pantalla", touch: "Táctil", cameras: "Cámaras", buttons: "Botones", charging: "Carga", audio: "Audio", signal: "Señal", scratches: "Rayones o golpes", moisture: "Humedad" };
const SEEN: Record<string, [string, string]> = { powersOn: ["Sí", "No"], charging: ["Sí", "No"], scratches: ["No tiene", "Sí tiene"], moisture: ["No tiene", "Sí tiene"] };
const reviewed = (key: string, value: string | undefined) => value === "OK" ? SEEN[key]?.[0] ?? "Bien" : value === "FAIL" ? SEEN[key]?.[1] ?? "Con daño" : "No se probó";

const shortDay = (value: Date) => new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "2-digit", month: "2-digit" }).format(value);
const money = (amount: bigint) => `$ ${amount.toLocaleString("es-CO")}`;
const date = (value: Date) => new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", dateStyle: "long", timeStyle: "short" }).format(value);
// The built-in print font covers Spanish text; what it has no glyph for is shown as «?», as in the quotations.
const printable = (value: string) => value.normalize("NFC").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, "\"").replace(/[\u2013\u2014\u2022]/g, "-").replace(/[\u202f\u2009]/g, " ").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").replace(/[^\u0020-\u00ff\n\t]/gu, "?");
/** How long the customer has, always printed: the terms of the owner may not say it (decision D8). */
export const pickupText = (days: number) => `Cuando te avisemos que el equipo está listo, tienes ${days} ${days === 1 ? "día" : "días"} para recogerlo. Después de ese plazo, el negocio puede tratarlo como abandonado.`;

const LEFT = 48, WIDTH = 499, BOTTOM = 762, BLUE = "#0450E5", INK = "#0B1B3B", MUTED = "#5B6B8C", LINE = "#D5DEEF";

type Sheet = { write: (text: string, options?: { x?: number; width?: number; fontSize?: number; bold?: boolean; color?: string; gap?: number }) => void; title: (text: string) => void; grid: (cells: [string, string][], columns?: number) => void; signatures: (names: [string, string]) => void };
/** The sheet that both receipts share: the business with its logo, the name of the document and the numbered pages. */
async function sheet(data: { number: number; seller: ServiceReceipt["seller"]; name: string; at: Date; subtitle?: string | null }, content: (sheet: Sheet) => void, logo?: Buffer): Promise<Buffer> {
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
    const title = (text: string) => { room(52); y += 8; doc.strokeColor(LINE).lineWidth(1).moveTo(LEFT, y).lineTo(LEFT + WIDTH, y).stroke(); y += 10; write(text.toUpperCase(), { fontSize: 9, bold: true, color: BLUE }); };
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
    write(data.name, { fontSize: 19, bold: true, color: BLUE, gap: 2 });
    write(`Orden ${code}  ·  ${date(data.at)}`, { fontSize: 11, bold: true });
    if (data.subtitle) write(data.subtitle, { fontSize: 9.5, color: MUTED });

    const signatures = (names: [string, string]) => {
      room(64); y += 34;
      for (const [index, text] of names.entries()) {
        const x = LEFT + index * 266;
        doc.strokeColor(MUTED).lineWidth(0.8).moveTo(x, y).lineTo(x + 233, y).stroke();
        doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(text, x, y + 5, { width: 233 });
      }
    };
    content({ write, title, grid, signatures });
    const pages = doc.bufferedPageRange();
    for (let page = pages.start; page < pages.start + pages.count; page++) {
      doc.switchToPage(page);
      doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(`${code}  ·  ${page + 1}/${pages.count}`, LEFT, 780, { width: WIDTH, align: "center", lineBreak: false });
    }
    doc.end();
  } catch (error) { doc.destroy(error instanceof Error ? error : new Error("SERVICE_RECEIPT_FAILED")); }
  return completed;
}

export const generateServiceReceiptPdf = (data: ServiceReceipt, logo?: Buffer) =>
  sheet({ number: data.number, seller: data.seller, name: "Comprobante de recibido", at: data.receivedAt, subtitle: data.correctedAt ? `Datos corregidos el ${shortDay(data.correctedAt)}` : null }, ({ write, title, grid, signatures }) => {
    title("Cliente");
    grid([["Nombre", data.customer?.name || "-"], ["Teléfono", data.customer?.phone || "-"]]);
    title("Equipo");
    grid([["Marca y modelo", data.device.name || "-"], ["Color", data.device.color || "-"], ["IMEI", data.device.imei || "Sin registrar"], ["Serial", data.device.serial || "Sin registrar"]]);
    const left = data.accessories.map(key => ACCESSORY_LABELS[key as (typeof ACCESSORIES)[number]] ?? key);
    write(`Accesorios que deja: ${left.length ? left.join(", ") : "ninguno"}${data.accessoriesNote ? ` (${data.accessoriesNote})` : ""}`);
    title("Estado en que se recibe");
    grid(Object.entries(CHECKLIST_LABELS).map(([key, name]) => [name, reviewed(key, data.checklist[key])]), 5);
    title("Falla reportada por el cliente");
    write(data.reportedFault || "-", { fontSize: 10.5 });
    if (data.warrantyOf) { title("Garantía"); write(`Se recibe por garantía de ${data.warrantyOf}.`, { fontSize: 10.5, bold: true }); }
    if (data.diagnosticPrice !== null) { title("Diagnóstico estimado"); write(money(data.diagnosticPrice), { fontSize: 13, bold: true }); }
    title("Condiciones");
    if (data.terms) write(data.terms, { fontSize: 9.5 });
    write(pickupText(data.abandonDays), { fontSize: 9.5, bold: true });
    signatures(["Firma del cliente", "Recibido por"]);
  }, logo);

const calendarDay = (value: string) => new Intl.DateTimeFormat("es-CO", { timeZone: "UTC", dateStyle: "long" }).format(new Date(`${value}T00:00:00Z`));
export const generateServiceDeliveryPdf = (data: ServiceDeliveryReceipt, logo?: Buffer) =>
  sheet({ number: data.number, seller: data.seller, name: "Comprobante de entrega", at: data.deliveredAt, subtitle: data.customer || data.device ? `Recibido el ${date(data.receivedAt)}` : null }, ({ write, title, grid, signatures }) => {
    if (data.customer) { title("Cliente"); grid([["Nombre", data.customer.name || "-"], ["Teléfono", data.customer.phone || "-"]]); }
    if (data.device) { title("Equipo"); grid([["Marca y modelo", data.device.name || "-"], ["Color", data.device.color || "-"], ["IMEI", data.device.imei || "Sin registrar"], ["Serial", data.device.serial || "Sin registrar"]]); }
    if (data.reportedFault) { title("Falla reportada por el cliente"); write(data.reportedFault, { fontSize: 10.5 }); }
    if (data.warrantyOf) { title("Motivo"); write(`Garantía de ${data.warrantyOf}.`, { fontSize: 10.5 }); }
    title("Trabajo realizado");
    if (!data.repaired) write("El equipo se entrega sin reparar.", { fontSize: 10.5, bold: true });
    if (data.workDescription) write(data.repaired ? data.workDescription : `Diagnóstico: ${data.workDescription}`, { fontSize: 10.5 });
    else if (data.repaired) write("Reparación terminada.", { fontSize: 10.5 });
    if (data.notes.length) { title("Notas"); for (const note of data.notes) write(`-  ${note}`, { fontSize: 10 }); }
    const units = (row: { name: string; quantity: number }) => row.quantity > 1 ? `${row.quantity} × ${row.name}` : row.name;
    if (data.included?.length) { title("Incluye"); for (const row of data.included) write(`Incluye ${units(row)}`, { fontSize: 10.5 }); }
    title("Cobro");
    if (data.products?.length) grid([...(data.service ? [[data.repaired ? "Reparación" : "Diagnóstico", money(data.service)] as [string, string]] : []), ...data.products.map(row => [units(row), money(row.total)] as [string, string])], 2);
    write(data.total > 0n ? `Total: ${money(data.total)}` : "Sin costo para el cliente.", { fontSize: 13, bold: true });
    if (data.payments.length) grid(data.payments.map(payment => [`${payment.label}  ·  ${shortDay(payment.at)}`, money(payment.amount)]), 3);
    if (data.returned) write("Este servicio tuvo una devolución.", { bold: true });
    else if (data.total > 0n) write(data.balance > 0n ? `Saldo pendiente: ${money(data.balance)}${data.dueDate ? `  ·  vence el ${calendarDay(data.dueDate)}` : ""}` : "Pagado por completo.", { fontSize: 11, bold: true });
    title("Garantía");
    if (data.warranty) {
      write(`${data.warranty.days} ${data.warranty.days === 1 ? "día" : "días"}, hasta el ${calendarDay(data.warranty.endsOn)}.`, { fontSize: 11, bold: true });
      if (data.warranty.note) write(data.warranty.note, { fontSize: 9.5 });
    } else write("Este servicio se entrega sin garantía del taller.", { fontSize: 10 });
    signatures(["Firma del cliente", "Entregado por"]);
  }, logo);
