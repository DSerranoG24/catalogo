import Link from "next/link";
import { SlidersHorizontal } from "lucide-react";
import { focus } from "@/components/inventory-v2/shared";
import { BUSINESS_PATH } from "@/lib/business-profile-ui.mjs";

export const settingsShell = "vy-theme mx-auto w-full max-w-[90rem] space-y-5 px-4 pb-28 pt-5 sm:px-8 lg:pb-8 lg:pt-4";
const SECTIONS = [{ href: BUSINESS_PATH, text: "Mi negocio" }, { href: "/dashboard/cuenta/servicio", text: "Servicio técnico" }, { href: "/dashboard/cuenta", text: "Cuenta" }];

/** Title and sections of Ajustes. */
export default function SettingsHeader({ current }: { current: "Mi negocio" | "Servicio técnico" | "Cuenta" }) {
  return <>
    <div className="flex min-w-0 items-center gap-4"><span aria-hidden="true" className="grid size-14 shrink-0 place-items-center rounded-2xl bg-[linear-gradient(135deg,#EEF4FF,#D6E2FF)] text-[var(--vy-blue-600)] shadow-[0_12px_24px_-16px_rgba(4,80,229,0.7)]"><SlidersHorizontal className="size-7" /></span>
      <div className="min-w-0"><h1 className="text-3xl font-bold tracking-tight text-[var(--vy-text)] sm:text-4xl">Ajustes</h1><p className="text-base text-[var(--vy-text-muted)]">Los datos de tu negocio y tu cuenta</p></div></div>
    <nav aria-label="Secciones de Ajustes"><ul className="flex w-full max-w-max gap-1 rounded-2xl bg-[#E6ECF8] p-1.5">{SECTIONS.map(item => <li key={item.href}><Link href={item.href} prefetch={false} aria-current={current === item.text ? "page" : undefined}
      className={`flex min-h-11 items-center whitespace-nowrap rounded-xl px-2.5 text-[0.95rem] font-semibold sm:px-4 sm:text-base ${current === item.text ? "bg-white text-[var(--vy-text)] shadow-sm" : "text-[#4A5A7D] hover:text-[var(--vy-text)]"} ${focus}`}>{item.text}</Link></li>)}</ul></nav>
  </>;
}
