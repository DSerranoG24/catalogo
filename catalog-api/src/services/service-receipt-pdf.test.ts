import assert from "node:assert/strict";
import test from "node:test";
import { extractPdfText } from "../scripts/pdf-text";
import { ESTIMATE_NOTICE, generateServiceReportPdf, pickupText, type ServiceReport } from "./service-receipt-pdf";

const at = new Date("2026-12-18T20:00:00Z");
/** F4-8, docs/service-contract.md, 24. The three stages of the same order: just received, repaired and delivered. */
const received: ServiceReport = {
  number: 142, type: "REPAIR", status: "RECEIVED", outcome: null, printedAt: new Date("2026-12-16T15:20:00Z"), receivedAt: new Date("2026-12-16T15:12:00Z"), correctedAt: null,
  seller: { name: "Celulares Prueba", phone: "6011234567", address: "Calle 1 # 2-3", nit: "900123456-1" }, terms: "Revisa tu equipo al recibirlo.", abandonDays: 90,
  customer: { name: "Ana Ruiz", phone: "3001234567" }, device: { name: "Samsung Galaxy A54", color: "Negro", imei: "356938035643809", serial: null }, warrantyOf: null,
  accessories: ["CASE", "SIM"], accessoriesNote: "Forro azul", checklist: { powersOn: "OK", screen: "FAIL", scratches: "FAIL", moisture: "OK" }, reportedFault: "No enciende desde ayer", diagnosticPrice: 20000n,
  estimate: { amount: 200000n, note: "Depende de si la placa está bien", previous: null }, advances: [{ label: "Efectivo", amount: 50000n, at: new Date("2026-12-16T15:12:00Z") }],
  workDescription: null, notes: [], included: [], products: [], service: null, total: null, delivery: null,
};
const repaired: ServiceReport = { ...received, status: "READY", outcome: "REPAIRED", workDescription: "Cambio de pantalla y limpieza", notes: ["Evita cargarlo con cables de otra marca"],
  included: [{ name: "Pantalla A54", quantity: 1 }], products: [{ name: "Vidrio templado", quantity: 2, total: 30000n }], service: 220000n, total: 250000n };
const delivered: ServiceReport = { ...repaired, status: "DELIVERED", delivery: { at, pickupName: "Pedro Ruiz", finalApproved: true, balance: 80000n, dueDate: "2027-01-17", returned: false,
  payments: [{ label: "Abonos anteriores", amount: 50000n, at }, { label: "Nequi", amount: 120000n, at }], warranty: { days: 90, endsOn: "2027-03-18", note: "Solo la pantalla" } } };

const pagesOf = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length;
const of = async (data: ServiceReport) => extractPdfText(await generateServiceReportPdf(data));
const has = (text: string, values: string[]) => { for (const value of values) assert.ok(text.includes(value), `${value}\n${text}`); };

