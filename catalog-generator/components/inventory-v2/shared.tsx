"use client";

import Link from "next/link";
import { useCallback, type ReactNode } from "react";
import { ImageIcon, Package } from "lucide-react";
import { useSafeCommand, type SafeCommand } from "@/components/common/useSafeCommand";
import { inventoryFailure, type Tone } from "@/lib/inventory-v2-ui.mjs";

export const focus = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--vy-blue-600)]";
export const primary = `inline-flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-[var(--vy-blue-600)] px-5 font-semibold text-white shadow-[0_16px_30px_-18px_rgba(4,80,229,0.9)] hover:bg-[var(--vy-blue-700)] disabled:bg-[#A9B5CC] disabled:shadow-none ${focus}`;
export const secondary = `inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#A9B5CC] bg-white px-4 font-semibold text-[var(--vy-text)] hover:bg-[var(--vy-surface-soft)] disabled:text-[var(--vy-text-subtle)] ${focus}`;
export const ghost = `inline-flex min-h-11 items-center gap-1.5 rounded-xl px-2 font-semibold text-[var(--vy-blue-600)] hover:bg-[#E8EFFE] disabled:text-[var(--vy-text-subtle)] ${focus}`;
export const field = `min-h-11 w-full min-w-0 rounded-xl border border-[var(--vy-field-border)] bg-white px-3 text-[var(--vy-text)] ${focus}`;
export const label = "grid min-w-0 gap-1 text-sm font-medium text-[var(--vy-text)]";
export const TONES: Record<Tone, string> = {
  ok: "bg-[#ECFDF3] text-[#067647] border-[#ABEFC6]",
  low: "bg-[#FFF6ED] text-[#B93815] border-[#F9DBAF]",
  out: "bg-[#FEF3F2] text-[#B42318] border-[#FECDCA]",
  muted: "bg-[var(--vy-surface-soft)] text-[var(--vy-text-muted)] border-[var(--vy-border)]",
};

/** Error of an inventory action: title and detail in Spanish, with the matching action. Never a raw code. */
export function Notice({ title, detail, children }: { title: string; detail: string; children?: ReactNode }) {
  return <div role="alert" className="space-y-2 rounded-2xl border border-[#F4C7C2] bg-[#FEF3F2] p-4 text-sm text-[#7A271A]">
    <p className="font-semibold text-[#B42318]">{title}</p><p>{detail}</p>
    {children && <div className="flex flex-wrap gap-2">{children}</div>}
  </div>;
}

/**
 * useSafeCommand with the inventory failures: one operationId per intention, kept by «Reintentar»; a new requestId on
 * every send. `failureView` renders the failure with «Reintentar», «Recargar» (onReload) or «Iniciar sesión». `onRetry` replaces
 * the plain resend when an action has several steps (it resumes them; each step keeps its operationId).
 */
export function useInventoryCommand(onReload?: () => void, onRetry?: () => void) {
  const command = useSafeCommand(inventoryFailure);
  const send = useCallback((next: Omit<SafeCommand, "withRequestId" | "method"> & { method?: SafeCommand["method"]; withRequestId?: boolean }, onSuccess?: (reply: unknown) => Promise<void> | void) =>
    command.run({ method: "POST", withRequestId: true, ...next }, onSuccess), [command]);
  const failure = command.failure;
  const failureView = failure ? <Notice title={failure.title} detail={failure.detail}>
    {failure.action === "retry" && <button type="button" onClick={() => { if (onRetry) onRetry(); else void command.retry(); }} className={`${secondary} border-[var(--vy-blue-600)] text-[var(--vy-blue-700)]`}>Reintentar</button>}
    {failure.action === "reload" && onReload && <button type="button" onClick={() => { command.clearFailure(); onReload(); }} className={secondary}>Recargar</button>}
    {failure.action === "login" && <Link href="/login" className={secondary}>Iniciar sesión</Link>}
    {failure.action !== "retry" && failure.action !== "login" && <button type="button" onClick={() => command.clearFailure()} className={secondary}>Entendido</button>}
  </Notice> : null;
  return { ...command, send, failureView };
}

/** Photo of a product or variant (signed URL from the API), or an icon. */
export function Thumb({ url, size = "size-14", alt = "" }: { url: string | null; size?: string; alt?: string }) {
  return <span className={`grid ${size} shrink-0 place-items-center overflow-hidden rounded-2xl bg-[linear-gradient(135deg,#EEF4FF,#E0EAFF)] text-[var(--vy-blue-600)]`}>
    {/* eslint-disable-next-line @next/next/no-img-element -- signed private URLs of the API; next/image would need every Storage host configured. */}
    {url ? <img loading="lazy" decoding="async" src={url} alt={alt} className="size-full object-cover" /> : alt ? <ImageIcon aria-hidden="true" className="size-6" /> : <Package aria-hidden="true" className="size-6" />}
  </span>;
}

export function Pill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold ${TONES[tone]}`}>{children}</span>;
}
