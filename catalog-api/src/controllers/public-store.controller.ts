import { Request, Response } from "express";
import { findDesignData, findStoreCatalog, findStoreReference, findStoreReferences, quoteVariantCart } from "../repositories/public-store.repository";
import { storeQuoteSchema } from "../schemas/order.schema";
import { bogotaToday } from "../services/expense-dates";
import { assertSeenPrices, cartPaths, cartQuoteView, productPage, productPaths, StoreCartError, storePage, storePaths, storeUpdated, storeView, type SignedUrl, type StoreReferenceWithVariants } from "../services/public-store";
import { hasOwnBrand } from "../services/store-brand";
import { createProductImageSignedUrls, createThumbnailSignedUrls } from "../services/storage.service";

export function sendStoreCartError(res: Response, error: StoreCartError) {
  return res.status(error.status).set("Cache-Control", "no-store").json({ success: false, code: error.code, message: error.message, ...error.detail });
}

/** Public store read from the inventory (docs/catalog-contract.md, 4.1). Since C-8 it is the only one. */
export function makePublicStoreController(deps = {
  catalog: findStoreCatalog, references: findStoreReferences, reference: findStoreReference, design: (ownerId: string, brand: unknown, references: StoreReferenceWithVariants[]) => findDesignData(ownerId, brand, references), quote: quoteVariantCart,
  signAll: (paths: string[]) => createProductImageSignedUrls(paths), signThumbnails: (paths: string[]) => createThumbnailSignedUrls(paths), today: () => bogotaToday(),
}) {
  const lookup = (urls: Map<string, string>): SignedUrl => path => urls.get(path) ?? null;
  /** P-1: the cards, the cart and the logo are small (a banner has no thumbnail, so it goes whole). Only the page of a product needs the large photos. */
  const small = async (paths: string[]) => lookup(await deps.signThumbnails(paths));
  const notFound = (res: Response, message: string) => res.status(404).json({ success: false, message });
  return {
    /** The whole store. `?view=store` answers only the business and the design: what the cart needs besides its quote. */
    async store(req: Request, res: Response) {
      try {
        const catalog = await deps.catalog(req.params.publicId as string);
        if (!catalog) return notFound(res, "Catálogo no encontrado");
        if (req.query.view === "store") return res.json({ success: true, catalog: storeView(catalog, await small(catalog.logoUrl ? [catalog.logoUrl] : [])) });
        const references = await deps.references(catalog.userId);
        const [url, data] = await Promise.all([small(storePaths(catalog, references)), hasOwnBrand(catalog) ? deps.design(catalog.userId, catalog.brand, references) : null]);
        return res.json({ success: true, catalog: storePage(catalog, references, deps.today(), url, data) });
      } catch { return res.status(500).json({ success: false, message: "No se pudo cargar el catálogo" }); }
    },
    async product(req: Request, res: Response) {
      try {
        const catalog = await deps.catalog(req.params.publicId as string);
        if (!catalog) return notFound(res, "Catálogo no encontrado");
        const reference = await deps.reference(catalog.userId, req.params.productId as string);
        if (!reference) return notFound(res, "Producto no encontrado");
        const paths = productPaths(catalog, reference), [large, url] = await Promise.all([deps.signAll(paths).then(lookup), small(paths)]);
        const product = productPage(reference, deps.today(), large, url);
        if (!product) return notFound(res, "Producto no encontrado");
        return res.json({ success: true, catalog: storeView(catalog, url), product });
      } catch { return res.status(500).json({ success: false, message: "No se pudo cargar el producto" }); }
    },
    async quote(req: Request, res: Response) {
      const parsed = storeQuoteSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ success: false, message: "Revisa los productos y cantidades" });
      try {
        // Products of the catalog: a page opened before the store read the inventory.
        const items = parsed.data.items.flatMap(item => "inventoryItemId" in item ? [item] : []);
        if (!items.length) throw storeUpdated();
        const day = deps.today(), cart = await deps.quote(req.params.publicId as string, items, day);
        // Without photos the buyer can still order.
        const url = await small(cartPaths(cart)).catch((): SignedUrl => () => null);
        assertSeenPrices(cart, day, url);
        return res.set("Cache-Control", "no-store").json({ success: true, quote: cartQuoteView(cart, day, url) });
      } catch (error) {
        if (error instanceof StoreCartError) return sendStoreCartError(res, error);
        if (error instanceof Error && error.message === "CATALOG_NOT_FOUND") return notFound(res, "Catálogo no encontrado");
        return res.status(500).json({ success: false, message: "No se pudo cotizar el carrito" });
      }
    },
  };
}
export const publicStoreController = makePublicStoreController();
