"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ClipboardList, HandCoins, Plus, Truck } from "lucide-react";
import { focusRing as focus } from "@/components/expenses/Sheet";

const TABS = [
  { id: "purchases", href: "/dashboard/compras", label: "Compras", Icon: ClipboardList },
  { id: "suppliers", href: "/dashboard/compras/proveedores", label: "Proveedores", Icon: Truck },
  { id: "payables", href: "/dashboard/compras/debo", label: "Lo que debo", Icon: HandCoins },
] as const;

export const primaryButton = `inline-flex min-h-12 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-[var(--vy-blue-600)] px-5 font-semibold text-white shadow-[0_14px_28px_-14px_rgba(4,80,229,0.9)] transition hover:bg-[var(--vy-blue-700)] disabled:opacity-60 ${focus}`;
export const secondaryButton = `inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-[var(--vy-border)] bg-white px-4 font-semibold text-[var(--vy-text)] hover:bg-[var(--vy-surface-soft)] disabled:opacity-60 ${focus}`;
export const dangerButton = `inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#B42318] px-5 font-semibold text-white hover:bg-[#912018] disabled:opacity-60 ${focus}`;
export const card = "min-w-0 rounded-2xl border border-[var(--vy-border)] bg-white p-5 shadow-[0_10px_30px_-24px_rgba(1,28,79,0.5)]";

/** «Nueva compra» from any tab of Compras. On the phone Compras and Proveedores have it floating: the one of the header takes max-lg:hidden (a plain `hidden` loses to the button's inline-flex). */
export function NewPurchaseLink({ className = "" }: { className?: string }) {
  return <Link href="/dashboard/compras/nueva" data-new-purchase className={`${primaryButton} ${className}`}><Plus aria-hidden="true" className="size-5" />Nueva compra</Link>;
}

/** Header of Compras (F2c-3): orange tile, title and the tabs Compras, Proveedores and Lo que debo (F2c-4), as Vender does with its three. */
export default function PurchasesHeader({ current, title, subtitle, action }: { current: (typeof TABS)[number]["id"] | null; title: string; subtitle: string; action?: ReactNode }) {
  return <div className="flex flex-wrap items-center justify-between gap-4">
    <div className="flex min-w-0 flex-1 basis-64 items-center gap-4">
      <span aria-hidden="true" className="grid size-14 shrink-0 place-items-center rounded-2xl bg-[linear-gradient(135deg,#FFF4EA,#FFE2CC)] text-[#C2410C] shadow-[0_12px_24px_-16px_rgba(194,65,12,0.7)]">
        {current === "suppliers" ? <Truck className="size-7" /> : current === "payables" ? <HandCoins className="size-7" /> : <ClipboardList className="size-7" />}</span>
      <div className="min-w-0"><h1 className="text-3xl font-bold tracking-tight text-[var(--vy-text)] sm:text-4xl">{title}</h1><p className="text-base text-[var(--vy-text-muted)]">{subtitle}</p></div>
    </div>
    <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto">
      <nav aria-label="Compras" className="flex w-full gap-1 rounded-2xl bg-white p-1 shadow-[0_12px_30px_-24px_rgba(1,28,79,0.6)] sm:w-auto">
        {TABS.map(({ id, href, label, Icon }) => <Link key={href} href={href} aria-current={id === current ? "page" : undefined}
          className={`flex min-h-12 min-w-0 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-2 text-sm font-semibold sm:flex-none sm:px-4 ${id === current ? "bg-[var(--vy-blue-600)] text-white" : "text-[var(--vy-text)] hover:bg-[var(--vy-surface-soft)]"} ${focus}`}>
          <Icon aria-hidden="true" className="hidden size-5 sm:block" />{label}</Link>)}
      </nav>
      {action}
    </div>
  </div>;
}
