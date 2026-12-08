import assert from "node:assert/strict";
import { filterFromParam, initials, limitInput, limitUse, oldestLine, paramOfFilter, parseList, parseSigner, parseStatement, parseSummary, parseTermSettings, receiptMessage, reminderMessage, reminderOf,
  statementRows, statusLabel, whatsappLink, whatsappNumber } from "../lib/cartera-ui.mjs";
import { detailActions } from "../lib/sale-detail-ui.mjs";
import { formatPesos } from "../lib/pos-ui.mjs";

// Cartera (F2-4b): pure helpers of the page and the customer panel. No network.
const checks = [];
const row = patch => ({ id: "c1", fullName: "Andrea López", phone: "3005550142", archivedAt: null, creditLimit: null, debt: "420000", overdue: "150000", pendingOrderBalance: "0", credit: "0",
  documents: 2, oldestDueDate: "2026-10-15", nextDueDate: "2026-12-10", status: "OVERDUE", daysOverdue: 47, daysToDue: null, ...patch });

// Responses: what the screen accepts, and what it refuses (it never shows half-read money).
const summary = { result: { asOf: "2026-12-01", debtTotal: "2450000", debtCustomers: 6, overdueTotal: "680000", overdueCustomers: 3, pendingOrderBalance: "0", creditTotal: "100000", creditCustomers: 1, collectedThisMonth: "1120000", receiptsThisMonth: 14 } };
assert.equal(parseSummary(summary).debtTotal, "2450000");
assert.throws(() => parseSummary({ result: { ...summary.result, debtTotal: 1 } }), /Recarga/);
assert.equal(parseList({ result: { asOf: "2026-12-01", customers: [row()], nextCursor: null, pageSize: 25 } }).customers.length, 1);
assert.throws(() => parseList({ result: { customers: [row({ status: "LATE" })], nextCursor: null } }));
assert.deepEqual(parseTermSettings({ result: { defaultTermDays: 30, version: 0, updatedAt: null } }), { defaultTermDays: 30, version: 0 });
assert.throws(() => parseTermSettings({ result: { defaultTermDays: 400, version: 1 } }));
checks.push("Summary, list and term settings are validated; invalid money, statuses or terms are refused");

// Filters: the link speaks Spanish (Inicio links to ?filtro=vencidos).
assert.deepEqual([filterFromParam("vencidos"), filterFromParam(null), filterFromParam("x"), paramOfFilter("due_soon"), paramOfFilter("all")], ["overdue", "all", "all", "vencen-pronto", "todos"]);
// Status labels and the age of the oldest debt.
assert.deepEqual([statusLabel(row()), statusLabel(row({ status: "DUE_SOON", daysToDue: 3 })), statusLabel(row({ status: "DUE_SOON", daysToDue: 0 })), statusLabel(row({ status: "CURRENT" })),
  statusLabel(row({ status: "NO_DEBT", credit: "5000" }))], ["Vencido · 47 días", "Vence en 3 días", "Vence hoy", "Al día", "Saldo a favor"]);
assert.equal(oldestLine(row(), "2026-12-01"), "2 deudas · la más antigua venció el 15/10/2026");
assert.equal(oldestLine(row({ documents: 1, oldestDueDate: "2026-12-01" }), "2026-12-01"), "1 deuda · vence hoy");
assert.equal(oldestLine(row({ documents: 1, oldestDueDate: "2026-12-20" }), "2026-12-01"), "1 deuda · vence el 20/12/2026");
assert.deepEqual([initials("Andrea López"), initials("ana"), initials(" ")], ["AL", "A", "?"]);
checks.push("Status labels of the design (Vencido · n días, Vence en n días, Vence hoy, Al día, Saldo a favor) and the age of the oldest debt in dd/mm/aaaa");

// Limit: 84 % used, exceeded, none; typed limit with thousands separators, empty = no limit.
assert.deepEqual(limitUse("420000", "500000"), { percent: 84, exceeded: false, width: 84 });
assert.deepEqual(limitUse("650000", "500000"), { percent: 130, exceeded: true, width: 100 });
assert.equal(limitUse("1", null), null);
assert.deepEqual([limitInput(""), limitInput("500.000"), limitInput("0")], [{ value: "" }, { value: "500000" }, { value: "0" }]);
assert.ok("error" in limitInput("1.000.000.000.001") && "error" in limitInput("abc"));
checks.push("Credit limit: % used for the bar (capped at 100 %), exceeded; typed «500.000» → 500000, empty → sin cupo, above 1e12 refused");

