"use client";

import { Button } from "@/components/ui/Button";
import Link from "next/link";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { apiRequest, OrderStatus } from "@/lib/api";
import OrderCustomerReview from "./OrderCustomerReview";
import { canReviewOrderCustomer } from "@/lib/order-customer-review.mjs";
import OrderPrivacyActions from "./OrderPrivacyActions";
import { ConversionKeys, convertOrder, HISTORY_PATH, saleHref } from "@/lib/order-conversion.mjs";
import { formatPesos } from "@/lib/pos-ui.mjs";
import UnitPicker, { type UnitNeed } from "@/components/sell/UnitPicker";
import type { PickedUnit } from "@/lib/inventory-units-ui.mjs";

// Amounts: text since C-2; a number from the API published before.
type OrderItem = { productName: string; quantity: number; unitPrice: string | number; subtotal: string | number };
// F2a-3c: «Confirmar y entregar» is no longer offered; a confirmed sale is charged and delivered from its detail.
type ConversionMode = "DRAFT" | "CONFIRMED";
type ConvertedSale = { id: string; status: string; version: number; total: string | number; lines: { itemName: string; quantity: number; unitPrice: string | number; unitDiscount: string | number; lineTotal: string | number }[] };
type CustomerOrder = {
  id: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string | null;
  customerAddress: string | null;
  customerConsentAt: string | null;
  customerConsentVersion: string | null;
  anonymizedAt: string | null;
  quotationSellerSnapshot: unknown;
  notes: string | null;
  status: OrderStatus;
  total: string | number;
  createdAt: string;
  quotationNumber: number | null;
  items: OrderItem[];
  convertedSale: ConvertedSale | null;
};

const labels: Record<OrderStatus, string> = {
  PENDING: "Pendiente",
  CONFIRMED: "Confirmada",
  COMPLETED: "Completada",
  CANCELLED: "Cancelada",
};

