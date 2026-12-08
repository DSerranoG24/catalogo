import { useId } from "react";
import type { PublicVariant } from "@/lib/api";
import { cartAvailabilityText } from "@/lib/public-cart-quote.mjs";
import { variantText } from "@/lib/public-store";

/** Native radio buttons: one variant, chosen with the mouse, by touch or with the arrows. The colours are the ones of the page. */
export default function PublicVariantPicker({ variants, selected, onSelect, heading, option, muted }: {
  variants: PublicVariant[]; selected: string; onSelect: (id: string) => void; heading: string; option: string; muted: string;
}) {
  const name = useId();
  const samePrice = variants.every(variant => variant.price === variants[0]!.price);
  return (
    <fieldset data-variant-picker className="mt-6 min-w-0">
      <legend className={`text-xs font-semibold uppercase ${heading}`}>{variants.length > 1 ? "Elige una opción" : "Opción"}</legend>
      <div className="mt-3 flex flex-wrap gap-2">
        {variants.map(variant => (
          <label key={variant.id} className={`relative flex min-h-11 max-w-full cursor-pointer flex-col justify-center rounded-lg border px-3 py-2 text-sm has-checked:outline-2 has-checked:outline-[var(--catalog-focus,currentColor)] has-focus-visible:outline-4 ${option}`}>
            <input type="radio" name={name} value={variant.id} checked={variant.id === selected} onChange={() => onSelect(variant.id)} className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0" />
            <span className="font-semibold wrap-anywhere">{variantText(variants, variant.id)}</span>
            {variants.length > 1 && (!samePrice || variant.availability !== "AVAILABLE") && (
              <span className={`text-xs tabular-nums ${muted}`}>{[samePrice ? null : `$${variant.price.toLocaleString("es-CO")}`, variant.availability === "AVAILABLE" ? null : cartAvailabilityText(variant)].filter(Boolean).join(" · ")}</span>
            )}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
