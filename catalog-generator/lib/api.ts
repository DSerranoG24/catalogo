import { useSyncExternalStore } from "react";
import type { StoredCatalogTemplate } from "@/lib/catalogTemplates";

export type Session = {
  user: {
    id: string;
    email: string;
    name: string | null;
  };
};

export type Catalog = {
  id: string;
  publicId: string;
  name: string;
  slug: string;
  description: string | null;
  logoUrl: string | null;
  nit: string | null;
  quotationTerms: string | null;
  whatsappPhone: string | null;
  whatsappMessage: string | null;
  phone: string | null;
  address: string | null;
  businessHours: string | null;
  instagramUrl: string | null;
  facebookUrl: string | null;
  tiktokUrl: string | null;
  email: string | null;
  mapUrl: string | null;
  template: StoredCatalogTemplate;
  themePreset?: string | null;
  layoutPreset?: string | null;
  active: boolean;
  archivedAt: string | null;
};

export type OrderStatus = "PENDING" | "CONFIRMED" | "COMPLETED" | "CANCELLED";

export type Category = {
  id: string;
  name: string;
  slug: string;
  imageUrl: string | null;
  position: number;
};

export type ProductReview = {
  id: string;
  displayName: string | null;
  rating: number;
  comment: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  createdAt: string;
  product: { id: string; name: string };
};

export type PublicProductReview = Pick<ProductReview, "id" | "displayName" | "rating" | "comment" | "createdAt">;

export type ProductImage = {
  id: string;
  url: string;
  alt: string | null;
};

export type Product = {
  updatedAt: string;
  featured: boolean;
  needsCompletion: boolean;
  id: string;
  catalogId: string;
  categoryId: string | null;
  name: string;
  slug: string;
  description: string | null;
  brand: string | null;
  model: string | null;
  sku: string | null;
  price: number;
  salePrice: number | null;
  saleStartsAt: string | null;
  saleEndsAt: string | null;
  stock: number;
  active: boolean;
  category: Category | null;
  images: ProductImage[];
};

export type ProductPage = {
  needsCompletionCount: number;
  products: Product[];
  page: number;
  pageSize: number;
  totalProducts: number;
  totalFiltered: number;
  totalPages: number;
};

export type ProductSuggestion = Pick<Product, "id" | "name" | "sku" | "brand" | "model" | "categoryId" | "description">;

export type PublicProduct = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  brand: string | null;
  model: string | null;
  categoryId: string | null;
  category: Pick<Category, "id" | "name"> | null;
  price: number;
  regularPrice: number | null;
  discountPercent: number | null;
  saleEndsAt: string | null;
  images: ProductImage[];
  /** The state of the stock, never the number. Missing in an API older than C-1. */
  availability?: PublicAvailability;
  // Only in the store read from the inventory (C-4), where a product is a reference.
  /** Its variants have different prices: `price` is the lowest one. */
  priceFrom?: boolean;
  hasOffer?: boolean;
  /** Last day of the offer (Bogotá, included). */
  offerEndsOn?: string | null;
  /** What is added to the cart; null: the buyer chooses in the page of the product. */
  variantId?: string | null;
  /** C-6: the labels of the variants shown, for the search of the store. */
  variantLabels?: string[];
  variants?: PublicVariant[];
};

export type PublicAvailability = "AVAILABLE" | "LOW" | "OUT";
export type PublicVariant = Pick<PublicProduct, "id" | "images" | "price" | "regularPrice" | "discountPercent" | "saleEndsAt" | "offerEndsOn"> & { label: string | null; availability: PublicAvailability };

export type PublicCatalogBanner = {
  id: string;
  title: string;
  subtitle: string | null;
  imageUrl: string;
  linkType: "PRODUCT" | "CATEGORY" | "EXTERNAL";
  linkValue: string;
  position: number;
};