// WhatsApp by hand: Colombian mobiles only; messages with the balance and the nearest due date, or the receipt.
assert.deepEqual([whatsappNumber("300 555 0142"), whatsappNumber("573005550142"), whatsappNumber("6015550142"), whatsappNumber(""), whatsappNumber("12345")], ["573005550142", "573005550142", null, null, null]);
const reminder = reminderMessage(reminderOf(row(), "2026-12-01"), formatPesos);
assert.equal(reminder, `Hola Andrea, te recuerdo que tienes un saldo pendiente de ${formatPesos("420000")}, vencido desde el 15/10/2026. Cualquier abono es bienvenido. ¡Gracias!`);
assert.equal(reminderMessage(reminderOf(row({ oldestDueDate: "2026-12-10", overdue: "0" }), "2026-12-01"), formatPesos).includes("que vence el 10/12/2026"), true, "not overdue: the nearest due date");
// C-7: the message says which business writes, and the number is read with its country.
assert.match(reminderMessage(reminderOf(row(), "2026-12-01"), formatPesos, "Celulares DSerrano"), /^Hola \S+, te escribe Celulares DSerrano\. Te recuerdo que tienes un saldo/);
assert.match(receiptMessage({ fullName: "Ana", amount: "1", receivedOn: "2026-12-01", balance: "0" }, formatPesos, "Celulares DSerrano"), /^Hola Ana, te escribe Celulares DSerrano\. Recibimos tu abono/);
assert.deepEqual([whatsappNumber("3005550142", "MX"), whatsappNumber("+52 55 1234 5678", "MX"), whatsappNumber("+52 55 1234 5678")], [null, "525512345678", "525512345678"]);
assert.deepEqual([parseSigner({ result: { business: { name: " Mi negocio ", country: "MX" } } }), parseSigner({ result: {} })], [{ name: "Mi negocio", country: "MX" }, { name: "", country: "CO" }]);
const link = whatsappLink("3005550142", reminder);
assert.ok(link.startsWith("https://wa.me/573005550142?text=Hola%20Andrea"));
assert.equal(whatsappLink("6015550142", reminder), null, "no valid mobile: no button");
assert.equal(receiptMessage({ fullName: "Andrea López", amount: "80000", receivedOn: "2026-12-01", balance: "340000" }, formatPesos),
  `Hola Andrea, recibimos tu abono de ${formatPesos("80000")} el 01/12/2026. Tu saldo pendiente es ${formatPesos("340000")}. ¡Gracias!`);
assert.ok(receiptMessage({ fullName: "Ana", amount: "1", receivedOn: "2026-12-01", balance: "0" }, formatPesos).includes("Quedas al día."));
checks.push("WhatsApp by hand: wa.me only for Colombian mobiles; reminder with the balance and the oldest overdue (or nearest) due date; receipt with amount, date and new balance");

// Statement: newest first, what adds in red (+), what lowers in green (−), voided rows marked, receipts with their method.
const statement = parseStatement({ result: { asOf: "2026-12-01", customer: { id: "c1", fullName: "Andrea López", phone: "3005550142", archivedAt: null, creditLimit: "500000" },
  debt: "420000", overdue: "150000", pendingOrderBalance: "0", credit: "0", exposure: "420000", creditLimit: "500000", creditLimitExceeded: false, creditBalance: "0",
  documents: [{ type: "OPENING_DEBT", id: "d1", dueDate: "2026-10-15", status: "OVERDUE", daysOverdue: 47, daysToDue: 0, amount: "150000", balance: "70000", version: 1, since: "2026-09-15T00:00:00.000Z" }],
  movements: [
    { at: "2026-09-15T15:00:00.000Z", kind: "OPENING_DEBT", documentType: "OPENING_DEBT", documentId: "d1", amount: "150000", balance: "150000", entryId: null, receiptId: null, voided: false },
    { at: "2026-10-14T15:00:00.000Z", kind: "SALE_ON_CREDIT", documentType: "SALE", documentId: "0102aaaa-0000-4000-8000-000000000000", amount: "350000", balance: "500000", entryId: null, receiptId: null, voided: false },
    { at: "2026-11-02T15:00:00.000Z", kind: "RECEIPT", documentType: "OPENING_DEBT", documentId: "d1", amount: "-80000", balance: "420000", entryId: "e1", receiptId: "r1", voided: false }],
  openingDebts: [{ id: "d1", amount: "150000", dueDate: "2026-10-15", note: "cuaderno", status: "ACTIVE", voidReason: null, version: 1, balance: "70000", createdAt: "2026-09-15T15:00:00.000Z" }],
  receipts: [{ id: "r1", amount: "80000", method: "NEQUI", methodNote: null, reference: null, cashReceived: null, receivedOn: "2026-11-02", saleId: null, openingDebtId: null, createdAt: "2026-11-02T15:00:00.000Z", voided: false, allocations: [] }] } });
assert.deepEqual(statementRows(statement).map(r => [r.label, r.adds, r.amount, r.balance]), [
  ["Abono · Nequi", false, 80000n, "420000"], ["Venta 0102aaaa · fiado", true, 350000n, "500000"], ["Deuda inicial · cuaderno", true, 150000n, "150000"]]);
assert.throws(() => parseStatement({ result: { ...statement, movements: [{ kind: "GIFT" }] } }));
checks.push("Statement newest first: «Abono · Nequi» subtracts (green), «Venta … · fiado» and «Deuda inicial · nota» add (red), each with its running balance");

// One way to collect a debt: a delivered sale on credit (customer, balance) offers «Abonar» in Cartera, not «Registrar pago».
const tracked = balance => ({ mode: "TRACKED", balance, refundDue: "0", customerCredit: null, entries: [] });
const sale = patch => ({ status: "DELIVERED", customerId: "c1", lines: [{ id: "l", quantity: 1 }], returns: [], ...patch });
let actions = detailActions(sale(), tracked("40000"));
assert.deepEqual([actions.collectInCartera, actions.registerPayment], [true, false], "on credit: Abonar in Cartera");
actions = detailActions(sale({ customerId: null }), tracked("40000"));
assert.deepEqual([actions.collectInCartera, actions.registerPayment], [false, true], "F2a case: no customer, balance after a void → Registrar pago");
actions = detailActions(sale({ status: "CONFIRMED" }), tracked("40000"));
assert.deepEqual([actions.collectInCartera, actions.registerPayment], [false, true], "confirmed: an advance (anticipo) is still «Registrar pago»");
assert.equal(detailActions(sale(), tracked("0")).collectInCartera, false, "paid: nothing to collect");
checks.push("Sale detail: a delivered sale on credit offers «Abonar» (Cartera) instead of «Registrar pago»; «Registrar pago» stays for a delivered sale without customer and for advances on confirmed sales");

console.log(JSON.stringify({ success: true, checks }, null, 2));
