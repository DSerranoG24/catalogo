"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useSafeCommand } from "@/components/common/useSafeCommand";
import { Input, Textarea } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import type { Failure } from "@/lib/sales-ui.mjs";
import { describePurchaseFailure, formatCop, validateSupplier, type PurchaseFailure, type Supplier } from "@/lib/purchases-ui.mjs";
import { secondaryButton } from "./PurchasesHeader";

/** useSafeCommand with the failures of Compras: one operationId per intention, a new requestId per send. */
export function usePurchaseCommand() {
  const command = useSafeCommand(error => describePurchaseFailure(error) as unknown as Failure);
  return { ...command, failure: command.failure as unknown as (PurchaseFailure & { command: unknown }) | null };
}

/**
 * The failure of a Compras action: the server's sentence and one clear way out (contract 16.3): «Reintentar» (the same operation),
 * «Recargar», «Reactivar» an inactive supplier, «Registrar por $X» after TOTAL_CHANGED, «Usar ese proveedor» or the list of purchases.
 */
export function PurchaseNotice({ failure, busy = false, onRetry, onReload, onReactivate, onConfirmTotal, confirmTotal, onUseExisting, onDismiss, children }: {
  failure: Pick<PurchaseFailure, "title" | "detail" | "action">; busy?: boolean; onRetry?: () => void; onReload?: () => void; onReactivate?: () => void; onConfirmTotal?: () => void;
  confirmTotal?: string | null; onUseExisting?: () => void; onDismiss?: () => void; children?: ReactNode;
}) {
  const a = failure.action;
  return <div role="alert" data-purchase-failure={a ?? "none"} className="space-y-2 rounded-xl border border-[#efc2bd] bg-[#fdf0ee] p-4 text-[#5e1f17]">
    <p className="font-semibold">{failure.title}</p>
    <p className="text-sm">{failure.detail}</p>
    {children}
    <div className="flex flex-wrap gap-2">
      {a === "retry" && onRetry && <Button variant="secondary" disabled={busy} onClick={onRetry}>Reintentar</Button>}
      {a === "reload" && onReload && <Button variant="secondary" disabled={busy} onClick={onReload}>Recargar</Button>}
      {a === "reactivate" && onReactivate && <Button variant="secondary" disabled={busy} onClick={onReactivate} data-reactivate>Reactivar proveedor</Button>}
      {a === "confirmTotal" && onConfirmTotal && confirmTotal && <Button disabled={busy} onClick={onConfirmTotal} data-confirm-total>Registrar por {formatCop(confirmTotal)}</Button>}
      {a === "useExisting" && onUseExisting && <Button variant="secondary" disabled={busy} onClick={onUseExisting} data-use-existing>Usar ese proveedor</Button>}
      {a === "list" && <Link href="/dashboard/compras" className={secondaryButton}>Ver mis compras</Link>}
      {a === "login" && <Link href="/login" className="inline-flex min-h-11 items-center underline">Iniciar sesión</Link>}
      {a !== "retry" && a !== "login" && onDismiss && <Button variant="ghost" disabled={busy} onClick={onDismiss}>Entendido</Button>}
    </div>
  </div>;
}

/** Name, phone and note of a supplier (create or edit); the body goes to the caller, which sends it. */
export function SupplierFields({ idPrefix, initial, busy, submitLabel, onSubmit, onCancel }: {
  idPrefix: string; initial?: Pick<Supplier, "name" | "phone" | "note">; busy: boolean; submitLabel: string;
  onSubmit: (body: { name: string; phone: string | null; note: string | null }) => void; onCancel?: () => void;
}) {
  const [form, setForm] = useState({ name: initial?.name ?? "", phone: initial?.phone ?? "", note: initial?.note ?? "" });
  const [errors, setErrors] = useState<string[]>([]);
  const id = (name: string) => `${idPrefix}-${name}`;
  const set = (patch: Partial<typeof form>) => { setForm(current => ({ ...current, ...patch })); setErrors([]); };
  return <form noValidate data-supplier-form className="space-y-3" onSubmit={event => { event.preventDefault(); const checked = validateSupplier(form); setErrors(checked.errors); if (checked.body) onSubmit(checked.body); }}>
    <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
      <legend className="sr-only">Datos del proveedor</legend>
      <label htmlFor={id("name")} className="grid gap-1 text-sm font-medium sm:col-span-2">Nombre
        <Input id={id("name")} maxLength={120} autoComplete="off" value={form.name} onChange={e => set({ name: e.target.value })} placeholder="Ej.: Distribuidora del Centro" /></label>
      <label htmlFor={id("phone")} className="grid gap-1 text-sm font-medium">Teléfono (opcional)
        <Input id={id("phone")} inputMode="tel" maxLength={40} autoComplete="off" value={form.phone} onChange={e => set({ phone: e.target.value })} /></label>
      <label htmlFor={id("note")} className="grid gap-1 text-sm font-medium sm:col-span-2">Nota (opcional)
        <Textarea id={id("note")} maxLength={300} value={form.note} onChange={e => set({ note: e.target.value })} placeholder="Ej.: entrega los martes" /></label>
    </fieldset>
    {errors.length > 0 && <ul role="alert" className="list-disc space-y-1 rounded-xl border border-[#efc2bd] bg-[#fdf0ee] p-4 pl-8 text-sm text-[#5e1f17]">{errors.map(e => <li key={e}>{e}</li>)}</ul>}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" loading={busy} disabled={busy} data-save-supplier>{submitLabel}</Button>
      {onCancel && <Button variant="secondary" disabled={busy} onClick={onCancel}>Cancelar</Button>}
    </div>
  </form>;
}

/** Pill of an inactive supplier. */
export function InactivePill() {
  return <span className="inline-flex items-center whitespace-nowrap rounded-full border border-[var(--vy-border)] bg-[var(--vy-surface-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--vy-text-muted)]">Inactivo</span>;
}
