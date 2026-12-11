"use client";

import { useEffect, useState } from "react";
import { Plus, UserPlus, UserRound } from "lucide-react";
import { apiRequest, ApiError } from "@/lib/api";
import { focus } from "@/components/sell/CustomerField";
import { describeFailure } from "@/lib/sales-ui.mjs";
import { initials, STATUS_TONES } from "@/lib/cartera-ui.mjs";

type Found = { id: string; fullName: string; phone: string };
const isFound = (value: unknown): value is Found & { archivedAt: null } => {
  const v = value as Record<string, unknown> | null;
  return Boolean(v) && typeof v!.id === "string" && typeof v!.fullName === "string" && typeof v!.phone === "string" && v!.archivedAt === null;
};
const field = `min-h-11 w-full min-w-0 rounded-xl border border-[var(--vy-field-border)] bg-white px-3 text-[var(--vy-text)] ${focus}`;

/**
 * F2-4c. When the Cartera search finds nobody among the customers with a balance, offer the other active customers that
 * match (GET /customers?status=active&q=) so the owner can set a limit or record an opening debt before ever giving
 * credit. With no match at all, «Crear cliente» (name and phone, POST /customers, as in Vender) creates it and opens it.
 */
export default function OtherCustomers({ q, revision, selected, onChoose }: { q: string; revision: number; selected: string | null; onChoose: (id: string) => void }) {
  const [found, setFound] = useState<{ q: string; customers: Found[]; error: string | null } | null>(null);
  const [created, setCreated] = useState<Found[]>([]);
  const [creating, setCreating] = useState(false), [name, setName] = useState(""), [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [warning, setWarning] = useState("");

  useEffect(() => {
    let active = true;
    apiRequest<{ customers?: unknown }>(`/customers?${new URLSearchParams({ status: "active", q })}`).then(reply => {
      if (!Array.isArray(reply.customers) || !reply.customers.every(isFound)) throw new Error("INVALID_CUSTOMER_LIST");
      if (!active) return;
      const customers = reply.customers.map(c => ({ id: c.id, fullName: c.fullName, phone: c.phone }));
      // A customer created here that the search no longer returns (archived or anonymized since) leaves the list too.
      setCreated(list => list.filter(c => customers.some(f => f.id === c.id)));
      setFound({ q, customers, error: null });
    }).catch(cause => {
      if (!active) return;
      const failure = cause instanceof ApiError ? describeFailure(cause) : { title: "No pudimos buscar otros clientes", detail: "Vuelve a intentarlo en un momento." };
      setFound({ q, customers: [], error: `${failure.title}. ${failure.detail}` });
    });
    return () => { active = false; };
  }, [q, revision]); // revision: Cartera changed (a customer edited, archived or anonymized in the panel)

  const loading = !found || found.q !== q;
  const customers = loading ? [] : [...created.filter(c => !found.customers.some(f => f.id === c.id)), ...found.customers];

  function openForm() {
    const digits = q.replace(/\D/g, "");
    const looksLikePhone = digits.length >= 7 && !/[a-záéíóúñ]/i.test(q);
    setName(looksLikePhone ? "" : q); setPhone(looksLikePhone ? q : ""); setError(""); setWarning(""); setCreating(true);
  }
  async function create() {
    if (!name.trim() || !phone.trim()) { setError("Escribe el nombre y el teléfono del cliente."); return; }
    setBusy(true); setError("");
    try {
      const reply = await apiRequest<{ customer?: unknown; warnings?: { code?: string }[] }>("/customers", { method: "POST", body: JSON.stringify({ fullName: name, phone }) });
      if (!isFound(reply.customer)) throw new Error("INVALID_CUSTOMER");
      const customer = { id: reply.customer.id, fullName: reply.customer.fullName, phone: reply.customer.phone };
      setCreated(list => [customer, ...list]); setCreating(false);
      setWarning(Array.isArray(reply.warnings) && reply.warnings.some(w => w?.code === "CUSTOMER_PHONE_MATCH")
        ? "Cliente creado. Ojo: ya tenías otro cliente con ese teléfono." : "");
      onChoose(customer.id);
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 400 ? "Revisa el nombre y el teléfono (7 a 15 dígitos)."
        : cause instanceof ApiError ? describeFailure(cause).title : "No se pudo crear el cliente. Vuelve a intentarlo.");
    } finally { setBusy(false); }
  }

  return <div data-other-customers className="space-y-3 border-t border-[var(--vy-border)] pt-4">
    <div className="space-y-1">
      <h3 className="text-base font-bold text-[var(--vy-text)]">Otros clientes</h3>
      <p className="text-sm text-[var(--vy-text-muted)]">No te deben nada. Ábrelos para definir su cupo o registrar una deuda inicial.</p>
    </div>
    {loading && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Buscando clientes…</p>}
    {found?.error && !loading && <p role="alert" className="text-sm text-[#B42318]">{found.error}</p>}
    {warning && <p role="status" className="text-sm font-medium text-[#B93815]">{warning}</p>}
    {customers.length > 0 && <ul aria-label="Otros clientes" className="space-y-2">{customers.map(c => {
      const active = c.id === selected;
      return <li key={c.id} data-other-customer={c.id}>
        <button type="button" onClick={() => onChoose(c.id)} aria-current={active ? "true" : undefined}
          className={`grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-2xl border p-3 text-left ${active ? "border-2 border-[var(--vy-blue-600)] bg-[#F5F8FF]" : "border-[var(--vy-border)] bg-white hover:border-[var(--vy-blue-600)]"} ${focus}`}>
          <span aria-hidden="true" className={`grid size-12 place-items-center rounded-full text-base font-bold ${STATUS_TONES.NO_DEBT}`}>{initials(c.fullName)}</span>
          <span className="grid min-w-0 gap-0.5"><span className="truncate font-semibold text-[var(--vy-text)]" title={c.fullName}>{c.fullName}</span>
            <span className="truncate text-sm text-[var(--vy-text-muted)]">{c.phone}</span></span>
          <span className="shrink-0 text-sm font-semibold text-[var(--vy-text-muted)]">$ 0</span>
        </button>
      </li>; })}</ul>}
    {!loading && !found?.error && customers.length === 0 && !creating && <div className="space-y-2 rounded-2xl border border-dashed border-[var(--vy-border)] p-4 text-sm text-[var(--vy-text-muted)]">
      <p>Tampoco hay un cliente con ese nombre o teléfono.</p>
      <button type="button" data-create-customer onClick={openForm} className={`inline-flex min-h-11 items-center gap-2 rounded-xl bg-[var(--vy-blue-600)] px-4 font-semibold text-white hover:bg-[var(--vy-blue-700)] ${focus}`}>
        <UserPlus aria-hidden="true" className="size-5" />Crear cliente</button>
    </div>}
    {!loading && customers.length > 0 && !creating && <button type="button" data-create-customer onClick={openForm} className={`inline-flex min-h-11 items-center gap-2 font-semibold text-[var(--vy-blue-600)] ${focus}`}>
      <Plus aria-hidden="true" className="size-4" />Crear otro cliente</button>}
    {creating && <form data-create-customer-form aria-label="Crear cliente" onSubmit={event => { event.preventDefault(); void create(); }} className="grid min-w-0 gap-2 rounded-2xl border border-[var(--vy-border)] bg-[var(--vy-surface-soft)] p-3 sm:p-4">
      <p className="flex items-center gap-2 font-semibold text-[var(--vy-text)]"><UserRound aria-hidden="true" className="size-5 text-[var(--vy-blue-600)]" />Crear cliente</p>
      <label htmlFor="cartera-new-name" className="grid min-w-0 gap-1 text-sm font-medium text-[var(--vy-text)]">Nombre
        <input id="cartera-new-name" value={name} maxLength={160} onChange={event => { setName(event.target.value); setError(""); }} className={field} /></label>
      <label htmlFor="cartera-new-phone" className="grid min-w-0 gap-1 text-sm font-medium text-[var(--vy-text)]">Teléfono
        <input id="cartera-new-phone" value={phone} maxLength={40} inputMode="tel" onChange={event => { setPhone(event.target.value); setError(""); }} className={field} /></label>
      {error && <p role="alert" className="text-sm text-[#B42318]">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" data-submit-customer disabled={busy} className={`min-h-11 flex-1 rounded-xl bg-[var(--vy-blue-600)] px-4 font-semibold text-white hover:bg-[var(--vy-blue-700)] disabled:opacity-60 ${focus}`}>{busy ? "Creando…" : "Crear y abrir su cuenta"}</button>
        <button type="button" disabled={busy} onClick={() => { setCreating(false); setError(""); }} className={`min-h-11 rounded-xl border border-[#A9B5CC] bg-white px-4 font-semibold text-[var(--vy-text)] ${focus}`}>Cancelar</button>
      </div>
    </form>}
  </div>;
}