export type PublicCatalog = Pick<
  Catalog,
  | "publicId"
  | "name"
  | "slug"
  | "description"
  | "logoUrl"
  | "whatsappPhone"
  | "whatsappMessage"
  | "phone"
  | "address"
  | "businessHours"
  | "instagramUrl"
  | "facebookUrl"
  | "tiktokUrl"
  | "email"
  | "mapUrl"
  | "template"
  | "themePreset"
  | "layoutPreset"
> & {
  /** C-4: the store read from the inventory. Without it, the products of the catalog. */
  source?: "INVENTORY";
  categories: Category[];
  products: PublicProduct[];
  featuredProducts: PublicProduct[];
  banners: PublicCatalogBanner[];
};

export function rememberPublicCatalogTemplate(publicId: string, template: Catalog["template"]) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(`catalogo-template-${publicId}`, template);
  } catch {
    // The public page still renders normally when storage is unavailable.
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function slugify(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function getSession(): Session | null {
  if (typeof window === "undefined") return null;

  const storedSession = window.localStorage.getItem("catalogo-session");
  if (!storedSession) return null;
  const session = parseSession(storedSession);
  if (!session) {
    window.localStorage.removeItem("catalogo-session");
  }
  return session;
}

function parseSession(value: string): Session | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null || "token" in parsed) return null;
    const user = "user" in parsed ? parsed.user : null;
    if (typeof user !== "object" || user === null) return null;
    if (
      !("id" in user) || typeof user.id !== "string" ||
      !("email" in user) || typeof user.email !== "string" ||
      !("name" in user) || (typeof user.name !== "string" && user.name !== null)
    ) return null;
    return { user: { id: user.id, email: user.email, name: user.name } };
  } catch {
    return null;
  }
}

function subscribeToSession(onChange: () => void) {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener("storage", onChange);
  window.addEventListener("catalogo-session-change", onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener("catalogo-session-change", onChange);
  };
}

function getStoredSession() {
  return typeof window === "undefined"
    ? null
    : window.localStorage.getItem("catalogo-session");
}

export function useStoredSession(): Session | null {
  const storedSession = useSyncExternalStore(
    subscribeToSession,
    getStoredSession,
    () => null
  );
  return storedSession ? parseSession(storedSession) : null;
}

export function saveSession(session: Session) {
  window.localStorage.setItem("catalogo-session", JSON.stringify({ user: session.user }));
  window.dispatchEvent(new Event("catalogo-session-change"));
}

export function clearSession({ waitForServer = false }: { waitForServer?: boolean } = {}) {
  const clearMetadata = () => {
    window.localStorage.removeItem("catalogo-session");
    window.dispatchEvent(new Event("catalogo-session-change"));
  };
  if (!waitForServer) clearMetadata();
  return fetch("/api/backend/auth/logout", { method: "POST", credentials: "same-origin" })
    .then(response => {
      if (response.ok && waitForServer) clearMetadata();
      return response.ok;
    }, () => false);
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers);

  if (options.body && !(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(`/api/backend${path}`, {
      ...options,
      headers,
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new Error("No se pudo conectar con la API. Comprueba que esté iniciada.");
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(
      payload?.message ?? "La solicitud no pudo completarse.",
      response.status,
      typeof payload?.error === "string" ? payload.error : undefined,
      payload
    );
  }

  return payload as T;
}

export async function publicApiRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const baseUrl = process.env.NEXT_PUBLIC_CATALOG_API_URL ?? "http://localhost:3000/api";
  const parsedBaseUrl = new URL(baseUrl);
  if (process.env.NODE_ENV === "production" && parsedBaseUrl.protocol !== "https:") {
    throw new Error("La API pública requiere una URL HTTPS.");
  }

  const headers = new Headers(options.headers);
  if (options.body && !(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl.replace(/\/$/, "")}${path}`, {
      ...options,
      headers,
      credentials: "omit",
      cache: "no-store",
    });
  } catch {
    throw new Error("No se pudo conectar con el servicio del catálogo.");
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(payload?.message ?? "La solicitud no pudo completarse.", response.status, typeof payload?.code === "string" ? payload.code : undefined, payload);
  }
  return payload as T;
}
