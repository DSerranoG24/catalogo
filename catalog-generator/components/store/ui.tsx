"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useInventoryCommand, focus } from "@/components/inventory-v2/shared";
import type { useSafeCommand } from "@/components/common/useSafeCommand";

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const panel = "rounded-3xl bg-white p-4 shadow-[0_24px_60px_-40px_rgba(1,28,79,0.55)] sm:p-6";
export const heading = "text-lg font-bold text-[var(--vy-text)]";
export type StoreCommand = ReturnType<typeof useInventoryCommand>;
export type Command = ReturnType<typeof useSafeCommand>;

/** On/off switch of 44 px. Its name is `label`; the text beside it says the state, so the colour is never alone. */
export function Switch({ checked, label, busy = false, onToggle, describedBy }: { checked: boolean; label: string; busy?: boolean; onToggle: () => void; describedBy?: string }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} aria-describedby={describedBy} aria-disabled={busy} onClick={() => { if (!busy) onToggle(); }} className={`grid h-11 w-14 shrink-0 place-items-center rounded-full ${busy ? "opacity-60" : ""} ${focus}`}>
    <span aria-hidden="true" className={`flex h-7 w-12 items-center rounded-full border-2 px-0.5 ${checked ? "justify-end border-[var(--vy-blue-600)] bg-[var(--vy-blue-600)]" : "justify-start border-[#7A879F] bg-white"}`}><span className={`size-4.5 rounded-full ${checked ? "bg-white" : "bg-[#7A879F]"}`} /></span>
  </button>;
}

/** The width of an element, for the scale of the preview. */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null), [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => { if (entry) setWidth(entry.contentRect.width); });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="space-y-3 rounded-2xl border border-dashed border-[var(--vy-border)] px-4 py-8 text-center text-sm text-[var(--vy-text-muted)]">{children}</div>;
}