export default function OrdersPanel({ catalogId }: { catalogId: string }) {
  const [orders, setOrders] = useState<CustomerOrder[]>([]), [business, setBusiness] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [updatingId, setUpdatingId] = useState("");
  const [convertingId, setConvertingId] = useState("");
  const [conversionOrderId, setConversionOrderId] = useState("");
  const router = useRouter();
  const [conversionMode, setConversionMode] = useState<ConversionMode>("DRAFT");
  const [priceConfirmationId, setPriceConfirmationId] = useState("");
  // C-5: both prices of each product whose price of today is not the one of the order (D17: the sale keeps the one of the order).
  const [priceLines, setPriceLines] = useState<{ productName: string; orderPrice: string; currentPrice: string }[]>([]);
  // F2a-4: the operationId of a conversion survives retries until a definitive answer; «ya se convirtió» opens the sale.
  const conversionKeys = useRef(new ConversionKeys());
  // I-5b: an order with phones asks for their units (IMEI) before converting; `picker` keeps the order and the price choice.
  const [picker, setPicker] = useState<{ order: CustomerOrder; acceptPriceDifference: boolean; needs: UnitNeed[]; notice?: string; nonce: number } | null>(null);
  const pickerSeq = useRef(0);
  const [alreadyConverted, setAlreadyConverted] = useState<{ orderId: string; message: string; saleId: string | null } | null>(null);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const cursor = cursors.at(-1);

  useEffect(() => {
    let active = true;
    apiRequest<{ orders: CustomerOrder[]; nextCursor?: string | null; business?: { name?: string } }>(`/orders/catalog/${catalogId}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`)
      .then((result) => {
        if (active) { setOrders(result.orders); setBusiness(result.business?.name?.trim() ?? ""); setNextCursor(result.nextCursor ?? null); }
      })
      .catch((requestError) => {
        if (active) setError(requestError instanceof Error ? requestError.message : "No se pudieron cargar las órdenes.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [catalogId, cursor, reloadKey]);

  async function changeStatus(order: CustomerOrder, status: OrderStatus) {
    setUpdatingId(order.id);
    setError("");
    try {
      await apiRequest(`/orders/${order.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      setOrders((current) => current.map((item) => item.id === order.id ? { ...item, status } : item));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo actualizar la orden.");
    } finally {
      setUpdatingId("");
    }
  }

  async function convert(order: CustomerOrder, acceptPriceDifference = false, picks?: Map<string, PickedUnit[]>) {
    setConvertingId(order.id); setError(""); setAlreadyConverted(null);
    const units = picks ? [...picks].map(([inventoryItemId, chosen]) => ({ inventoryItemId, unitIds: chosen.map(unit => unit.id) })) : undefined;
    try {
      const outcome = await convertOrder<ConvertedSale>({ keys: conversionKeys.current, orderId: order.id, mode: conversionMode, acceptPriceDifference, units,
        send: (path, body) => apiRequest<{ sale: ConvertedSale; idempotent: boolean }>(path, { method: "POST", body: JSON.stringify(body) }) });
      if (outcome.ok) {
        setOrders(current => current.map(value => value.id === order.id ? { ...value, convertedSale: outcome.sale } : value));
        setConversionOrderId(""); setPriceConfirmationId("");
        if (conversionMode === "CONFIRMED") router.push(saleHref(outcome.sale.id));
        return;
      }
      const { failure } = outcome;
      if (failure.kind === "priceConfirmation") { setPriceLines(failure.lines); setPriceConfirmationId(order.id); }
      else if (failure.kind === "unitsRequired") setPicker({ order, acceptPriceDifference, needs: failure.lines.map(line => ({ itemId: line.inventoryItemId, quantity: line.quantity, picked: picks?.get(line.inventoryItemId) })), nonce: ++pickerSeq.current });
      else if (failure.kind === "unitTaken" && picks) setPicker({ order, acceptPriceDifference, notice: failure.message, nonce: ++pickerSeq.current,
        needs: [...picks].map(([itemId, chosen]) => ({ itemId, quantity: chosen.length, picked: chosen.filter(unit => !failure.unitIds.includes(unit.id)) })) });
      else if (failure.kind === "unitTaken") setError(failure.message);
      else if (failure.kind === "alreadyConverted") {
        setConversionOrderId(""); setPriceConfirmationId("");
        setAlreadyConverted({ orderId: order.id, message: failure.message, saleId: failure.saleId });
        if (failure.saleId) router.push(saleHref(failure.saleId));
        else setReloadKey(key => key + 1);
      } else setError(failure.message);
    } finally { setConvertingId(""); }
  }

  function whatsappReceipt(order: CustomerOrder) {
    if (!order.convertedSale) return "";
    const lines = order.convertedSale.lines.map(item => `${item.quantity} × ${item.itemName}: $${Number(item.lineTotal).toLocaleString("es-CO")}`).join("\n");
    return `Comprobante de venta${business ? ` de ${business}` : ""}\nCliente: ${order.customerName}\n${lines}\nTotal: $${Number(order.convertedSale.total).toLocaleString("es-CO")} COP\nEstado: ${order.convertedSale.status}\nVenta: ${order.convertedSale.id}`;
  }

  if (loading) return <div aria-label="Cargando órdenes" className="mt-5 grid gap-3 animate-pulse">{[0, 1].map((item) => <div key={item} className="rounded-2xl border border-[#e2e8e0] bg-white p-5"><div className="h-4 w-40 rounded-full bg-[#e8eee5]" /><div className="mt-3 h-3 w-28 rounded-full bg-[#edf1ec]" /><div className="mt-6 h-16 rounded-xl bg-[#f2f5f0]" /></div>)}</div>;

  return (
    <section>
      <div className="flex items-end justify-between rounded-3xl border border-[#e2e8e0] bg-white p-5 shadow-[0_16px_44px_-38px_rgba(36,63,47,0.35)] sm:p-6">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--brand-coral-text)]">Solicitudes de clientes</p>
          <h2 className="mt-1 text-lg font-semibold tracking-tight text-[#202b27]">Órdenes recibidas</h2>
        </div>
        <Button variant="secondary" type="button" onClick={() => { setLoading(true); setReloadKey((key) => key + 1); }} >Actualizar</Button>
      </div>
      {error && <p role="alert" className="mt-4 rounded-md bg-[#fff1ec] px-4 py-3 text-sm text-[#a5432a]">{error}</p>}
      {alreadyConverted && <p role="status" data-order-already-converted className="mt-4 rounded-md bg-[#f2faf4] px-4 py-3 text-sm text-[#276749]">{alreadyConverted.message}.{" "}
        <Link className="font-semibold underline" href={alreadyConverted.saleId ? saleHref(alreadyConverted.saleId) : HISTORY_PATH}>{alreadyConverted.saleId ? "Abrir la venta" : "Ir a Historial"}</Link></p>}
      {orders.length === 0 ? (
        <div className="mt-4 rounded-3xl border border-dashed border-[#cbd7cc] bg-white/70 px-5 py-14 text-center">
          <h3 className="font-semibold text-[#202b27]">Aún no hay órdenes</h3>
          <p className="mt-1 text-sm text-[#68756e]">Las solicitudes enviadas desde tu catálogo aparecerán aquí.</p>
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          {orders.map((order) => (
            <article key={order.id} className="rounded-2xl border border-[#e2e8e0] bg-white p-4 shadow-[0_14px_36px_-34px_rgba(36,63,47,0.5)] sm:p-5">
              <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-semibold text-[#202b27]">{order.customerName}</h3>
                    <span className="rounded-sm bg-[#edf3ec] px-2 py-1 text-[10px] font-semibold uppercase text-[#426257]">{labels[order.status]}</span>
                  </div>
                  <p className="mt-1 text-xs text-[#68756e]">{new Date(order.createdAt).toLocaleString("es-CO")}</p>
                  <p className="mt-1 text-xs text-[#68756e]">{order.quotationNumber != null ? `COT-${String(order.quotationNumber).padStart(6, "0")}` : "Sin cotización"}</p>
                  {order.customerPhone && <a href={`tel:${order.customerPhone}`} className="mt-2 inline-block text-sm font-medium text-[var(--brand-emerald)]">{order.customerPhone}</a>}
                  {order.customerEmail && <p className="mt-1 text-xs text-[#68756e]">{order.customerEmail}</p>}
                </div>
                <p className="text-lg font-semibold tabular-nums text-[#202b27]">${Number(order.total).toLocaleString("es-CO")}</p>
              </div>

              <ul className="mt-4 space-y-2 border-y border-[#edf1ec] py-3 text-sm">
                {order.items.map((item, index) => <li key={`${order.id}-${index}`} className="flex justify-between gap-3 text-[#435047]"><span>{item.quantity} × {item.productName}</span><span className="shrink-0 tabular-nums">${Number(item.subtotal).toLocaleString("es-CO")}</span></li>)}
              </ul>
              <p className="mt-3 text-sm leading-5 text-[#435047]">{order.customerAddress}</p>
              {order.customerConsentAt && <p className="mt-1 text-[11px] text-[#435047]">Consentimiento registrado · {new Date(order.customerConsentAt).toLocaleString("es-CO")} · {order.customerConsentVersion ?? "Versión no acreditada"}</p>}
              {order.notes && <p className="mt-2 text-xs leading-5 text-[#68756e]">Nota: {order.notes}</p>}
              {canReviewOrderCustomer(order) && <OrderCustomerReview orderId={order.id} onSaved={() => setReloadKey(key => key + 1)} />}
              <OrderPrivacyActions order={order} onChanged={() => { setLoading(true); setReloadKey(key => key + 1); }} />
              {order.convertedSale ? <div className="mt-4 rounded-xl border border-[#c9e0d1] bg-[#f2faf4] p-4"><p className="font-semibold text-[#276749]">Venta creada · {order.convertedSale.status}</p><p className="mt-1 text-sm">Total actual: ${Number(order.convertedSale.total).toLocaleString("es-CO")} COP</p><div className="mt-3 flex flex-wrap gap-3"><Link className="inline-flex min-h-11 items-center rounded-lg border px-3 font-semibold" href={`/dashboard/ventas/historial?venta=${order.convertedSale.id}`}>Abrir Ventas</Link><a className="inline-flex min-h-11 items-center rounded-lg border px-3 font-semibold" href={`https://wa.me/?text=${encodeURIComponent(whatsappReceipt(order))}`} target="_blank" rel="noreferrer">Enviar comprobante por WhatsApp</a></div><p className="mt-2 text-xs">Abrir WhatsApp no cambia el estado del pedido ni de la venta.</p></div> : order.status === "CANCELLED" || order.status === "COMPLETED" ? <p className="mt-4 text-sm text-[#68756e]">Este pedido no está disponible para conversión.</p> : <div className="mt-4"><Button variant="secondary" disabled={convertingId === order.id} onClick={() => { setConversionOrderId(current => current === order.id ? "" : order.id); setPriceConfirmationId(""); }}>Convertir a venta</Button>{conversionOrderId === order.id && <div className="mt-3 space-y-3 rounded-xl border border-[#e2e8e0] bg-[#fafcf9] p-4"><p className="text-sm">Se creará una venta vinculada. El borrador no descuenta stock; confirmar sí lo descuenta. Al confirmar se abre la venta en Historial para cobrarla y entregarla. Se respeta el precio del pedido, el que vio el cliente.{conversionMode === "DRAFT" && " Si después cambias el borrador en Vender, toma los precios de hoy."}</p><label className="block text-sm font-medium">Modo<select className="mt-1 min-h-11 w-full rounded border p-2 sm:w-auto" value={conversionMode} onChange={event => { setConversionMode(event.target.value as ConversionMode); setPriceConfirmationId(""); }}><option value="DRAFT">Crear borrador</option><option value="CONFIRMED">Crear y confirmar (cobrar y entregar en Historial)</option></select></label>{priceConfirmationId === order.id ? <div role="alert" data-price-confirmation className="rounded-lg border border-amber-300 bg-amber-50 p-3"><p className="font-semibold">La venta respeta el precio del pedido.</p><p className="mt-1 text-sm">El precio de hoy es distinto{priceLines.length ? ":" : " en algún producto."}</p>
                {priceLines.length > 0 && <ul data-price-differences className="mt-2 space-y-2 text-sm">{priceLines.map((line, index) => <li key={index}><span className="block font-medium">{line.productName}</span><span className="block">Precio del pedido: <strong>{formatPesos(line.orderPrice)}</strong> · Precio de hoy: {formatPesos(line.currentPrice)}</span></li>)}</ul>}<Button className="mt-2" disabled={convertingId === order.id} onClick={() => void convert(order, true)}>Convertir con el precio del pedido</Button></div> : <Button disabled={convertingId === order.id} loading={convertingId === order.id} onClick={() => void convert(order)}>Confirmar conversión</Button>}</div>}</div>}
              {order.status !== "COMPLETED" && order.status !== "CANCELLED" && (
                <div className="mt-4 flex flex-wrap gap-2">
                  {order.status === "PENDING" && <Button variant="primary" disabled={updatingId === order.id} onClick={() => void changeStatus(order, "CONFIRMED")} >Confirmar</Button>}
                  {order.status === "CONFIRMED" && <Button variant="primary" disabled={updatingId === order.id} onClick={() => void changeStatus(order, "COMPLETED")} >Marcar completada</Button>}
                  <Button variant="destructive-ghost" disabled={updatingId === order.id} onClick={() => void changeStatus(order, "CANCELLED")} >Cancelar orden</Button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
      {(cursors.length > 1 || nextCursor) && <nav aria-label="Páginas de pedidos" className="mt-5 flex flex-wrap items-center gap-3">
        <Button variant="secondary" disabled={loading || cursors.length === 1} onClick={() => { setError(""); setLoading(true); setCursors(current => current.slice(0, -1)); }}>Más recientes</Button>
        <span className="text-sm text-[#435047]">Página {cursors.length}</span>
        <Button variant="secondary" disabled={loading || !nextCursor} onClick={() => { if (nextCursor) { setError(""); setLoading(true); setCursors(current => [...current, nextCursor]); } }}>Más antiguos</Button>
      </nav>}
      {picker && <UnitPicker key={picker.nonce} needs={picker.needs} notice={picker.notice} onClose={() => setPicker(null)}
        onConfirm={picks => { const { order, acceptPriceDifference } = picker; setPicker(null); void convert(order, acceptPriceDifference, picks); }} />}
    </section>
  );
}
