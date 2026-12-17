"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiRequest, ApiError } from "@/lib/api";
import { describeFailure, parseSale, type Failure, type Sale } from "@/lib/sales-ui.mjs";
import { cutFields, lineCut, sameCut, type DiscountReasonCode, type TicketCut } from "@/lib/price-cut-ui.mjs";

/**
 * I-5b: `kind` (UNIT asks for its phones) and the phones chosen for the line; neither is part of the server draft.
 * I-7: a SERVICE line's `price` is its list price and `chargedPrice` the price typed in the ticket (sent as unitPrice).
 * V-1: a product line's `cut` (final price and reason) is sent as finalUnitPrice and discountReason; `unitDiscount` stays "0" except
 * on a draft saved before V-1 with a discount and no reason, which keeps it as it was.
 * C-5: `price` is the price of today; `offerApplied` says it is an offer and `listPrice` is only shown crossed out. Neither is sent.
 */
export type TicketLine = { itemId: string; name: string; sku: string; price: string; quantity: number; unitDiscount: string; kind?: string; chargedPrice?: string;
  offerApplied?: boolean; listPrice?: string | null; cut?: TicketCut; imageUrl?: string | null; units?: { id: string; imei1: string; condition: string }[] };
export type TicketCustomer = { id: string; fullName: string; phone: string };
type Wanted = { lines: { inventoryItemId: string; quantity: number; unitDiscount?: string; unitPrice?: string; finalUnitPrice?: string; discountReason?: string; discountReasonCode?: string }[];
  customerId: string | null };
export type DraftState = "empty" | "saving" | "saved" | "error";

const STORAGE_KEY = "vitrinaya-sell-draft";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** «Continuar en Vender» from Historial opens /dashboard/ventas?borrador=<id>: that draft replaces the remembered one. */
function draftFromUrl() {
  if (typeof window === "undefined") return null;
  const id = new URLSearchParams(window.location.search).get("borrador");
  return id && UUID.test(id) ? id : null;
}
const wantedOf = (lines: TicketLine[], customer: TicketCustomer | null): Wanted =>
  ({ lines: lines.map(line => ({ inventoryItemId: line.itemId, quantity: line.quantity, ...(line.kind === "SERVICE" ? { unitDiscount: line.unitDiscount } : cutFields(line)),
    ...(line.kind === "SERVICE" && line.chargedPrice !== undefined ? { unitPrice: line.chargedPrice } : {}) })), customerId: customer?.id ?? null });
const sameLines = (sale: Sale, wanted: Wanted) => sale.lines.length === wanted.lines.length && wanted.lines.every(line => {
  const saved = sale.lines.find(row => row.inventoryItemId === line.inventoryItemId);
  return saved && saved.quantity === line.quantity && sameCut(saved, line) && (line.unitPrice === undefined || saved.unitPrice === line.unitPrice);
});
/** True when the saved draft is exactly the ticket on screen: only then are its totals shown as valid. */
export const isSynced = (sale: Sale | null, lines: TicketLine[], customer: TicketCustomer | null) =>
  Boolean(sale && lines.length && sameLines(sale, wantedOf(lines, customer)) && (sale.customerId ?? null) === (customer?.id ?? null));
const reply = (value: unknown) => parseSale((value as { result?: unknown } | null)?.result);

/**
 * The ticket lives in a server DRAFT (POST /sales, then PATCH /sales/:id): totals always come from the server.
 * Saves are debounced and serialized. Each intention keeps its operationId across retries (create once per ticket,
 * one key per payload and version), so a lost answer never creates a second draft or a second edit.
 */
