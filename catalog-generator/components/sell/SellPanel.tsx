"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, CircleCheck, CreditCard, Minus, Pencil, Plus, ShieldCheck, ShoppingCart, Smartphone, Tag, Trash2, Wrench, Zap } from "lucide-react";
import { apiRequest, ApiError } from "@/lib/api";
import { useSafeCommand } from "@/components/common/useSafeCommand";
import { Sheet } from "@/components/expenses/Sheet";
import { describeFailure, parseSale } from "@/lib/sales-ui.mjs";
import { addPaymentRow, formatPesos, parseCreditBalance, parsePosItems, payExactly, paymentsBody, totalChange, validatePayments,
  type MethodButton, type PaymentRow } from "@/lib/pos-ui.mjs";
import { applySoldGroups, groupsFromItems, parseSellCategories, parseSellProducts, parseSellSearch, variantsOf, type SellGroup, type SellVariant } from "@/lib/sell-catalog.mjs";
import { parseOrder, parseSettings, serviceFailure } from "@/lib/service-ui.mjs";
import { isEnabled } from "@/lib/panel-navigation";
import { dayOf, formatDay, parseReceivableSettings, parseTerm, TERM_ERROR } from "@/lib/fiado-ui.mjs";
import CustomerField, { focus } from "./CustomerField";
import { CreditLimitNotice, FiadoNeedsCustomer, FiadoTerm } from "./FiadoParts";
import PaymentBox from "./PaymentBox";
import ProductGrid, { ProductSearch, Thumb } from "./ProductGrid";
import VenderHeader from "./VenderHeader";
import UnitPicker, { type UnitNeed } from "./UnitPicker";
import { CONDITIONS } from "@/lib/inventory-v2-ui.mjs";
import { dropUnits, isImei, linesNeedingUnits, normalizeImei, parseLookup, saleUnitsBody, UNIT_STATUS, type PickedUnit } from "@/lib/inventory-units-ui.mjs";
import { useSellDraft, type TicketLine } from "./useSellDraft";
import PriceCutEditor, { BelowCostNotice, PriceButton } from "./PriceCut";
import { belowCostWarning, type TicketCut } from "@/lib/price-cut-ui.mjs";
import QuickServiceSheet, { type QuickService } from "./QuickServiceSheet";

type Done = { kind: "delivered" | "confirmed"; saleId: string; total: string; change: bigint; paid: string | null; balance: string | null;
  /** F2-4a: part left on credit (delivered) or to collect when it is delivered on credit (confirmed), and its due date. */
  fiado: string | null; dueDate: string | null; termDays: number | null;
  /** F4-7: the quick service charged with the sale, with its number of Servicio técnico. */
  service?: { orderId: string; code: string } };
const ZERO = BigInt(0);

/**
 * Vender › Nueva venta (docs/diseno/vender-escritorio.png, F2a-3a). The ticket is a server draft; its totals are the
 * server's. «Cobrar y entregar» is one idempotent call: POST /sales/:id/confirm with deliverImmediately and payments,
 * after the draft is saved (PATCH with expectedVersion).
 * Fiado (F2-4a): offered only when the API has it (GET /receivables/settings answers, with the business term). The part
 * on credit is a payment row; «Cobrar y entregar» sends it as creditAmount with the term (paymentTermDays). «Confirmar,
 * entregar después» does not send it (the debt is born at delivery): it stays as what the order still owes. Over the
 * customer's limit the server answers 409 CREDIT_LIMIT_EXCEEDED and the ticket offers «Fiar de todas formas».
 * «Servicio rápido» (F4-7, docs/service-contract.md, 23) replaces the services of Inventario (I-7): one per ticket, outside the draft. It is
 * charged with POST /service-orders/quick-sale, which creates the order OS- and delivers it; with products, the draft (saleId and version)
 * goes too and becomes that same sale. Its fiado follows the setting of Servicio técnico (GET /service-settings).
 */
