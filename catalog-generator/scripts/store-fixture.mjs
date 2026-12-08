// The reads of Catálogo (C-6) for the suites that only look at its design or its banners: a store and the references of its inventory.
const profile = ["description", "logoUrl", "nit", "quotationTerms", "whatsappPhone", "whatsappMessage", "phone", "address", "businessHours", "instagramUrl", "facebookUrl", "tiktokUrl", "email", "mapUrl", "themePreset", "layoutPreset", "archivedAt"];
export const storeOf = catalog => ({ ...Object.fromEntries(profile.map(key => [key, null])), ...catalog, published: catalog.active && !catalog.archivedAt, missing: catalog.whatsappPhone ? [] : ["WHATSAPP"] });
const row = ({ id, name }) => ({ id, name, category: null, imageUrl: null, featured: false, store: { visible: true, reasons: [] }, variantCount: 1, visibleVariants: 1, offerVariants: 0, lowVariants: 0, outVariants: 0, availability: "AVAILABLE", price: { min: "1000", max: "1000", listPrice: null, offerEndsOn: null } });
/** The answer for a path after /api or /api/backend, or null when it is not a read of Catálogo. */
export function storeRead(path, search, catalog, products = []) {
  if (path === "/store") return { result: { store: catalog && storeOf(catalog) } };
  if (path === "/store/products") {
    const found = products.filter(product => product.name.includes(search.get("q") ?? "")).slice(0, 24);
    return { result: { counts: { all: products.length, visible: products.length, hidden: 0, noPhoto: 0, noPrice: 0, offer: 0, featured: 0 }, products: found.map(row), total: found.length, page: 1, pageSize: 24, hasMore: false } };
  }
  if (path === "/store/featured") return { result: { products: [], limit: 5, minimum: 3 } };
  if (path === "/store/categories") return { result: { categories: [], withoutCategory: { productCount: products.length, visibleCount: products.length } } };
  if (path === "/inventory/categories") return { result: { categories: [] } };
  if (path === "/store/preview") {
    const business = Object.fromEntries(Object.entries(storeOf(catalog)).filter(([key]) => !["id", "active", "published", "missing", "nit", "quotationTerms", "archivedAt"].includes(key)));
    return { result: { catalog: { ...business, source: "INVENTORY", categories: [], products: [], featuredProductIds: [], banners: [] } } };
  }
  return null;
}
