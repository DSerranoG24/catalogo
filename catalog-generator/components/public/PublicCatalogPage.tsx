"use client";

import PublicCatalogCartLink from "./PublicCatalogCartLink";
import LegalLinks from "@/components/legal/LegalLinks";

import dynamic from "next/dynamic";
import { startTransition, use, useDeferredValue, useEffect, useState, type ComponentType } from "react";
import { PublicCatalog, PublicProduct, rememberPublicCatalogTemplate } from "@/lib/api";
import EditorialTemplate from "@/components/public/EditorialTemplate";
import { ProductSortOrder } from "@/components/public/PublicProductToolbar";
import FloatingWhatsAppButton from "@/components/public/FloatingWhatsAppButton";
import TechnologyTemplate from "@/components/public/TechnologyTemplate";
import FashionTemplate from "@/components/public/FashionTemplate";
import BeautyTemplate from "@/components/public/BeautyTemplate";
import GlamourTemplate from "@/components/public/GlamourTemplate";
import { CatalogTemplateId, normalizeCatalogTemplate } from "@/lib/catalogTemplates";
import { PublicCatalogTemplateProps } from "@/components/public/PublicCatalogTemplateProps";
import type { CatalogThemeStyle } from "@/lib/catalog-theme";
import themeStyles from "./catalog-theme.module.css";
import { matchesStoreSearch } from "@/lib/public-search";
import { StorePreviewContext } from "./store-preview";
import { validPublicCategory } from "@/lib/public-category";
import { CATALOG_CART, VARIANT_CART, parsePublicCart, publicCartQuantities, serializePublicCart, setPublicCartQuantity, type PublicCart } from "@/lib/public-cart.mjs";

// Only the stores that use it download it (M-1).
const TecnologicaTemplate = dynamic(() => import("@/components/public/TecnologicaTemplate"));

const templateComponents: Record<Exclude<CatalogTemplateId, "TECNOLOGICA">, ComponentType<PublicCatalogTemplateProps>> = {
  TECH: TechnologyTemplate,
  FASHION: FashionTemplate,
  BEAUTY: BeautyTemplate,
  GLAMOUR: GlamourTemplate,
};

