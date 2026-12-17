import assert from "node:assert/strict";
import test from "node:test";
import { extractPdfText } from "../scripts/pdf-text";
import { generateServiceDeliveryPdf, generateServiceReceiptPdf, pickupText, ServiceDeliveryReceipt, ServiceReceipt } from "./service-receipt-pdf";

const fixture: ServiceReceipt = {
  number: 142, receivedAt: new Date("2026-12-16T15:12:00Z"),
  seller: { name: "Celulares Prueba", phone: "6011234567", address: "Calle 1 # 2-3", nit: "900123456-1" },
  terms: "Revisa tu equipo al recibirlo.", abandonDays: 60, customer: { name: "Ana Ruiz", phone: "3001234567" },
  device: { name: "Samsung Galaxy A54", color: "Negro", imei: "356938035643809", serial: null },
  accessories: ["CASE", "SIM"], accessoriesNote: "Forro azul", checklist: { powersOn: "OK", screen: "FAIL", scratches: "FAIL", moisture: "OK" },
  reportedFault: "No enciende desde ayer", diagnosticPrice: 20000n,
};

test("the receipt has the order, the business, the customer, the device, its condition and the terms", async () => {
  const pdf = await generateServiceReceiptPdf(fixture), text = extractPdfText(pdf);
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  for (const value of ["OS-0142", "16 de diciembre de 2026", "10:12", "Celulares Prueba", "900123456-1", "6011234567", "Calle 1 # 2-3", "Ana Ruiz", "3001234567", "Samsung Galaxy A54", "Negro", "356938035643809", "Forro, SIM (Forro azul)", "Con da\u00f1o", "S\u00ed tiene", "No tiene", "No se prob\u00f3", "No enciende desde ayer", "20.000", "Revisa tu equipo", "60 d\u00edas para"]) assert.ok(text.includes(value), `${value}\n${text}`);
  assert.equal((pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length, 1, "a normal one fits in a page");
});

test("a corrected reception says the Bogotá day of the correction; one without corrections says nothing", async () => {
  const pdf = await generateServiceReceiptPdf({ ...fixture, correctedAt: new Date("2026-12-18T03:30:00Z") });
  assert.ok(extractPdfText(pdf).includes("Datos corregidos el 17/12")); assert.equal((pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length, 1, "still a page");
  assert.doesNotMatch(extractPdfText(await generateServiceReceiptPdf(fixture)), /corregidos/);
});

test("nothing that is only for the workshop is printed, even if somebody passes the whole order", async () => {
  const order = { ...fixture, unlock: { kind: "PASSWORD", value: "Clave-77" }, unlockSecret: "v1.k1.secreto", hasUnlockCode: true, intakeNotes: "Nota-interna", costs: { total: "90000" }, provisionalProfit: "70000" };
  const text = extractPdfText(await generateServiceReceiptPdf(order));
  assert.doesNotMatch(text, /Clave|v1\.k1|secreto|contrase|patr[o\u00f3]n|Nota-interna|90\.?000|70\.?000|costo|ganancia/i);
});

test("without business data, terms, accessories or diagnosis it is still complete; the limit is always said", async () => {
  const text = extractPdfText(await generateServiceReceiptPdf({ ...fixture, seller: { name: null, phone: null, address: null, nit: null }, terms: null, accessories: [], accessoriesNote: null, checklist: {}, diagnosticPrice: null, abandonDays: 1 }));
  for (const value of ["Servicio t\u00e9cnico", "deja: ninguno", "1 d\u00eda para"]) assert.ok(text.includes(value), value);
  assert.doesNotMatch(text, /null|undefined|NIT|estimado|ESTIMADO/); assert.match(pickupText(90), /90 días/);
});

test("the longest fault and terms go on in other pages, with nothing lost", async () => {
  const pdf = await generateServiceReceiptPdf({ ...fixture, reportedFault: "Falla larga. ".repeat(76) + "FIN-FALLA", terms: Array.from({ length: 180 }, (_, index) => `Condición ${index}.`).join("\n") + "\nFIN-CONDICIONES" });
  const text = extractPdfText(pdf), pages = (pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length;
  for (const value of ["FIN-FALLA", "Condici\u00f3n 90.", "FIN-CONDICIONES", "60 d\u00edas para", "Firma del cliente", `${pages}/${pages}`]) assert.ok(text.includes(value), value);
  assert.ok(pages >= 3 && pages <= 7, String(pages));
});

const delivery: ServiceDeliveryReceipt = {
  number: 142, receivedAt: new Date("2026-12-16T15:12:00Z"), deliveredAt: new Date("2026-12-18T20:00:00Z"), seller: fixture.seller, customer: fixture.customer, device: fixture.device,
  reportedFault: fixture.reportedFault, workDescription: "Cambio de pantalla", repaired: true, notes: ["Evita cargarlo con cables de otra marca"], total: 250000n,
  payments: [{ label: "Abonos anteriores", amount: 50000n, at: new Date("2026-12-18T20:00:00Z") }, { label: "Nequi", amount: 120000n, at: new Date("2026-12-18T20:00:00Z") }], balance: 80000n, dueDate: "2027-01-17", returned: false,
  warranty: { days: 90, endsOn: "2027-03-18", note: "Solo la pantalla" },
};
test("comprobante de entrega: trabajo, notas para el cliente, total, pagos, saldo y garantía con su último día", async () => {
  const text = extractPdfText(await generateServiceDeliveryPdf(delivery));
  for (const value of ["Comprobante de entrega", "OS-0142", "Cambio de pantalla", "Evita cargarlo", "Total: $ 250.000", "Abonos anteriores", "$ 50.000", "Nequi", "$ 120.000", "Saldo pendiente: $ 80.000", "17 de enero de 2027", "90 días, hasta el 18 de marzo de 2027", "Solo la pantalla", "Entregado por"]) assert.ok(text.includes(value), `${value}\n${text}`);
  assert.doesNotMatch(text, /costo|contraseña|interna|ganancia/i);
});
test("comprobante de entrega: pagado, sin reparar, sin cobro, sin equipo ni cliente, y con una devolución", async () => {
  const of = async (data: Partial<ServiceDeliveryReceipt>) => extractPdfText(await generateServiceDeliveryPdf({ ...delivery, ...data }));
  assert.ok((await of({ balance: 0n })).includes("Pagado por completo."));
  const broken = await of({ repaired: false, total: 0n, payments: [], balance: 0n, warranty: null, workDescription: "Placa quemada" });
  for (const value of ["se entrega sin reparar", "Diagnóstico: Placa quemada", "Sin costo para el cliente", "sin garantía"]) assert.ok(broken.includes(value), value);
  const quick = await of({ customer: null, device: null, reportedFault: null, notes: [], workDescription: "Pasar música" }); assert.doesNotMatch(quick, /Equipo|Cliente\n|Falla/); assert.ok(quick.includes("Pasar música"));
  const returned = await of({ returned: true, balance: 0n }); assert.ok(returned.includes("tuvo una devolución")); assert.doesNotMatch(returned, /Pagado por completo/);
});
