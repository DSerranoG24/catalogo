import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { PublicVariant } from "@/lib/api";
import { cartAvailabilityText } from "@/lib/public-cart-quote.mjs";
import { MANY_VARIANTS, searchVariants, type FoundVariant } from "@/lib/public-search";
import { variantText } from "@/lib/public-store";

type Props = {
  variants: PublicVariant[]; selected: string | null; onSelect: (id: string) => void; heading: string; option: string; muted: string;
  /** The WhatsApp link to ask for what was not found; null when the store has no WhatsApp. */
  askHref: (query: string) => string | null;
  /** The search, for the page to send the buyer there. */
  searchField: RefObject<HTMLInputElement | null>;
};

/**
 * Native radio buttons: one variant, chosen with the mouse, by touch or with the arrows. The colours are the ones of the page. With more
 * than 12 (C-9), a search, the first 12 with «Ver todas», none chosen until the buyer
 * chooses, and the chosen one always in sight.
 */
export default function PublicVariantPicker(props: Props) {
  const { variants, heading } = props;
  return (
    <fieldset data-variant-picker className="mt-6 min-w-0">
      <legend className={`text-xs font-semibold uppercase ${heading}`}>{variants.length > 1 ? "Elige una opción" : "Opción"}</legend>
      {variants.length > MANY_VARIANTS ? <SearchableOptions {...props} /> : <Options {...props} shown={variants.map(variant => ({ variant, fits: [] }))} />}
    </fieldset>
  );
}

/**
 * Where the selector is, for the WhatsApp button of the page on a phone (C-9b): "near", in sight; "under", also in the strip at the
 * bottom where the button is.
 */
export type PickerZone = "near" | "under" | undefined;
export function usePickerZone(): PickerZone {
  const [inSight, setInSight] = useState(false), [atBottom, setAtBottom] = useState(false);
  useEffect(() => {
    const picker = document.querySelector("[data-variant-picker]");
    if (!picker || typeof IntersectionObserver === "undefined") return;
    const watch = (set: (value: boolean) => void, rootMargin?: string) => {
      const observer = new IntersectionObserver(entries => set(entries.at(-1)!.isIntersecting), { rootMargin });
      observer.observe(picker); return observer;
    };
    const observers = [watch(setInSight), watch(setAtBottom, "-85% 0px 0px 0px")];
    return () => observers.forEach(observer => observer.disconnect());
  }, []);
  return atBottom ? "under" : inSight ? "near" : undefined;
}

/** The price, when the variants do not share it, and the state, when it is not «Disponible». */
function variantNote(variants: PublicVariant[], variant: PublicVariant) {
  const samePrice = variants.every(item => item.price === variants[0]!.price);
  return [samePrice ? null : `$${variant.price.toLocaleString("es-CO")}`, variant.availability === "AVAILABLE" ? null : cartAvailabilityText(variant)].filter(Boolean).join(" · ");
}

function Options({ variants, shown, selected, onSelect, option, muted }: Props & { shown: FoundVariant[] }) {
  const name = useId();
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {shown.map(({ variant, fits }) => {
        const note = variants.length > 1 ? variantNote(variants, variant) : "";
        return (
          <label key={variant.id} className={`relative flex min-h-11 max-w-full cursor-pointer flex-col justify-center rounded-lg border px-3 py-2 text-sm has-checked:outline-2 has-checked:outline-[var(--catalog-focus,currentColor)] has-focus-visible:outline-4 ${option}`}>
            {/* The scroll margins keep the focused one clear of the chosen one, fixed at the top, and of the WhatsApp button. */}
            <input type="radio" name={name} value={variant.id} checked={variant.id === selected} onChange={() => onSelect(variant.id)} className="absolute inset-0 size-full cursor-pointer scroll-mt-28 scroll-mb-28 appearance-none opacity-0" />
            <span className="font-semibold wrap-anywhere">{variantText(variants, variant.id)}</span>
            {note && <span className={`text-xs tabular-nums ${muted}`}>{note}</span>}
            {fits.length > 0 && <span data-variant-fits className={`text-xs wrap-anywhere ${muted}`}>Sirve para {fits.join(", ")}</span>}
          </label>
        );
      })}
    </div>
  );
}

function SearchableOptions(props: Props) {
  const { variants, selected, option, muted, askHref, searchField } = props;
  const id = useId(), list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState(""), [all, setAll] = useState(false);
  const { searching, found } = searchVariants(variants, query);
  const shown = all ? found : found.slice(0, MANY_VARIANTS), hidden = found.length - shown.length;
  const chosen = variants.find(item => item.id === selected), chosenNote = chosen ? variantNote(variants, chosen) : "";
  const href = found.length ? null : askHref(query.trim());
  const count = searching ? `${found.length} ${found.length === 1 ? "resultado" : "resultados"}` : `${found.length} opciones`;

  // Choosing can add a line over the list («También sirve para») and move it: with the keyboard, the chosen one stays clear.
  useEffect(() => {
    const focused = list.current?.querySelector("input:focus-visible");
    focused?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  function showAll() {
    flushSync(() => setAll(true));
    // The button goes away: the focus continues in the first option that was hidden, without choosing it.
    list.current?.querySelectorAll("input")[MANY_VARIANTS]?.focus();
  }

  // On a phone, room below for the WhatsApp button, which is fixed at the bottom.
  return (
    <div className="pb-24 sm:pb-0">
      <p data-variant-chosen className={`sticky top-[env(safe-area-inset-top,0px)] z-10 mt-3 rounded-lg border px-3 py-2 text-sm wrap-anywhere ${option}`}>
        {chosen ? <>Elegida: <span className="font-semibold">{variantText(variants, chosen.id)}</span></> : "Aún no has elegido tu modelo"}
        {chosenNote && <span className={`text-xs tabular-nums ${muted}`}> · {chosenNote}</span>}
      </p>
      <label htmlFor={id} className="mt-4 block text-sm font-semibold">Busca tu modelo</label>
      <input ref={searchField} id={id} type="search" value={query} onChange={event => { setQuery(event.target.value); setAll(false); }}
        maxLength={80} autoComplete="off" autoCapitalize="none" spellCheck={false} enterKeyHint="search" aria-describedby={`${id}-count`}
        className={`mt-2 h-11 w-full scroll-mt-28 scroll-mb-28 rounded-lg border border-[var(--catalog-border,#7f8b82)]! px-3 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--catalog-focus,currentColor)] ${option}`} />
      <p id={`${id}-count`} role="status" data-variant-count className={found.length ? `mt-2 text-xs ${muted}` : "mt-3 text-sm"}>
        {found.length ? `${count}${hidden ? `, se muestran ${shown.length}` : ""}` : `No encontramos ese modelo.${href ? " Escríbenos por WhatsApp." : ""}`}
      </p>
      {href && (
        <a data-variant-ask href={href} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex min-h-11 items-center rounded-lg bg-[#12813f] px-4 text-sm font-semibold text-white transition hover:bg-[#0f7037] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--catalog-focus,#12813f)]">
          Preguntar por WhatsApp
        </a>
      )}
      <div ref={list}>{shown.length > 0 && <Options {...props} shown={shown} />}</div>
      {hidden > 0 && (
        <button type="button" data-variant-all onClick={showAll} className={`mt-3 min-h-11 w-full scroll-mb-28 rounded-lg border px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--catalog-focus,currentColor)] ${option}`}>
          Ver todas ({found.length})
        </button>
      )}
    </div>
  );
}