export default function PublicCatalogPage({ publicId, initialCatalog: catalog, themeStyle, initialCategory = "" }: { publicId: string; initialCatalog: PublicCatalog; themeStyle?: CatalogThemeStyle; initialCategory?: string }) {
  // In the store from the inventory the cart keeps variants: the only one of a product, or the one chosen in its page.
  const fromInventory = catalog.source === "INVENTORY", cartVersion = fromInventory ? VARIANT_CART : CATALOG_CART;
  const preview = use(StorePreviewContext), design = catalog.design;
  const [cart, setCart] = useState<PublicCart>({ version: cartVersion, items: {} });
  const [cartReady, setCartReady] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState(() => validPublicCategory(catalog.categories, initialCategory));
  const [searchQuery, setSearchQuery] = useState("");
  // M-1, only in the store with its own brand: the phone and the offers.
  const [model, setModel] = useState(""), [onlyOffers, setOnlyOffers] = useState(false);
  const [sortOrder, setSortOrder] = useState<ProductSortOrder>("store");
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [page, setPage] = useState(1);
  const cartStorageKey = `catalogo-cart-${publicId}`;

  useEffect(() => {
    const restore = () => {
      const values = new URLSearchParams(window.location.search).getAll("category");
      setSelectedCategory(validPublicCategory(catalog.categories, values.length === 1 ? values[0] : null));
      setPage(1);
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [catalog.categories]);

  function selectCategory(categoryId: string) {
    const category = validPublicCategory(catalog.categories, categoryId);
    setSelectedCategory(category); setPage(1);
    const url = new URL(window.location.href);
    if (category) url.searchParams.set("category", category); else url.searchParams.delete("category");
    url.hash = "productos";
    window.history.pushState(null, "", url);
    const show = () => document.getElementById("productos")?.scrollIntoView({ behavior: "auto" });
    // There the list takes the place of the sections: first it is drawn.
    if (!design) show(); else { setModel(""); setOnlyOffers(false); if (category) requestAnimationFrame(show); }
  }

  useEffect(() => {
    if (!catalog || preview) return;
    try {
      const storedCart = sessionStorage.getItem(cartStorageKey);
      if (storedCart) {
          const restored = parsePublicCart(storedCart, cartVersion);
          startTransition(() => { setCart(restored); setCartReady(true); });
      } else {
        startTransition(() => setCartReady(true));
      }
    } catch {
      sessionStorage.removeItem(cartStorageKey);
      startTransition(() => setCartReady(true));
    } finally {
      if (!sessionStorage.getItem(cartStorageKey)) {
        startTransition(() => setCartReady(true));
      }
    }
  }, [cartStorageKey, cartVersion, catalog, preview]);

  useEffect(() => {
    if (cartReady) sessionStorage.setItem(cartStorageKey, serializePublicCart(cart));
  }, [cart, cartReady, cartStorageKey]);

  useEffect(() => {
    if (!preview) rememberPublicCatalogTemplate(publicId, catalog.template);
  }, [publicId, catalog.template, preview]);

  const fits = model ? new Set(design?.phones?.models.find(item => item.name === model)?.productIds) : null;
  const inOffer = (product: PublicProduct) => product.regularPrice !== null || product.hasOffer === true;
  const filteredProducts = [...(catalog?.products ?? [])]
    .filter(product => (!selectedCategory || product.categoryId === selectedCategory) && matchesStoreSearch(product, deferredSearchQuery) && (!fits || fits.has(product.id)) && (!onlyOffers || inOffer(product)))
    .sort((left, right) => {
      if (sortOrder === "price-asc") return left.price - right.price;
      if (sortOrder === "price-desc") return right.price - left.price;
      if (sortOrder === "name-asc") return left.name.localeCompare(right.name, "es");
      return 0;
    });
  const pageSize = 20;
  const pageCount = Math.max(1, Math.ceil(filteredProducts.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageProducts = filteredProducts.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const inCart = publicCartQuantities(cart);
  const quantities = fromInventory ? Object.fromEntries(catalog.products.flatMap(product => product.variantId && inCart[product.variantId] ? [[product.id, inCart[product.variantId]]] : [])) : inCart;
  const cartCount = Object.values(inCart).reduce((sum, quantity) => sum + quantity, 0);
  // The list does not bring the price of each variant: the cart keeps the one the buyer saw and its page checks it.
  const cartTotal = fromInventory ? Object.values(cart.items).reduce((sum, item) => sum + (item.unitPrice ?? 0) * item.quantity, 0)
    : catalog.products.reduce((sum, product) => sum + product.price * (inCart[product.id] ?? 0), 0);

  function changeQuantity(product: PublicProduct, delta: number) {
    const id = product.variantId ?? product.id;
    setCart(current => setPublicCartQuantity(current, { id, price: product.price }, Math.max(0, Math.min(99, (current.items[id]?.quantity ?? 0) + delta))));
  }

  const templateProps = {
    catalog,
    products: pageProducts,
    totalProducts: filteredProducts.length,
    searchQuery,
    sortOrder,
    onSearchChange: (value: string) => {
      setSearchQuery(value);
      setPage(1);
    },
    onSortChange: (value: ProductSortOrder) => {
      setSortOrder(value);
      setPage(1);
    },
    page: currentPage,
    pageCount,
    onPageChange: setPage,
    quantities,
    categories: catalog.categories,
    selectedCategory,
    onSelectCategory: selectCategory,
    onAdd: (product: PublicProduct) => changeQuantity(product, 1),
  };
  if (design) return <main style={themeStyle} data-catalog-themed="true" className={`${themeStyles.root} min-h-screen`}>
    <TecnologicaTemplate {...templateProps} design={design} cartCount={cartCount} hasOffers={catalog.products.some(inOffer)} model={model} onlyOffers={onlyOffers}
      onSelectModel={name => { setModel(name); setPage(1); }} onSelectOffers={on => { setOnlyOffers(on); setPage(1); }} />
  </main>;
  const templateId = normalizeCatalogTemplate(catalog.template);
  const Template = templateId === "TECNOLOGICA" ? TechnologyTemplate : templateComponents[templateId] ?? EditorialTemplate;

  return (
    <main style={themeStyle} data-catalog-themed={themeStyle ? "true" : undefined} className={`${themeStyles.root} min-h-screen pb-12 bg-[var(--catalog-background)] text-[var(--catalog-text)]`}>
      <PublicCatalogCartLink publicId={publicId} template={templateId} cartCount={cartCount} cartTotal={cartTotal} />
      <Template {...templateProps} />
      <footer className="border-t border-[var(--catalog-border-subtle,#dce4dc)] px-5 py-5 text-center text-xs text-[var(--catalog-text-muted,#849087)]"><p>Catálogo compartido por su vendedor</p><div className="mt-2 text-[var(--catalog-text,#263b31)]"><LegalLinks /></div></footer>
      <FloatingWhatsAppButton catalog={catalog} />
    </main>
  );
}