export function useSellDraft() {
  const [lines, setLines] = useState<TicketLine[]>([]);
  const [customer, setCustomer] = useState<TicketCustomer | null>(null);
  const [sale, setSale] = useState<Sale | null>(null);
  const [state, setState] = useState<DraftState>("empty");
  const [failure, setFailure] = useState<Failure | null>(null);
  // Only a stored draft id needs restoring; it is read once, in the browser.
  const [restoring, setRestoring] = useState(() => typeof window !== "undefined" && Boolean(draftFromUrl() ?? localStorage.getItem(STORAGE_KEY)));
  const saleRef = useRef<Sale | null>(null), wantedRef = useRef<Wanted>(wantedOf([], null));
  const loop = useRef<Promise<Sale | null> | null>(null), timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // C-3: the next save goes to the server even with the same lines: their prices changed there.
  const stalePrices = useRef(false);
  const createKey = useRef(crypto.randomUUID()), patchKeys = useRef(new Map<string, string>());
  const wanted = useMemo(() => wantedOf(lines, customer), [lines, customer]);
  useEffect(() => { wantedRef.current = wanted; }, [wanted]);

  const adopt = useCallback((next: Sale | null) => {
    saleRef.current = next; setSale(next);
    if (next) localStorage.setItem(STORAGE_KEY, next.id); else localStorage.removeItem(STORAGE_KEY);
  }, []);
  /** The reference price of each line is the one the server saved (the price of today): the price and its cut read from it. */
  const adoptPrices = useCallback((saved: Sale) => setLines(current => current.map(line => {
    const row = saved.lines.find(item => item.inventoryItemId === line.itemId), price = row ? row.listPrice ?? row.unitPrice : line.price;
    const offerApplied = row?.offerApplied ?? line.offerApplied ?? false;
    return price === line.price && offerApplied === (line.offerApplied ?? false) ? line : { ...line, price, offerApplied };
  })), []);

  // Restores the draft of an interrupted ticket (another tab, a reload) if it is still a DRAFT.
  useEffect(() => {
    let active = true;
    const fromUrl = draftFromUrl();
    if (fromUrl) { localStorage.setItem(STORAGE_KEY, fromUrl); window.history.replaceState(window.history.state, "", window.location.pathname); }
    const id = fromUrl ?? localStorage.getItem(STORAGE_KEY);
    if (!id) return;
    apiRequest<unknown>(`/sales/${encodeURIComponent(id)}`).then(reply).then(found => {
      if (!active) return;
      const products = found.lines.flatMap(line => line.inventoryItemId ? [{ ...line, inventoryItemId: line.inventoryItemId }] : []);
      if (found.status !== "DRAFT" || products.length !== found.lines.length) { localStorage.removeItem(STORAGE_KEY); return; }
      adopt(found);
      // A line with a list price is a service (I-7): its list price stays as the reference and the saved price is the charged one.
      // V-1: a product line's cut comes back with its reason; one saved before V-1 (no reason) keeps its discount until it is edited.
      setLines(products.map(line => { const cut = lineCut(line);
        return { itemId: line.inventoryItemId, name: line.itemName, sku: line.sku, quantity: line.quantity, offerApplied: line.offerApplied ?? false,
          ...(line.listPrice != null ? { kind: "SERVICE", price: line.listPrice, chargedPrice: line.unitPrice, unitDiscount: line.unitDiscount }
            : cut?.reason ? { price: line.unitPrice, unitDiscount: "0", cut: { finalPrice: cut.finalPrice, reason: cut.reason, reasonCode: (cut.reasonCode ?? "OTHER") as DiscountReasonCode } }
            : { price: line.unitPrice, unitDiscount: line.unitDiscount }) }; }));
      setCustomer(found.customerId && found.customer ? { id: found.customerId, fullName: found.customer.fullName, phone: found.customer.phone ?? "" } : null);
      setState(found.lines.length ? "saved" : "empty");
    }, () => { if (active) localStorage.removeItem(STORAGE_KEY); }).finally(() => { if (active) setRestoring(false); });
    return () => { active = false; };
  }, [adopt]);

  /** One save towards what the ticket wants now; loops until the server matches or fails. */
  const saveOnce = useCallback(async () => {
    const want = wantedRef.current;
    let current = saleRef.current;
    if (!current) {
      current = reply(await apiRequest<unknown>("/sales", { method: "POST", body: JSON.stringify({ operationId: createKey.current, requestId: crypto.randomUUID(), ...(want.customerId ? { customerId: want.customerId } : {}) }) }));
      adopt(current);
    }
    if (!stalePrices.current && sameLines(current, want) && (current.customerId ?? null) === want.customerId) return current;
    const body = { expectedVersion: current.version, lines: want.lines, ...((current.customerId ?? null) !== want.customerId ? { customerId: want.customerId } : {}) };
    const fingerprint = JSON.stringify([current.id, body]);
    const operationId = patchKeys.current.get(fingerprint) ?? crypto.randomUUID(); patchKeys.current.set(fingerprint, operationId);
    try {
      const saved = reply(await apiRequest<unknown>(`/sales/${current.id}`, { method: "PATCH", body: JSON.stringify({ operationId, ...body }) }));
      patchKeys.current.delete(fingerprint); stalePrices.current = false; adopt(saved); adoptPrices(saved); return saved;
    } catch (error) {
      // Another tab changed the draft: read it and try again from its version (the ticket on screen wins).
      if (error instanceof ApiError && error.code === "VERSION_CONFLICT") { adopt(reply(await apiRequest<unknown>(`/sales/${current.id}`))); return null; }
      throw error;
    }
  }, [adopt, adoptPrices]);

  const flush = useCallback((): Promise<Sale | null> => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (loop.current) return loop.current;
    if (!wantedRef.current.lines.length) return Promise.resolve(saleRef.current);
    setState("saving"); setFailure(null);
    loop.current = (async () => {
      for (let attempt = 0; attempt < 6; attempt++) {
        const want = wantedRef.current, current = saleRef.current;
        if (current && !stalePrices.current && sameLines(current, want) && (current.customerId ?? null) === want.customerId) return current;
        if (!want.lines.length) return current;
        await saveOnce();
      }
      throw new Error("DRAFT_NOT_SETTLED");
    })().then(result => { setState("saved"); return result; }, error => { setState("error"); setFailure(describeFailure(error)); throw error; })
      .finally(() => { loop.current = null; });
    return loop.current;
  }, [saveOnce]);

  // Debounced autosave of every change (an empty ticket keeps its draft as it was: the API needs at least one line).
  const key = JSON.stringify(wanted);
  useEffect(() => {
    if (restoring || !wanted.lines.length) { if (!wanted.lines.length && !restoring) setState(saleRef.current ? "saved" : "empty"); return; }
    if (isSynced(saleRef.current, lines, customer)) return;
    setState("saving");
    timer.current = setTimeout(() => { void flush().catch(() => undefined); }, 450);
    return () => { if (timer.current) clearTimeout(timer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, restoring]);

  /** After PRICE_CHANGED: saves the same ticket again, so the server writes the prices of today. */
  const refreshPrices = useCallback(() => { stalePrices.current = true; return flush(); }, [flush]);

  /** Starts a new ticket. The previous draft stays on the server (Historial) unless it was confirmed. */
  const reset = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    createKey.current = crypto.randomUUID(); patchKeys.current.clear(); stalePrices.current = false;
    adopt(null); setLines([]); setCustomer(null); setState("empty"); setFailure(null);
  }, [adopt]);

  return { lines, setLines, customer, setCustomer, sale, state, failure, restoring, synced: isSynced(sale, lines, customer), flush, refreshPrices, reset, adopt };
}
