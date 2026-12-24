"use client";

import Image from "next/image";
import Link from "next/link";
import { startTransition, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PublicCatalog, PublicProduct, rememberPublicCatalogTemplate } from "@/lib/api";
import FloatingWhatsAppButton from "@/components/public/FloatingWhatsAppButton";
import type { CatalogThemeStyle } from "@/lib/catalog-theme";
import themeStyles from "./catalog-theme.module.css";
import brandStyles from "./brand-pages.module.css";
import { CATALOG_CART, VARIANT_CART, parsePublicCart, serializePublicCart, setPublicCartQuantity } from "@/lib/public-cart.mjs";
import { cartAvailabilityText } from "@/lib/public-cart-quote.mjs";
import { MANY_VARIANTS } from "@/lib/public-search";
import { initialVariant } from "@/lib/public-store";
import { publicWhatsAppHref } from "@/lib/public-whatsapp";
import PublicVariantPicker, { usePickerZone } from "./PublicVariantPicker";

export default function PublicProductDetailPage({
  publicId,
  initialCatalog: catalog,
  initialProduct: product,
  themeStyle,
}: {
  publicId: string;
  initialCatalog: PublicCatalog;
  initialProduct: PublicProduct;
  themeStyle?: CatalogThemeStyle;
}) {
  const router = useRouter();
  // Store from the inventory: the price, the photos and the stock are the ones of the chosen variant, which is what the cart keeps.
  const variants = product.variants;
  // C-9: with many, the buyer chooses; until then the page shows the product, with its lowest price.
  const [variantId, setVariantId] = useState(() => variants && variants.length <= MANY_VARIANTS ? initialVariant(variants).id : null);
  const variant = variants?.find(item => item.id === variantId);
  const choosing = Boolean(variants && !variant), searchField = useRef<HTMLInputElement>(null);
  const shown = variant ?? product, cartVersion = variants ? VARIANT_CART : CATALOG_CART;
  const productName = variants && variant?.label ? `${product.name} · ${variant.label}` : product.name;
  const pickerZone = usePickerZone();
  const [selectedImage, setSelectedImage] = useState(0);
  const [quantity, setQuantity] = useState(0);
  const [added, setAdded] = useState(false);
  const cartStorageKey = `catalogo-cart-${publicId}`;

  useEffect(() => {
    rememberPublicCatalogTemplate(publicId, catalog.template);
  }, [publicId, catalog.template]);

  useEffect(() => {
    try {
      const storedCart = sessionStorage.getItem(cartStorageKey);
      if (!storedCart) return;
      const storedQuantity = parsePublicCart(storedCart, cartVersion).items[shown.id]?.quantity ?? 0;
      startTransition(() => setQuantity(storedQuantity));
    } catch {
      sessionStorage.removeItem(cartStorageKey);
    }
  }, [cartStorageKey, cartVersion, shown.id]);

  function addToOrder() {
    if (choosing) { searchField.current?.focus(); return; }
    let storedCart = parsePublicCart(null, cartVersion);
    try {
      storedCart = parsePublicCart(sessionStorage.getItem(cartStorageKey), cartVersion);
    } catch {
      storedCart = parsePublicCart(null, cartVersion);
    }
    const nextQuantity = Math.min(99, (storedCart.items[shown.id]?.quantity ?? 0) + 1);
    const nextCart = setPublicCartQuantity(storedCart, shown, nextQuantity);
    sessionStorage.setItem(cartStorageKey, serializePublicCart(nextCart));
    setQuantity(nextQuantity);
    setAdded(true);
    router.push(`/c/${encodeURIComponent(publicId)}/carrito`);
  }

  const image = shown.images[selectedImage];
  const isOnSale = shown.regularPrice !== null && shown.discountPercent !== null;
  const isTech = catalog.template === "TECH" || catalog.template === "GRID" || catalog.template === "TECNOLOGICA";
  const isBrand = catalog.template === "TECNOLOGICA";
  const isBeauty = catalog.template === "BEAUTY" || catalog.template === "BOUTIQUE" || catalog.template === "GLAMOUR";
  const isFashion = catalog.template === "FASHION" || catalog.template === "EDITORIAL";
  const surface = isTech ? "bg-[var(--catalog-background,#081421)]" : isBeauty ? "bg-[var(--catalog-background,#fff8f6)]" : isFashion ? "bg-[var(--catalog-background,#f7f2ec)]" : "bg-[var(--catalog-background,#f4f3eb)]";
  const foreground = isTech ? "text-[var(--catalog-text,#e5f2ff)]" : isBeauty ? "text-[var(--catalog-text,#552e48)]" : "text-[var(--catalog-text,#322c29)]";
  const accent = isTech ? "text-[var(--catalog-primary,#56e0c0)]" : isBeauty ? "text-[var(--catalog-primary,#b55271)]" : isFashion ? "text-[var(--catalog-primary,#9a554b)]" : "text-[var(--catalog-primary,#ad553b)]";
  const action = isTech ? "bg-[var(--catalog-primary,#56e0c0)] hover:bg-[var(--catalog-primary-hover,#8af3d8)]" : isBeauty ? "bg-[var(--catalog-primary,#b55271)] hover:bg-[var(--catalog-primary-hover,#98425f)]" : isFashion ? "bg-[var(--catalog-primary,#322c29)] hover:bg-[var(--catalog-primary-hover,#4c3f39)]" : "bg-[var(--catalog-primary,#263b31)] hover:bg-[var(--catalog-primary-hover,#192b22)]";
  // One colour only: with two classes the white one won, and it is not legible on the light button of TECH and GRID (C-9b).
  const onAction = isTech ? "text-[var(--catalog-on-primary,#071421)]" : "text-[var(--catalog-on-primary,#ffffff)]";
  const optionSurface = isTech ? "border-[var(--catalog-border-subtle,#26394a)] bg-[var(--catalog-surface,#0e1d2b)]" : isBeauty ? "border-[var(--catalog-border-subtle,#efd5dd)] bg-[var(--catalog-surface,#ffffff)]" : "border-[var(--catalog-border-subtle,#e5d9d0)] bg-[var(--catalog-surface,#fffaf6)]";
  const bodyText = isTech ? "text-[var(--catalog-text,#e5f2ff)]" : isBeauty ? "text-[var(--catalog-text,#552e48)]" : "text-[var(--catalog-text,#322c29)]";
  const mutedText = isTech ? "text-[var(--catalog-text-muted,#a9bccd)]" : isBeauty ? "text-[var(--catalog-text-muted,#896879)]" : "text-[var(--catalog-text-muted,#766b64)]";

  return (
    <main style={themeStyle} data-catalog-themed={themeStyle ? "true" : undefined} className={`${themeStyles.root} ${isBrand ? brandStyles.page : ""} min-h-screen ${surface} ${foreground}`}>
      <div className="mx-auto max-w-7xl px-5 pb-16 pt-6 sm:px-8 sm:pt-9">
        <Link href={`/c/${encodeURIComponent(publicId)}#productos`} className={`inline-flex min-h-10 items-center gap-2 text-sm font-semibold transition ${isTech ? "text-[var(--catalog-text-muted,#a9bccd)] hover:text-[var(--catalog-primary,#56e0c0)]" : "text-[var(--catalog-text-muted,#41574b)] hover:text-[var(--catalog-primary,#bd4d36)]"}`}>
          <span aria-hidden="true">←</span> Volver a {catalog.name}
        </Link>
        <div className={`mt-5 border-y py-2.5 text-[10px] font-semibold uppercase ${isTech ? "border-[var(--catalog-border-subtle,#26394a)] text-[var(--catalog-text-muted,#a9bccd)]" : "border-[var(--catalog-border-subtle,#e5d9d0)] text-[var(--catalog-text-muted,#766b64)]"}`}>
          <span className="inline-flex items-center gap-2">{catalog.logoUrl && <img decoding="async" src={catalog.logoUrl} alt="" className="size-8 rounded-full bg-[var(--catalog-surface,#ffffff)] object-contain" />}<span>{catalog.name}</span></span><span className="px-2 text-[var(--catalog-primary,#bd4d36)]">/</span><span>{product.category?.name || "Producto"}</span>
        </div>

        <section className="grid gap-8 pb-8 pt-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(320px,0.85fr)] lg:gap-14 lg:pt-10">
          <div className="min-w-0">
            <div className={`${isBrand ? brandStyles.photo : ""} relative aspect-[4/3] overflow-hidden border border-[var(--catalog-border-subtle-alpha-5,color-mix(in_oklab,var(--color-black)_5%,transparent))] ${isTech ? "bg-[var(--catalog-soft,#182c3c)]" : isBeauty ? "bg-[var(--catalog-soft,#f5dfe6)]" : isFashion ? "bg-[var(--catalog-soft,#e9ddd2)]" : "bg-[var(--catalog-soft,#e8e9dc)]"}`}>
              {image ? (
                <Image src={image.url} alt={image.alt || productName} fill unoptimized sizes="(max-width: 1024px) 100vw, 60vw" className="object-cover" priority />
              ) : (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-[image:var(--catalog-art-background,linear-gradient(135deg,transparent_49.5%,rgba(37,72,58,0.08)_50%,transparent_50.5%),linear-gradient(45deg,transparent_49.5%,rgba(37,72,58,0.06)_50%,transparent_50.5%))] bg-[length:44px_44px] px-8 text-center">
                  <span className="max-w-2xl text-balance font-serif text-4xl leading-tight text-[var(--catalog-text,#405549)] sm:text-6xl">{product.name}</span>
                  <span className="text-[10px] font-semibold uppercase text-[var(--catalog-text-muted,#617568)]">Fotografía por añadir</span>
                </div>
              )}
              <span className="absolute bottom-3 left-3 bg-[var(--catalog-surface-alpha-90,color-mix(in_oklab,var(--color-white)_90%,transparent))] px-3 py-2 text-xs font-semibold text-[var(--catalog-text,#263b31)] backdrop-blur-sm">{product.category?.name || "Selección"}</span>
            </div>
            {shown.images.length > 1 && (
              <div className="mt-3 flex gap-2 overflow-x-auto">
                {shown.images.map((item, index) => (
                  <button key={item.id} type="button" onClick={() => setSelectedImage(index)} aria-label={`Ver fotografía ${index + 1}`} aria-pressed={selectedImage === index} className={`relative size-16 shrink-0 overflow-hidden border-2 ${selectedImage === index ? "border-[var(--catalog-border,#bd4d36)]" : "border-transparent"}`}>
                    <Image src={item.thumbUrl ?? item.url} alt={item.alt || `${productName}, foto ${index + 1}`} fill unoptimized sizes="64px" className="object-cover" />
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex min-w-0 flex-col py-1 lg:py-5">
            <p className={`text-xs font-semibold uppercase ${accent}`}>{product.brand || catalog.name}</p>
            <h1 className={`mt-3 text-balance font-serif text-4xl leading-[1.08] sm:text-5xl ${isTech ? "font-sans font-semibold tracking-tight text-[var(--catalog-text,#ffffff)]" : "text-[var(--catalog-text,#322c29)]"}`}>{product.name}</h1>
            {product.model && <p className={`mt-3 text-sm ${isTech ? "text-[var(--catalog-text-muted,#a9bccd)]" : "text-[var(--catalog-text-muted,#68756e)]"}`}>Modelo {product.model}</p>}
            <div className="mt-6 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <p className={`text-2xl font-bold tabular-nums ${isOnSale ? "text-[var(--catalog-danger,#c62828)]" : isTech ? "text-[var(--catalog-text,#ffffff)]" : "text-[var(--catalog-text,#202b27)]"}`}>{choosing && product.priceFrom && "Desde "}${shown.price.toLocaleString("es-CO")}</p>
              {isOnSale && <>
                <p className="text-base tabular-nums text-[var(--catalog-text-muted,#737d77)] line-through">${shown.regularPrice!.toLocaleString("es-CO")}</p>
                <span className="bg-[var(--catalog-danger,#c62828)] px-2 py-1 text-xs font-bold tabular-nums text-[var(--catalog-danger-label,#ffffff)]">-{shown.discountPercent}%</span>
              </>}
            </div>
            {isOnSale && (shown.saleEndsAt || shown.offerEndsOn) && <p className="mt-2 text-xs font-semibold text-[var(--catalog-danger,#b42318)]">Oferta válida hasta {shown.offerEndsOn ? `el ${new Date(`${shown.offerEndsOn}T12:00:00Z`).toLocaleDateString("es-CO", { dateStyle: "long", timeZone: "America/Bogota" })}` : new Date(shown.saleEndsAt!).toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short" })}</p>}
            {shown.availability && <p data-product-availability={shown.availability} aria-live="polite" className={`mt-3 text-sm font-semibold ${bodyText}`}>{cartAvailabilityText(shown)}</p>}
            {/* I-10: the models the chosen variant also fits. */}
            {variant && variant.compatibleModels.length > 0 && <p data-also-fits className={`mt-3 text-sm ${bodyText}`}><span className="font-semibold">También sirve para:</span> {variant.compatibleModels.join(", ")}</p>}
            {variants && (variants.length > 1 || variant?.label) && <PublicVariantPicker variants={variants} selected={variantId} searchField={searchField} onSelect={id => { setVariantId(id); setSelectedImage(0); setAdded(false); }} heading={accent} option={`${optionSurface} ${bodyText}`} muted={mutedText}
              askHref={query => publicWhatsAppHref(catalog.whatsappPhone, `Hola, me interesa ${product.name}. Busqué «${query}» en la tienda y no lo encontré. ¿Lo tienen?`)} />}
            <div className={`my-6 border-y py-5 ${isTech ? "border-[var(--catalog-border-subtle,#26394a)]" : "border-[var(--catalog-border-subtle,#e5d9d0)]"}`}>
              <h2 className={`text-xs font-semibold uppercase ${accent}`}>Detalles</h2>
              <p className={`mt-3 whitespace-pre-line text-sm leading-7 ${isTech ? "text-[var(--catalog-text-muted,#a9bccd)]" : "text-[var(--catalog-text-muted,#756b64)]"}`}>{product.description || "Consulta con la tienda para conocer más detalles de este producto."}</p>
            </div>
            <div className="mt-auto space-y-3">
              <button type="button" onClick={addToOrder} className={`flex min-h-12 w-full items-center justify-center gap-2 px-5 text-sm font-semibold transition ${onAction} ${action}`}>
                {choosing ? "Elige tu modelo" : <>{added ? "Añadir otra unidad" : "Añadir al pedido"}<span aria-hidden="true">+</span></>}
              </button>
              <Link href={quantity > 0 ? `/c/${encodeURIComponent(publicId)}/carrito` : `/c/${encodeURIComponent(publicId)}`} className={`flex min-h-11 items-center justify-center border border-[var(--catalog-border,#aebbb0)] px-5 text-sm font-semibold transition ${isTech ? "text-[var(--catalog-text,#e5f2ff)] hover:bg-[var(--catalog-surface-alpha-70,color-mix(in_oklab,var(--color-white)_10%,transparent))]" : "text-[var(--catalog-text,#31483b)] hover:bg-[var(--catalog-surface-alpha-70,color-mix(in_oklab,var(--color-white)_70%,transparent))]"}`}>
                {quantity > 0 ? `Ver carrito · ${quantity} ${quantity === 1 ? "unidad" : "unidades"}` : "Seguir explorando"}
              </Link>
            </div>
          </div>
        </section>
      </div>
      <FloatingWhatsAppButton catalog={catalog} pickerZone={pickerZone} message={catalog.whatsappMessage?.trim() || `Hola, quisiera más información sobre ${productName}.`} />
    </main>
  );
}
