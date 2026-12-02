"use client";

import { useEffect, useRef, useState } from "react";
import { formatPesos } from "@/lib/pos-ui.mjs";
import { formatCopCompact } from "@/lib/dashboard-ui.mjs";

/** Candidates, best first: the full amount at the card size, a size smaller, then the short form of Inicio («$ 1,9 M»). */
const STEPS = [
  { size: "text-3xl", compact: false },
  { size: "text-2xl", compact: false },
  { size: "text-3xl", compact: true },
  { size: "text-2xl", compact: true },
] as const;

/**
 * An amount that never wraps (Cartera F2-4c, Inventario I-3): it measures each candidate in hidden probes and shows the first that fits the width
 * of its box (ResizeObserver, also when the web font arrives). The short form keeps the full amount for screen readers
 * and in the tooltip.
 */
export default function FitAmount({ value, className = "", figure }: { value: string; className?: string; figure?: string }) {
  const box = useRef<HTMLParagraphElement>(null);
  const probes = useRef<(HTMLSpanElement | null)[]>([]);
  const [step, setStep] = useState(0);
  const full = formatPesos(value), short = formatCopCompact(value);
  useEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      // Fractional widths with a pixel of margin: scrollWidth rounds and let a 154.05 px amount into a 153 px box.
      const width = element.getBoundingClientRect().width - 1;
      const index = probes.current.findIndex(probe => probe !== null && probe.getBoundingClientRect().width <= width);
      setStep(index === -1 ? STEPS.length - 1 : index);
    };
    let frame = 0;
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    for (const probe of probes.current) if (probe) observer.observe(probe);
    window.addEventListener("resize", schedule);
    void document.fonts?.ready.then(schedule);
    return () => { observer.disconnect(); window.removeEventListener("resize", schedule); cancelAnimationFrame(frame); };
  }, [full, short]);
  const shown = STEPS[step];
  return <p ref={box} data-fit-amount={figure} data-amount-form={shown.compact ? "short" : "full"} title={shown.compact ? full : undefined}
    className={`relative overflow-hidden whitespace-nowrap text-3xl font-bold leading-tight ${className}`}>
    {/* Size and letter spacing live on each span: an inherited «tracking-tight» would follow the shown size and skew the probes. */}
    <span aria-hidden={shown.compact || undefined} className={`${shown.size} tracking-tight`}>{shown.compact ? short : full}</span>
    {shown.compact && <span className="sr-only">{full}</span>}
    {STEPS.map((candidate, index) => <span key={index} ref={element => { probes.current[index] = element; }} aria-hidden="true"
      className={`pointer-events-none invisible absolute left-0 top-0 inline-block whitespace-nowrap tracking-tight ${candidate.size}`}>{candidate.compact ? short : full}</span>)}
  </p>;
}