// F4-7: a phone with its IMEI is sold with its own sale, not together with a quick service.
/** The refusals of the quick service carry their message from Servicio técnico; the rest, the ones of Ventas. */
const describeSell = (error: unknown) => { const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^(SERVICE_|INVALID_SERVICE_|SALE_NOT_FOUND$|ROUTE_NOT_FOUND$)/.test(code) ? serviceFailure(error) : describeFailure(error); };
const UNIT_WITH_SERVICE = "Un celular con IMEI no se cobra junto a un servicio rápido. Cobra el celular primero y después el servicio.";
export default function SellPanel() {
  const draft = useSellDraft();
  const { lines, setLines, customer, setCustomer, sale, synced } = draft;
  const [query, setQuery] = useState("");
  // I-7: cards by reference (GET /inventory/products, or GET /search while searching); an API before I-7 falls back to /inventory/items.
  const [items, setItems] = useState<SellGroup[] | null>(null);
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]), [categoryId, setCategoryId] = useState("");
  const legacy = useRef(false), categoryRef = useRef("");
  const [itemsError, setItemsError] = useState("");
  const [itemsRevision, setItemsRevision] = useState(0);
  const [creditOf, setCreditOf] = useState<{ customerId: string; balance: string } | null>(null);
  const [rows, setRows] = useState<PaymentRow[]>([]);
  const [done, setDone] = useState<Done | null>(null);
  const [message, setMessage] = useState("");
  const [todaySales, setTodaySales] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const [sheetOpen, setSheetOpen] = useState(false);
  // Fiado: null until (and unless) the API answers with the business term; then the term of this sale, editable.
  const [fiadoTerm, setFiadoTerm] = useState<number | null>(null);
  const [term, setTerm] = useState("");
  const command = useSafeCommand(describeSell);
  // I-5b: the phones of the UNIT lines are chosen before confirming; `picker` holds what to do once they are chosen.
  const [picker, setPicker] = useState<{ needs: UnitNeed[]; deliver: boolean; confirmLimit: boolean; notice?: string; nonce: number } | null>(null);
  const lastCharge = useRef<{ deliver: boolean; confirmLimit: boolean }>({ deliver: true, confirmLimit: false }), pickerSeq = useRef(0);
  const search = useRef<HTMLInputElement>(null), newSale = useRef<HTMLButtonElement>(null);
  const rowKey = useRef(0);
  // F4-7: the quick service of this ticket, its sheet, and whether Servicio técnico allows fiado (false until the API says so).
  const [quick, setQuick] = useState<QuickService | null>(null), [quickOpen, setQuickOpen] = useState(false), [serviceCredit, setServiceCredit] = useState(false);
  const servicesOn = isEnabled("servicio");

  // Cards: GET /inventory/products (or GET /inventory/search while typing; /inventory/items with an older API), reloaded after each sale.
  // Each read carries a sequence number: only the newest answer is shown, so a slow read started before a sale can
  // never put the stock from before the sale back on the cards.
  const itemsSeq = useRef(0), querySeq = useRef(query);
  useEffect(() => { querySeq.current = query; }, [query]);
  const fetchItems = useCallback(async (term: string) => {
    const seq = ++itemsSeq.current, text = term.trim(), category = categoryRef.current;
    const legacyItems = async () => groupsFromItems(parsePosItems(await apiRequest<unknown>(`/inventory/items?page=1&q=${encodeURIComponent(text)}`)));
    try {
      let found: SellGroup[];
      if (legacy.current) found = await legacyItems();
      else {
        try {
          found = text ? parseSellSearch(await apiRequest<unknown>(`/inventory/search?${new URLSearchParams({ q: text, limit: "24" })}`)).groups.filter(group => !category || group.categoryId === category)
            : parseSellProducts(await apiRequest<unknown>(`/inventory/products?${new URLSearchParams({ page: "1", ...(category ? { categoryId: category } : {}) })}`)).groups;
        } catch (cause) {
          if (!(cause instanceof ApiError) || cause.status !== 404) throw cause;
          legacy.current = true; found = await legacyItems();
        }
      }
      // F4-7: the services of Inventario (I-7) are no longer sold here: «Servicio rápido» takes their place.
      if (seq === itemsSeq.current) { setItems(found.filter(group => group.kind !== "SERVICE")); setItemsError(""); setOnline(true); }
    } catch (cause) {
      if (seq === itemsSeq.current) { setItemsError(cause instanceof Error ? cause.message : "No se pudieron cargar los productos."); setOnline(cause instanceof ApiError); }
    }
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => { void fetchItems(query); }, query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [query, itemsRevision, fetchItems]);
  const reloadItems = useCallback(() => setItemsRevision(value => value + 1), []);
  // I-7: the owner's categories as chips (hidden with an API without them).
  useEffect(() => {
    let active = true;
    apiRequest<unknown>("/inventory/categories").then(parseSellCategories).then(list => { if (active) setCategories(list); }, () => undefined);
    return () => { active = false; };
  }, []);
  function chooseCategory(id: string) { categoryRef.current = id; setCategoryId(id); reloadItems(); }

  const todaySeq = useRef(0);
  const loadToday = useCallback(() => {
    const seq = ++todaySeq.current;
    return apiRequest<{ today?: { salesTotal?: unknown } }>("/dashboard/summary?days=7").then(
      summary => { const total = summary.today?.salesTotal; if (seq === todaySeq.current) { setTodaySales(typeof total === "string" && /^-?[0-9]+$/.test(total) ? total : null); setOnline(true); } },
      cause => { if (seq === todaySeq.current) setOnline(cause instanceof ApiError); });
  }, []);
  useEffect(() => { void loadToday(); }, [loadToday]);

  // Credit balance of the ticket's customer («Saldo a favor» only shows when there is some), kept with its customer id.
  useEffect(() => {
    let active = true;
    if (!customer) return;
    apiRequest<unknown>(`/customers/${customer.id}/credit`).then(parseCreditBalance).then(balance => { if (active) setCreditOf({ customerId: customer.id, balance }); }, () => undefined);
    return () => { active = false; };
  }, [customer]);
  const credit = customer && creditOf?.customerId === customer.id ? creditOf.balance : null;

  // Fiado is on when GET /receivables/settings answers (F2-2 API); an older API answers 404 and «Fiado» never shows.
  useEffect(() => {
    let active = true;
    apiRequest<unknown>("/receivables/settings").then(parseReceivableSettings).then(settings => {
      if (!active) return;
      setFiadoTerm(settings.defaultTermDays); setTerm(current => current || String(settings.defaultTermDays));
    }, () => undefined);
    return () => { active = false; };
  }, []);

  // F4-7: whether Servicio técnico allows fiado, read the first time «Servicio rápido» opens (a sale without one never asks).
  const creditAsked = useRef(false);
  useEffect(() => {
    if (!quickOpen || creditAsked.current) return;
    creditAsked.current = true;
    apiRequest<unknown>("/service-settings").then(parseSettings).then(settings => setServiceCredit(settings.allowCredit), () => { creditAsked.current = false; });
  }, [quickOpen]);

  // F1 focuses the product search (the browser's help is suppressed on this page only).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "F1") { event.preventDefault(); search.current?.focus(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // After a sale, the focus goes to «Nueva venta» once the summary is on screen.
  useEffect(() => { if (done) newSale.current?.focus(); }, [done]);

  const quantities = useMemo(() => new Map(lines.map(line => [line.itemId, line.quantity])), [lines]);
  // Stock facts of the ticket.
  const stockOf = useMemo(() => new Map(variantsOf(items ?? []).map(item => [item.id, item.stock])), [items]);
  // C-5: the list price of a line in offer: from the cards, or asked once when the line came from a saved draft.
  const listOf = useMemo(() => new Map(variantsOf(items ?? []).map(item => [item.id, item.listPrice])), [items]);
  const listAsked = useRef(new Set<string>());
  useEffect(() => {
    if (!items) return;
    for (const line of lines) {
      if (!line.offerApplied || line.listPrice || listOf.get(line.itemId) || listAsked.current.has(line.itemId)) continue;
      listAsked.current.add(line.itemId);
      void apiRequest<unknown>(`/inventory/items?page=1&q=${encodeURIComponent(line.sku)}`).then(parsePosItems).then(found => {
        const listPrice = found.find(item => item.id === line.itemId)?.listPrice;
        if (listPrice) setLines(current => current.map(row => row.itemId === line.itemId ? { ...row, listPrice } : row));
      }, () => undefined);
    }
  }, [items, lines, listOf, setLines]);
  const busy = command.busy !== null;
  // With a quick service the total adds its price, only to show it and check the payments: the server calculates it again.
  const productsTotal = !lines.length ? "0" : synced && sale ? sale.total : null;
  const total = productsTotal === null ? null : quick ? (BigInt(productsTotal) + BigInt(quick.price)).toString() : lines.length ? productsTotal : null;
  const fiadoOn = fiadoTerm !== null && (!quick || serviceCredit);
  const hasFiado = rows.some(row => row.method === "FIADO");
  const termDays = parseTerm(term);
  const paymentOptions = { fiadoEnabled: fiadoOn, hasCustomer: Boolean(customer) };
  const unitWithService = Boolean(quick) && lines.some(line => line.kind === "UNIT");
  const check = total === null ? null : validatePayments(total, rows, credit, paymentOptions);
  const termBlocked = hasFiado && termDays === null;
  const units = lines.reduce((sum, line) => sum + line.quantity, 0);

  function edit(next: (current: TicketLine[]) => TicketLine[]) { setDone(null); setMessage(""); command.clearFailure(); setLines(next); }
  function addItem(item: Pick<SellVariant, "id" | "name" | "sku" | "price" | "listPrice" | "offerApplied" | "kind"> & { imageUrl?: string | null }, unit?: PickedUnit) {
    if (item.price === null) return;
    edit(current => current.some(line => line.itemId === item.id) ? current.map(line => line.itemId === item.id ? { ...line, kind: item.kind, quantity: line.quantity + 1, ...(unit ? { units: [...(line.units ?? []), unit] } : {}) } : line)
      : [...current, { itemId: item.id, name: item.name, sku: item.sku, price: item.price!, listPrice: item.listPrice, offerApplied: item.offerApplied, quantity: 1, unitDiscount: "0", kind: item.kind, imageUrl: item.imageUrl ?? null, ...(unit ? { units: [unit] } : {}) }]);
  }
  /** V-1: the product line whose «Precio final» is open; «Aplicar» puts the cut (or none) on the line and the draft saves it. */
  const [cutOpen, setCutOpen] = useState<string | null>(null);
  function applyCut(itemId: string, cut: TicketCut | null) {
    setCutOpen(null);
    edit(current => current.map(line => line.itemId === itemId ? { ...line, unitDiscount: "0", cut: cut ?? undefined } : line));
  }
  /**
   * I-7: Enter in the search (what a barcode reader sends): an exact SKU, barcode, IMEI or serial adds that variant (or phone) to the ticket
   * without a click. Other text keeps filtering by model, design or name. An API before I-7 only knows IMEIs (I-5b).
   */
  async function scanCode() {
    const text = query.trim();
    if (!text) return;
    if (legacy.current) { await scanImei(); return; }
    try {
      const found = parseSellSearch(await apiRequest<unknown>(`/inventory/search?${new URLSearchParams({ q: text, limit: "24" })}`));
      const variant = found.exact ? variantsOf(found.groups).find(row => row.id === found.exact!.variantId) : null;
      if (!found.exact) { setMessage(found.groups.length ? "" : "Ningún producto coincide con ese código."); return; }
      if (!variant) { await scanImei(); return; }
      if (found.exact.unitId) {
        if (lines.some(line => line.units?.some(row => row.id === found.exact!.unitId))) { setMessage("Ese equipo ya está en el ticket."); return; }
        await scanImei(); return;
      }
      if (variant.kind === "SERVICE") { setMessage("Los servicios se registran en Servicio técnico: usa «Servicio rápido»."); return; }
      if (variant.price === null) { setMessage(`${variant.name} no tiene precio: configúralo en Inventario.`); return; }
      if (variant.stock <= (lines.find(line => line.itemId === variant.id)?.quantity ?? 0)) { setMessage(`${variant.name}: agotado.`); return; }
      addItem(variant); setQuery(""); setMessage(`Agregado: ${variant.name}.`);
    } catch (cause) { const failure = describeFailure(cause); setMessage(`${failure.title}. ${failure.detail}`); }
  }
  // Fewer units of a UNIT line drop its last chosen phones.
  const step = (itemId: string, delta: number) => edit(current => current.flatMap(line => line.itemId !== itemId ? [line] : line.quantity + delta <= 0 ? []
    : [{ ...line, quantity: line.quantity + delta, ...(line.units && line.units.length > line.quantity + delta ? { units: line.units.slice(0, line.quantity + delta) } : {}) }]));
  const unpick = (itemId: string, unitId: string) => edit(current => current.map(line => line.itemId === itemId ? { ...line, units: (line.units ?? []).filter(unit => unit.id !== unitId) } : line));

  /**
   * I-5b: Enter in the search with an IMEI (what a reader sends) adds that exact phone to the ticket. Another text keeps filtering.
   * Only an AVAILABLE phone is added; the message says why another one is not.
   */
  async function scanImei() {
    const text = normalizeImei(query);
    if (!isImei(text)) return;
    try {
      const unit = parseLookup(await apiRequest<unknown>(`/inventory/units/lookup?q=${encodeURIComponent(text)}`));
      if (!unit) { setMessage(`Ningún equipo de tu inventario tiene el IMEI ${text}.`); return; }
      if (unit.status !== "AVAILABLE") { setMessage(`El equipo ${unit.imei1} está ${UNIT_STATUS[unit.status].label.toLowerCase()}: no se puede vender.`); return; }
      if (lines.some(line => line.units?.some(row => row.id === unit.id))) { setMessage(`El equipo ${unit.imei1} ya está en el ticket.`); return; }
      const found = parsePosItems(await apiRequest<unknown>(`/inventory/items?page=1&q=${encodeURIComponent(unit.variant.sku)}`)).find(item => item.id === unit.variant.id);
      if (!found || found.price === null) { setMessage(`${unit.variant.name} no tiene precio: configúralo en Inventario.`); return; }
      addItem({ ...found, kind: "UNIT" }, { id: unit.id, imei1: unit.imei1, condition: unit.condition });
      setQuery(""); setMessage(`Agregado: ${unit.variant.name} · IMEI ${unit.imei1}.`);
    } catch (cause) { const failure = describeFailure(cause); setMessage(`${failure.title}. ${failure.detail}`); }
  }
  const remove = (itemId: string) => edit(current => current.filter(line => line.itemId !== itemId));
  const addRow = (button: MethodButton) => { if (total !== null) setRows(current => addPaymentRow(current, button, total, credit, `p${++rowKey.current}`)); };
  const changeRow = (key: string, patch: Partial<PaymentRow>) => setRows(current => current.map(row => row.key === key ? { ...row, ...patch } : row));
  const removeRow = (key: string) => setRows(current => current.filter(row => row.key !== key));
  const payTotal = () => { if (total !== null) setRows(current => payExactly(current, total)); };

  /**
   * Saves the draft, then one confirm call (with payments, and delivery for «Cobrar y entregar»). With fiado it also
   * sends the term and, at delivery, creditAmount; `confirmLimit` (after the limit notice) adds confirmCreditLimit.
   */
  async function charge(deliver: boolean, confirmLimit = false, ready?: TicketLine[]) {
    if (quick) { await chargeQuick(confirmLimit); return; }
    setMessage("");
    lastCharge.current = { deliver, confirmLimit };
    let saved;
    try { saved = await draft.flush(); } catch { return; }
    if (!saved || !draft.lines.length) return;
    // I-5b: a line whose kind is unknown (a draft opened from Historial) learns it; a UNIT line without its phones opens the selector.
    let ticket = ready ?? lines;
    if (!ready) ticket = await learnKinds(ticket);
    const needs = linesNeedingUnits(ticket);
    if (needs.length) { setPicker({ needs: needs.map(line => ({ itemId: line.itemId, quantity: line.quantity, name: line.name, picked: line.units })), deliver, confirmLimit, nonce: ++pickerSeq.current }); return; }
    const checked = validatePayments(saved.total, rows, credit, paymentOptions);
    if ((deliver ? !checked.canDeliver : !checked.canConfirmLater) || termBlocked) return;
    const fiado = checked.status.fiado;
    const change = totalChange(rows), body = { expectedVersion: saved.version, deliverImmediately: deliver, ...paymentsBody(rows, { deliver }),
      ...(fiado > ZERO && termDays !== null ? { paymentTermDays: termDays } : {}), ...(confirmLimit && deliver && fiado > ZERO ? { confirmCreditLimit: true } : {}), ...saleUnitsBody(ticket) };
    await command.run({ action: deliver ? "chargeAndDeliver" : "confirmLater", resourceId: saved.id, path: `/sales/${saved.id}/confirm`, method: "POST", body, withRequestId: true,
      label: deliver ? "Cobrando y entregando…" : "Confirmando venta…" }, reply => {
      const result = (reply as { result?: { payments?: { paid?: string; balance?: string } } } | null)?.result;
      const confirmed = parseSale(result);
      setDone({ kind: deliver ? "delivered" : "confirmed", saleId: confirmed.id, total: confirmed.total, change, paid: result?.payments?.paid ?? null, balance: result?.payments?.balance ?? null,
        fiado: fiado > ZERO ? (deliver ? result?.payments?.balance ?? fiado.toString() : fiado.toString()) : null, dueDate: dayOf(confirmed.paymentDueDate), termDays: fiado > ZERO ? termDays : null });
      draft.reset(); setRows([]); if (fiadoTerm !== null) setTerm(String(fiadoTerm));
      // The cards and «Ventas hoy» change now, without a reload: the confirmed lines are applied to the stock on
      // screen at once, then the product list and the summary are read again (newest answer wins).
      itemsSeq.current++; setItems(current => current ? applySoldGroups(current, confirmed.lines) : current);
      if (confirmed.status !== "DRAFT") setTodaySales(current => current === null ? current : (BigInt(current) + BigInt(confirmed.total)).toString());
      todaySeq.current++;
      void fetchItems(querySeq.current); void loadToday();
    });
  }
  async function learnKinds(ticket: TicketLine[]) {
    if (!ticket.some(line => !line.kind)) return ticket;
    const known = await Promise.all(ticket.map(async line => line.kind ? line : { ...line, kind: (parsePosItems(await apiRequest<unknown>(`/inventory/items?page=1&q=${encodeURIComponent(line.sku)}`).catch(() => null)).find(item => item.id === line.itemId)?.kind ?? "QUANTITY") }));
    setLines(known); return known;
  }
  /**
   * F4-7: the quick service, alone or with the products of the ticket, in one call. With products, the draft is saved first and goes with its
   * version: if the ticket changed meanwhile the server refuses it (SERVICE_QUICK_DRAFT_CHANGED) and nothing is charged.
   */
  async function chargeQuick(confirmLimit: boolean) {
    if (!quick) return;
    setMessage("");
    lastCharge.current = { deliver: true, confirmLimit };
    // A line restored from a draft does not know its kind yet: it is asked first, as in a sale (a phone is not charged with a service).
    if ((await learnKinds(lines)).some(line => line.kind === "UNIT")) { setMessage(UNIT_WITH_SERVICE); return; }
    let saved = null;
    if (lines.length) { try { saved = await draft.flush(); } catch { return; } if (!saved) return; }
    const due = ((saved ? BigInt(saved.total) : ZERO) + BigInt(quick.price)).toString(), checked = validatePayments(due, rows, credit, paymentOptions);
    if (!checked.canDeliver || termBlocked) return;
    const fiado = checked.status.fiado, change = totalChange(rows);
    const body = { workDescription: quick.work, price: quick.price, ...(customer ? { customerId: customer.id } : {}), ...(quick.model ? { device: quick.model.model } : {}),
      ...(saved ? { draft: { saleId: saved.id, expectedVersion: saved.version } } : {}), ...paymentsBody(rows, { deliver: true }),
      ...(fiado > ZERO && termDays !== null ? { paymentTermDays: termDays } : {}), ...(confirmLimit && fiado > ZERO ? { confirmCreditLimit: true } : {}) };
    await command.run({ action: "quickService", resourceId: saved?.id ?? "quick", path: "/service-orders/quick-sale", method: "POST", body, withRequestId: true, label: "Cobrando y entregando…" }, reply => {
      const order = parseOrder(reply), saleId = (reply as { result?: { saleId?: unknown } } | null)?.result?.saleId;
      const charged = order.charge, balance = charged?.balance ?? null;
      setDone({ kind: "delivered", saleId: typeof saleId === "string" ? saleId : charged?.saleId ?? "", total: charged?.total ?? due, change, paid: charged?.paid ?? null, balance,
        fiado: fiado > ZERO ? balance ?? fiado.toString() : null, dueDate: charged?.dueDate ?? null, termDays: fiado > ZERO ? termDays : null, service: { orderId: order.id, code: order.code } });
      draft.reset(); setQuick(null); setRows([]); if (fiadoTerm !== null) setTerm(String(fiadoTerm));
      setTodaySales(current => current === null ? current : (BigInt(current) + BigInt(charged?.total ?? due)).toString());
      itemsSeq.current++; todaySeq.current++;
      void fetchItems(querySeq.current); void loadToday();
    });
  }
  function chooseCustomer(next: typeof customer) { setDone(null); setRows(current => current.filter(row => row.method !== "CREDIT")); setCustomer(next); }
  function saveQuick(service: QuickService) { setQuickOpen(false); setDone(null); setMessage(""); command.clearFailure(); setQuick(service); }
  async function saveDraft() {
    try { await draft.flush(); } catch { return; }
    draft.reset(); setRows([]); setMessage("Borrador guardado. Lo encuentras en Historial.");
  }
  // I-5b: a phone another sale took (409 UNIT_NOT_AVAILABLE) leaves the ticket and the selector opens again to choose another.
  const taken = command.failure?.code === "UNIT_NOT_AVAILABLE" ? command.failure : null;
  useEffect(() => {
    if (!taken) return;
    const ids = ((taken.details as { unitIds?: string[] } | undefined)?.unitIds ?? []);
    const next = dropUnits(lines, ids);
    setLines(next);
    const needs = linesNeedingUnits(next);
    if (needs.length) setPicker({ needs: needs.map(line => ({ itemId: line.itemId, quantity: line.quantity, name: line.name, picked: line.units })), ...lastCharge.current, nonce: ++pickerSeq.current,
      notice: "Uno de los equipos elegidos ya no está disponible: otra venta lo tomó o cambió de estado. Elige otro." });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only when a new failure of this kind arrives.
  }, [taken]);
  function pickUnits(picks: Map<string, PickedUnit[]>) {
    if (!picker) return;
    const next = lines.map(line => picks.has(line.itemId) ? { ...line, units: picks.get(line.itemId) } : line);
    const { deliver, confirmLimit } = picker;
    setPicker(null); command.clearFailure(); setLines(next);
    void charge(deliver, confirmLimit, next);
  }
  function startNew() { setQuick(null); setDone(null); setMessage(""); command.clearFailure(); setSheetOpen(false); search.current?.focus(); void fetchItems(querySeq.current); }
  function recover() {
    const code = command.failure?.code;
    command.clearFailure(); reloadItems();
    if (code === "PRICE_CHANGED") void draft.refreshPrices().catch(() => undefined);
    if (code === "VERSION_CONFLICT" || code === "PAYMENT_EXCEEDS_BALANCE" || code === "CREDIT_AMOUNT_MISMATCH" || code === "SERVICE_QUICK_DRAFT_CHANGED") void draft.flush().catch(() => undefined);
  }

  const failure = command.failure ?? (draft.state === "error" ? draft.failure : null);
  const empty = !lines.length && !quick;
  const blocked = empty ? "Agrega productos al ticket." : unitWithService ? UNIT_WITH_SERVICE : lines.length && !synced ? "Guardando el ticket para tener el total del servidor…" : termBlocked ? TERM_ERROR
    // With a quick service there is no «Confirmar, entregar después»: the reason does not offer it.
    : quick && check?.deliverBlockedReason ? check.deliverBlockedReason.replace(/,? fía el resto o usa «Confirmar, entregar después»\./, " o fía el resto.").replace(/ o usa «Confirmar, entregar después»\./, ".") : check?.deliverBlockedReason ?? null;
  const limitNotice = command.failure?.code === "CREDIT_LIMIT_EXCEEDED";
  const ticket = (prefix: string) => <div className="space-y-4">
    <div className={`flex items-center gap-3 ${prefix === "sheet" ? "-mt-3 justify-end" : "justify-between"}`}>
      {prefix !== "sheet" && <h2 className="flex items-center gap-2 text-xl font-bold text-[var(--vy-text)]"><Tag aria-hidden="true" className="size-5 text-[var(--vy-blue-600)]" />Ticket</h2>}
      <span role="status" data-draft-state={draft.state} className="flex items-center gap-1.5 text-sm font-semibold text-[var(--vy-text-muted)]">
        {draft.state === "saved" && <><ShieldCheck aria-hidden="true" className="size-4 text-[#067647]" />Borrador guardado</>}
        {draft.state === "saving" && "Guardando…"}
        {draft.state === "error" && <span className="text-[#B42318]">No se guardó</span>}
      </span>
    </div>
    {done ? <div className="space-y-4 rounded-3xl bg-[#ECFDF3] p-5 text-center" data-sale-done={done.kind}>
      <CircleCheck aria-hidden="true" className="mx-auto size-10 text-[#067647]" />
      <p role="status" className="text-lg font-bold text-[var(--vy-text)]">{done.kind === "delivered" ? "Venta entregada" : "Venta confirmada"} · {formatPesos(done.total)}{done.change > ZERO ? ` · Cambio ${formatPesos(done.change)}` : ""}</p>
      {done.service && <p data-done-service className="text-sm text-[var(--vy-text)]">Servicio <strong>{done.service.code}</strong> registrado en{" "}
        <Link href={`/dashboard/servicio?orden=${done.service.orderId}`} className={`font-semibold text-[var(--vy-blue-600)] underline ${focus}`}>Servicio técnico</Link>.</p>}
      {done.kind === "delivered" && done.fiado && <p data-done-fiado className="text-sm font-semibold text-[#B93815]">Fiado {formatPesos(done.fiado)}{done.dueDate ? ` · vence ${formatDay(done.dueDate)}` : ""}</p>}
      {done.kind === "confirmed" && (done.fiado ? <p data-done-pending className="text-sm text-[var(--vy-text-muted)]">Pagado {formatPesos(done.paid ?? "0")} · <strong className="text-[#B93815]">Por cobrar del pedido {formatPesos(done.balance ?? done.fiado)}</strong>.
        Se fía al entregarla{done.termDays !== null ? `, con ${done.termDays} ${done.termDays === 1 ? "día" : "días"} de plazo` : ""}: hazlo desde{" "}
        <Link href={`/dashboard/ventas/historial?venta=${done.saleId}`} className={`font-semibold text-[var(--vy-blue-600)] underline ${focus}`}>Historial</Link>.</p>
        : <p className="text-sm text-[var(--vy-text-muted)]">Pagado {formatPesos(done.paid ?? "0")} · Falta {formatPesos(done.balance ?? "0")} para entregar. Cóbrala y entrégala desde{" "}
        <Link href={`/dashboard/ventas/historial?venta=${done.saleId}`} className={`font-semibold text-[var(--vy-blue-600)] underline ${focus}`}>Historial</Link>.</p>)}
      <button ref={newSale} type="button" onClick={startNew} className={`inline-flex min-h-12 items-center gap-2 rounded-2xl bg-[var(--vy-blue-600)] px-6 font-semibold text-white hover:bg-[var(--vy-blue-700)] ${focus}`}><Plus aria-hidden="true" className="size-5" />Nueva venta</button>
    </div> : <>
      <CustomerField idPrefix={prefix} value={customer} disabled={busy} onChange={chooseCustomer} />
      {credit !== null && BigInt(credit) > ZERO && <p data-customer-credit className="-mt-2 text-sm text-[#6D28D9]">Saldo a favor del cliente: <strong>{formatPesos(credit)}</strong></p>}
      {empty ? <p className="rounded-2xl border border-dashed border-[var(--vy-border)] px-4 py-6 text-center text-sm text-[var(--vy-text-muted)]">El ticket está vacío. Toca + en un producto para agregarlo.</p>
        : <ul aria-label="Líneas del ticket" className="divide-y divide-[var(--vy-border)]">
          {lines.map(row => {
            const line = { ...row, listPrice: listOf.get(row.itemId) ?? row.listPrice };
            const saved = synced ? sale?.lines.find(row => row.inventoryItemId === line.itemId) : null, stock = stockOf.get(line.itemId);
            return <li key={line.itemId} data-ticket-line={line.sku} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 py-3">
              <Thumb name={line.name} size="sm" url={line.imageUrl ?? null} />
              <div className="min-w-0">
                <p className="break-words font-semibold text-[var(--vy-text)]">{line.name}</p>
                <div data-product-price className="mt-0.5">
                  <PriceButton id={`${prefix}-cut-${line.itemId}`} name={line.name} price={line.price} offerApplied={line.offerApplied} listPrice={line.listPrice} cut={line.cut} legacyDiscount={line.unitDiscount} open={cutOpen === line.itemId} disabled={busy}
                    onToggle={() => setCutOpen(current => current === line.itemId ? null : line.itemId)} />
                  {cutOpen === line.itemId && <PriceCutEditor key={`${line.itemId}:${line.cut?.finalPrice ?? ""}`} id={`${prefix}-cut-${line.itemId}`} line={line}
                    unitCost={sale?.lines.find(row => row.inventoryItemId === line.itemId)?.unitCost ?? null} onApply={cut => applyCut(line.itemId, cut)} onClose={() => setCutOpen(null)} />}
                  {saved && cutOpen !== line.itemId && (() => { const warning = belowCostWarning(sale, saved.id); return warning ? <BelowCostNotice unitCost={warning.unitCost} /> : null; })()}
                </div>
                {line.kind === "UNIT" && <div data-line-units className="mt-1 flex flex-wrap gap-1">
                  {(line.units ?? []).map(unit => <span key={unit.id} data-line-unit={unit.imei1} className="inline-flex items-center gap-1 rounded-lg bg-[#E8EFFE] px-2 py-0.5 text-xs font-semibold text-[var(--vy-blue-700)]">
                    <Smartphone aria-hidden="true" className="size-3.5" /><span className="font-mono">{unit.imei1}</span> · {CONDITIONS[unit.condition as keyof typeof CONDITIONS] ?? unit.condition}
                    <button type="button" disabled={busy} onClick={() => unpick(line.itemId, unit.id)} aria-label={`Cambiar el equipo ${unit.imei1}`} className={`ml-0.5 rounded px-1 hover:bg-white ${focus}`}>×</button></span>)}
                  {(line.units?.length ?? 0) < line.quantity && <span className="text-xs text-[var(--vy-text-muted)]">{line.quantity - (line.units?.length ?? 0) === 1 ? "Falta elegir 1 equipo" : `Faltan ${line.quantity - (line.units?.length ?? 0)} equipos`}: se eligen al cobrar o escaneando el IMEI.</span>}
                </div>}
                {stock !== undefined && line.quantity > stock && <p data-line-short className="text-xs font-semibold text-[#B42318]">{stock === 0 ? "Agotado" : `Solo quedan ${stock}`}: ajusta la cantidad o quita el producto.</p>}
              </div>
              <button type="button" disabled={busy} onClick={() => remove(line.itemId)} aria-label={`Quitar ${line.name} del ticket`} className={`grid size-11 place-items-center rounded-xl text-[var(--vy-text-muted)] hover:bg-[var(--vy-surface-soft)] ${focus}`}><Trash2 aria-hidden="true" className="size-5" /></button>
              <span className="col-start-2 flex items-center gap-1">
                <button type="button" disabled={busy} onClick={() => step(line.itemId, -1)} aria-label={`Quitar una unidad de ${line.name}`} className={`grid size-10 place-items-center rounded-full border border-[var(--vy-border)] hover:bg-[var(--vy-surface-soft)] ${focus}`}><Minus aria-hidden="true" className="size-4" /></button>
                <span className="min-w-6 text-center font-semibold" aria-label={`Cantidad: ${line.quantity}`}>{line.quantity}</span>
                <button type="button" disabled={busy || (stock !== undefined && line.quantity >= stock)} onClick={() => step(line.itemId, 1)} aria-label={`Agregar una unidad de ${line.name}`} className={`grid size-10 place-items-center rounded-full border border-[var(--vy-border)] hover:bg-[var(--vy-surface-soft)] disabled:opacity-40 ${focus}`}><Plus aria-hidden="true" className="size-4" /></button>
              </span>
              <span className="self-center text-right font-bold text-[var(--vy-text)]" data-line-total>{saved ? formatPesos(saved.lineTotal) : "…"}</span>
            </li>;
          })}
          {quick && <li data-ticket-service className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 py-3">
            <span aria-hidden="true" className="grid size-12 shrink-0 place-items-center rounded-2xl bg-[#F4F3FF] text-[#5925DC]"><Wrench className="size-6" /></span>
            <div className="min-w-0">
              <p className="font-semibold text-[var(--vy-text)]">Servicio rápido</p>
              <p className="break-words text-sm text-[var(--vy-text-muted)]">{quick.work}{quick.model ? ` · ${quick.model.label}` : ""}</p>
            </div>
            <button type="button" disabled={busy} onClick={() => { setQuick(null); setDone(null); command.clearFailure(); }} aria-label="Quitar el servicio rápido del ticket" className={`grid size-11 place-items-center rounded-xl text-[var(--vy-text-muted)] hover:bg-[var(--vy-surface-soft)] ${focus}`}><Trash2 aria-hidden="true" className="size-5" /></button>
            <button type="button" data-quick-sell-edit disabled={busy} onClick={() => setQuickOpen(true)} className={`col-start-2 inline-flex min-h-11 items-center gap-1.5 justify-self-start rounded-xl px-2 text-sm font-semibold text-[var(--vy-blue-600)] hover:bg-[var(--vy-surface-soft)] ${focus}`}><Pencil aria-hidden="true" className="size-4" />Editar servicio</button>
            <span className="self-center text-right font-bold text-[var(--vy-text)]" data-line-total>{formatPesos(quick.price)}</span>
          </li>}
        </ul>}
      <div className="flex items-end justify-between gap-3 border-t border-[var(--vy-border)] pt-4">
        <span className="text-2xl font-bold text-[var(--vy-text)]">Total</span>
        <span data-ticket-total className="text-3xl font-bold tracking-tight text-[var(--vy-blue-600)] sm:text-4xl">{total !== null ? formatPesos(total) : !empty ? "Calculando…" : formatPesos(0)}</span>
      </div>
      {sale && synced && sale.discountTotal !== "0" && <p data-ticket-discount className="-mt-2 text-right text-sm text-[var(--vy-text-muted)]">Subtotal {formatPesos(sale.subtotal)} · Rebajas {formatPesos(sale.discountTotal)}</p>}
      {!empty && <PaymentBox idPrefix={prefix} rows={rows} status={check?.status ?? null} credit={credit} disabled={busy || total === null} onAdd={addRow} onChange={changeRow} onRemove={removeRow} onPayTotal={payTotal} fiado={fiadoOn} />}
      {hasFiado && check?.needsCustomer && <FiadoNeedsCustomer searchId={`${prefix}-customer-q`} />}
      {hasFiado && <FiadoTerm idPrefix={prefix} term={term} onChange={value => { setTerm(value); command.clearFailure(); }}
        note="La deuda nace al entregar. Con «Confirmar, entregar después», esta parte queda por cobrar del pedido." />}
      {check && check.errors.length > 0 && <ul role="alert" className="space-y-1 text-sm text-[#B42318]">{check.errors.map(error => <li key={error}>{error}</li>)}</ul>}
      {limitNotice && <CreditLimitNotice details={command.failure?.details} busy={busy} onBack={() => command.clearFailure()} onConfirm={() => { command.clearFailure(); void charge(true, true); }} />}
      {failure && !limitNotice && <div role="alert" className="space-y-2 rounded-2xl border border-[#F4C7C2] bg-[#FEF3F2] p-4 text-sm text-[#7A271A]">
        <p className="font-semibold text-[#B42318]">{failure.title}</p><p>{failure.detail}</p>
        <div className="flex flex-wrap gap-2">
          {command.failure?.action === "retry" && <button type="button" onClick={() => void command.retry()} className={`min-h-11 rounded-xl bg-[var(--vy-blue-600)] px-4 font-semibold text-white ${focus}`}>Reintentar</button>}
          {draft.state === "error" && !command.failure && <button type="button" onClick={() => void draft.flush().catch(() => undefined)} className={`min-h-11 rounded-xl bg-[var(--vy-blue-600)] px-4 font-semibold text-white ${focus}`}>Reintentar guardar</button>}
          {command.failure && command.failure.action !== "retry" && <button type="button" onClick={recover} className={`min-h-11 rounded-xl border border-[#A9B5CC] bg-white px-4 font-semibold text-[var(--vy-text)] ${focus}`}>{command.failure.code === "PRICE_CHANGED" ? "Actualizar precios" : "Entendido"}</button>}
        </div>
      </div>}
      <div className="space-y-2">
        <button type="button" data-charge disabled={busy || !check?.canDeliver || empty || unitWithService || termBlocked || limitNotice} aria-describedby={blocked ? `${prefix}-charge-why` : undefined} onClick={() => void charge(true)}
          className={`flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-[linear-gradient(90deg,#0450E5,#0341BD)] px-3 text-base font-semibold xl:text-lg text-white shadow-[0_16px_30px_-18px_rgba(4,80,229,0.9)] disabled:bg-none disabled:bg-[#A9B5CC] disabled:shadow-none ${focus}`}>
          <CreditCard aria-hidden="true" className="size-5" />{command.busy ?? `Cobrar y entregar${total !== null ? ` · ${formatPesos(total)}` : ""}`}<ArrowRight aria-hidden="true" className="hidden size-5 xl:block" /></button>
        {blocked && <p id={`${prefix}-charge-why`} className="text-center text-sm text-[var(--vy-text-muted)]">{blocked}</p>}
        {quick && <p data-quick-sell-note className="text-center text-xs text-[var(--vy-text-muted)]">Con un servicio rápido, el ticket se cobra y se entrega ahora: no se guarda como borrador.</p>}
        <div className="grid grid-cols-2 gap-2 text-sm">
          <button type="button" disabled={busy || !lines.length || Boolean(quick)} onClick={() => void saveDraft()} className={`flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-[var(--vy-border)] bg-white px-2 font-semibold text-[var(--vy-blue-600)] hover:bg-[var(--vy-surface-soft)] disabled:text-[var(--vy-text-subtle)] ${focus}`}><ShieldCheck aria-hidden="true" className="size-4 shrink-0" />Guardar borrador</button>
          <button type="button" data-confirm-later disabled={busy || !lines.length || Boolean(quick) || !check?.canConfirmLater || termBlocked || limitNotice} onClick={() => void charge(false)} className={`min-h-11 rounded-xl border border-[var(--vy-border)] bg-white px-2 font-semibold leading-tight text-[var(--vy-blue-600)] hover:bg-[var(--vy-surface-soft)] disabled:text-[var(--vy-text-subtle)] ${focus}`}>Confirmar, entregar después</button>
        </div>
      </div>
    </>}
  </div>;

  return <main className="vy-theme mx-auto w-full max-w-7xl space-y-5 px-4 pb-44 pt-5 sm:px-8 lg:pb-8 lg:pt-4">
    <VenderHeader current="new" title="Vender" subtitle="Selecciona productos y arma tu venta" />
    <p role="status" className="text-sm font-medium text-[var(--vy-blue-700)] empty:hidden">{message}</p>

    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_27rem] lg:items-start">
      <section aria-labelledby="sell-products" className="min-w-0 space-y-4 rounded-3xl bg-white/70 p-3 sm:p-5">
        <h2 id="sell-products" className="sr-only">Productos</h2>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1"><ProductSearch ref={search} value={query} onChange={setQuery} onEnter={() => void scanCode()} /></div>
          {servicesOn && <button type="button" data-quick-sell-open disabled={busy} onClick={() => { setDone(null); setQuickOpen(true); }}
            className={`flex min-h-12 shrink-0 items-center justify-center gap-2 rounded-2xl border border-[#D9D6FE] bg-[#F4F3FF] px-4 font-semibold text-[#5925DC] hover:bg-[#EBE9FE] disabled:opacity-50 ${focus}`}>
            <Wrench aria-hidden="true" className="size-5" />{quick ? "Editar servicio rápido" : "Servicio rápido"}</button>}
        </div>
        {categories.length > 0 && <div role="group" aria-label="Categorías" data-sell-categories className="flex gap-2 overflow-x-auto pb-1">
          {[{ id: "", name: "Todos" }, ...categories].map(category => <button key={category.id || "all"} type="button" aria-pressed={categoryId === category.id} data-sell-category={category.name} onClick={() => chooseCategory(category.id)}
            className={`min-h-11 shrink-0 rounded-2xl border px-4 text-sm font-semibold ${categoryId === category.id ? "border-[var(--vy-blue-600)] bg-[var(--vy-blue-600)] text-white" : "border-[var(--vy-border)] bg-white text-[var(--vy-text)] hover:border-[var(--vy-blue-600)]"} ${focus}`}>{category.name}</button>)}
        </div>}
        {itemsError && <p role="alert" className="rounded-2xl bg-[#FEF3F2] px-4 py-3 text-sm text-[#B42318]">{itemsError} <button type="button" onClick={reloadItems} className={`ml-2 font-semibold underline ${focus}`}>Reintentar</button></p>}
        {!items && !itemsError && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando productos…</p>}
        {items && items.length === 0 && <p className="text-sm text-[var(--vy-text-muted)]">{query.trim() ? "Ningún producto coincide con la búsqueda." : "Aún no tienes productos en el inventario."}</p>}
        {items && <ProductGrid groups={items} quantities={quantities} disabled={busy || Boolean(done)} onAdd={variant => addItem(variant)} onStep={(variant, delta) => delta > 0 ? addItem(variant) : step(variant.id, -1)} />}
      </section>
      <aside aria-label="Ticket de la venta" data-sell-ticket className="hidden rounded-3xl bg-white p-5 shadow-[0_24px_60px_-40px_rgba(1,28,79,0.55)] lg:sticky lg:top-4 lg:block">{ticket("desk")}</aside>
    </div>

    <footer className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-2xl bg-white px-4 py-3 text-sm text-[var(--vy-text-muted)]">
      <span className="flex items-center gap-2"><span aria-hidden="true" className={`size-2.5 rounded-full ${online ? "bg-[#12B76A]" : "bg-[#B42318]"}`} />{online ? "Sistema en línea" : "Sin conexión"}</span>
      <span>Ventas hoy: <strong className="text-[var(--vy-text)]" data-today-sales>{todaySales === null ? "—" : formatPesos(todaySales)}</strong></span>
      <span className="ml-auto hidden items-center gap-1.5 rounded-xl bg-[#E8EFFE] px-3 py-1.5 font-medium text-[var(--vy-blue-700)] lg:flex"><Zap aria-hidden="true" className="size-4" />Atajo: F1 para buscar</span>
    </footer>

    {/* Mobile: the ticket is a bottom sheet; its total stays fixed above the bottom navigation. */}
    <div className="fixed inset-x-0 z-30 px-3 lg:hidden" style={{ bottom: "calc(4.5rem + env(safe-area-inset-bottom))" }}>
      <button type="button" data-open-ticket onClick={() => setSheetOpen(true)} className={`flex min-h-14 w-full items-center justify-between gap-3 rounded-2xl bg-[var(--vy-blue-600)] px-4 text-white shadow-[0_16px_30px_-14px_rgba(1,28,79,0.8)] ${focus}`}>
        <span className="flex min-w-0 items-center gap-2 font-semibold"><ShoppingCart aria-hidden="true" className="size-5 shrink-0" /><span className="truncate">{done ? "Venta lista" : `Ticket · ${units} ${units === 1 ? "producto" : "productos"}${quick ? " + servicio" : ""}`}</span></span>
        <span className="shrink-0 text-lg font-bold">{total !== null ? formatPesos(total) : !empty ? "Calculando…" : formatPesos(0)}</span>
      </button>
    </div>
    <Sheet open={sheetOpen} onOpenChange={setSheetOpen} title="Ticket de la venta">{ticket("sheet")}</Sheet>
    {quickOpen && <QuickServiceSheet open initial={quick} customer={customer} onCustomer={chooseCustomer} onClose={() => setQuickOpen(false)} onSave={saveQuick} />}
    {picker && <UnitPicker key={picker.nonce} needs={picker.needs} notice={picker.notice} onClose={() => setPicker(null)} onConfirm={pickUnits} />}
  </main>;
}