test("solo recepción: el negocio, el cliente, el equipo, su estado, el estimado, el anticipo y las condiciones; el resto, pendiente", async () => {
  const pdf = await generateServiceReportPdf(received), text = extractPdfText(pdf);
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-"); assert.equal(pagesOf(pdf), 1, "cabe en una hoja");
  has(text, ["Orden de servicio OS-0142", "Estado: Recibido", "16/12/2026, 10:12", "Celulares Prueba", "900123456-1", "6011234567", "Calle 1 # 2-3", "Ana Ruiz", "3001234567", "Samsung Galaxy A54", "Negro", "356938035643809", "Forro, SIM (Forro azul)", "Con daño", "Sí tiene", "No tiene", "Sin probar: táctil", "No enciende desde ayer",
    "$ 200.000", "Depende de si la placa está bien", ESTIMATE_NOTICE, "$ 20.000", "Efectivo", "$ 50.000", "Revisa tu equipo", "90 días para", "2. Trabajo realizado", "3. Entrega", "Firma del cliente al dejar", "Firma del cliente al recoger", "Recibido por", "Entregado por"]);
  assert.equal(text.split("Pendiente").length - 1, 2, "trabajo y entrega"); assert.doesNotMatch(text, /antes \$|Valor final|Quién recoge/);
});
test("con trabajo: lo hecho, los incluidos sin precio propio, los productos con el suyo y el valor final; la entrega sigue pendiente", async () => {
  const text = await of(repaired);
  has(text, ["Estado: Listo", "Reparación terminada.", "Cambio de pantalla y limpieza", "Evita cargarlo", "Repuestos y productos incluidos en el valor", "Pantalla A54", "2 × Vidrio templado", "$ 30.000", "Reparación", "$ 220.000", "Valor final", "Total: $ 250.000", "Se define al entregar"]);
  assert.equal(text.split("Pendiente").length - 1, 1, "solo la entrega"); assert.doesNotMatch(text, /Quién recoge|Saldo/);
});
test("completa: fecha, quién recoge, pagos, saldo y garantía con su último día", async () => {
  const text = await of(delivered);
  has(text, ["Estado: Entregado", "18/12/2026", "3:00", "Quién recoge", "Pedro Ruiz", "Abonos anteriores", "Nequi", "$ 120.000", "Saldo pendiente: $ 80.000", "17 de enero de 2027", "90 días, hasta el 18 de marzo de 2027", "Solo la pantalla", "El cliente aprobó este valor, mayor que el estimado."]);
  assert.doesNotMatch(text, /Pendiente\n|Pendiente$/m);
  has(await of({ ...delivered, delivery: { ...delivered.delivery!, balance: 0n, pickupName: null } }), ["Pagado por completo. Saldo: $ 0", "Sin registrar"]);
  const returned = await of({ ...delivered, delivery: { ...delivered.delivery!, balance: 0n, returned: true } }); has(returned, ["tuvo una devolución"]); assert.doesNotMatch(returned, /Pagado por completo/);
});
test("sin estimado no lo nombra; con uno cambiado dice el nuevo y el de antes", async () => {
  for (const data of [received, delivered]) assert.doesNotMatch(await of({ ...data, estimate: null, delivery: data.delivery && { ...data.delivery, finalApproved: false } }), /estimado/i);
  has(await of({ ...received, estimate: { amount: 260000n, note: null, previous: 200000n } }), ["$ 260.000", "(antes $ 200.000)", ESTIMATE_NOTICE]);
});
test("sin costos internos, colega, contraseña ni notas internas, aunque alguien pase la orden entera", async () => {
  const order = { ...delivered, status: "DELIVERED" as const, unlock: { kind: "PASSWORD", value: "Clave-77" }, unlockSecret: "v1.k1.secreto", hasUnlockCode: true, intakeNotes: "Nota-interna", costs: { total: "91000" }, provisionalProfit: "71000", colleague: [{ name: "Carlos Micro", amount: "61000" }], estimates: [{ reason: "Motivo-interno" }] };
  const hidden = /Clave|v1\.k1|secreto|contrase|patr[oó]n|Nota-interna|91\.?000|71\.?000|61\.?000|costo|ganancia|colega|Carlos|Motivo-interno/i;
  assert.doesNotMatch(await of(order), hidden);
  const away = await of({ ...order, status: "AT_COLLEAGUE", outcome: null, delivery: null }); assert.doesNotMatch(away, hidden); has(away, ["Estado: En reparación", "Valor aprobado"]);
});
test("cada estado intermedio dice cómo va y con qué nombre sale el valor", async () => {
  const quoted = { ...repaired, outcome: null };
  has(await of({ ...received, status: "DIAGNOSING" }), ["En diagnóstico."]);
  has(await of({ ...quoted, status: "QUOTED" }), ["pendiente de la respuesta", "Valor presupuestado"]); has(await of({ ...quoted, status: "APPROVED" }), ["no ha empezado", "Valor aprobado"]);
  has(await of({ ...quoted, status: "REJECTED", products: [], service: 20000n, total: 20000n }), ["no aprobó el presupuesto", "Diagnóstico", "No aplica"]);
  const broken = await of({ ...delivered, outcome: "NOT_REPAIRED", workDescription: "Placa quemada", products: [], included: [], service: 0n, total: 0n, delivery: { ...delivered.delivery!, payments: [], balance: 0n, dueDate: null, warranty: null, finalApproved: false } });
  has(broken, ["se entrega sin reparar", "Placa quemada", "Sin costo para el cliente", "sin garantía del taller", "No había nada que cobrar"]);
  const cancelled = await of({ ...quoted, status: "CANCELLED", service: null, total: null }); has(cancelled, ["La orden se canceló y no se cobró."]); assert.doesNotMatch(cancelled, /Valor final|Pendiente/);
  has(await of({ ...repaired, status: "ABANDONED", service: null, total: null }), ["no se recogió en los 90 días"]);
});
test("una garantía dice de qué es y que no tiene costo; un servicio rápido no tiene recepción del equipo", async () => {
  has(await of({ ...delivered, type: "WARRANTY", warrantyOf: "la reparación OS-0012", estimate: null, diagnosticPrice: null, products: [], service: 0n, total: 0n, delivery: { ...delivered.delivery!, payments: [], balance: 0n, finalApproved: false } }), ["Se recibe por garantía de la reparación OS-0012", "Sin costo para el cliente."]);
  const quick = await of({ ...delivered, type: "QUICK", customer: null, device: null, reportedFault: null, diagnosticPrice: null, estimate: null, advances: [], notes: [], workDescription: "Pasar música", delivery: { ...delivered.delivery!, pickupName: null, finalApproved: false } });
  has(quick, ["Pasar música", "Servicio", "$ 250.000"]); assert.doesNotMatch(quick, /IMEI|Falla|Accesorios|cliente al dejar|abandonado/);
});
test("una recepción corregida dice el día de Bogotá de la corrección, y sigue en una hoja", async () => {
  const pdf = await generateServiceReportPdf({ ...received, correctedAt: new Date("2026-12-18T03:30:00Z") });
  has(extractPdfText(pdf), ["Datos corregidos el 17/12"]); assert.equal(pagesOf(pdf), 1); assert.doesNotMatch(await of(received), /corregidos/);
});
test("sin datos del negocio, condiciones, accesorios ni diagnóstico sigue completa; el plazo siempre se dice", async () => {
  const text = await of({ ...received, seller: { name: null, phone: null, address: null, nit: null }, terms: null, accessories: [], accessoriesNote: null, checklist: {}, diagnosticPrice: null, estimate: null, advances: [], abandonDays: 1 });
  has(text, ["Servicio técnico", "deja: ninguno", "1 día para"]); assert.doesNotMatch(text, /null|undefined|NIT|Anticipos/); assert.match(pickupText(90), /90 días/);
});
test("la falla y las condiciones más largas siguen en otras hojas, sin perder nada", async () => {
  const pdf = await generateServiceReportPdf({ ...delivered, reportedFault: "Falla larga. ".repeat(76) + "FINFALLA", terms: Array.from({ length: 180 }, (_, index) => `Condición ${index}.`).join("\n") + "\nFINCONDICIONES" });
  const pages = pagesOf(pdf); has(extractPdfText(pdf), ["FINFALLA", "Condición 90.", "FINCONDICIONES", "90 días para", "Firma del cliente al recoger", `${pages}/${pages}`]); assert.ok(pages >= 3 && pages <= 8, String(pages));
});
