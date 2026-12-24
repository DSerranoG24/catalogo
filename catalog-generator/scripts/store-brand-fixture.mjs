import { randomUUID } from "node:crypto";
import { sharp } from "./light-photos-stack.mjs";

// M-1: a store like the one of docs/diseno/voltinix-tienda.html (its categories, its four best sellers, its phones and its logo), written in the local
// disposable database. The photos are the drawings of the design as WebP, so that a capture can be put beside it.
const svg = (body, defs = "", width = 420, height = 420) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 210 210"><defs>${defs}</defs><rect width="210" height="210" fill="#fff"/>${body}</svg>`)).webp({ quality: 82 }).toBuffer();
const gradient = (from, to) => `<linearGradient id="g" x1="0" y1="0" x2=".5" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient>`;
const drawings = {
  case: color => svg(`<rect x="53" y="14" width="104" height="182" rx="24" fill="url(#g)"/><rect x="65" y="26" width="40" height="40" rx="12" fill="#000" opacity=".25"/>`, gradient(color, "#1B3FB0")),
  glass: () => svg('<rect x="51" y="11" width="108" height="188" rx="22" fill="url(#g)" stroke="#cfd8ea" stroke-width="2"/>', gradient("#FFFFFF", "#DCE8FF")),
  charger: () => svg('<rect x="101" y="26" width="8" height="34" rx="3" fill="#C7CFDD"/><rect x="60" y="60" width="90" height="90" rx="22" fill="#F4F6FA" stroke="#DDE3EE" stroke-width="2"/>'),
  buds: () => svg('<rect x="51" y="64" width="108" height="82" rx="30" fill="#F4F6FA" stroke="#DDE3EE" stroke-width="2"/>'),
};
const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" width="336" height="336" viewBox="0 0 112 112"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2F6BFF"/><stop offset="1" stop-color="#22D3FF"/></linearGradient></defs><rect width="112" height="112" rx="28" fill="url(#g)"/><path d="M27 30h17l12 30 12-30h17L64 84H48z" fill="#fff"/><path d="M60 24L46 58h14l-6 30 22-40H62l8-24z" fill="#C8FF2E" stroke="#070B18" stroke-width="4" stroke-linejoin="round"/></svg>`;

export async function seedBrandStore({ db, owner, storage }, { more = 0 } = {}) {
  const put = (at, bytes, type = "image/webp") => storage.objects.set(at, { bytes, type, cacheControl: "max-age=31536000" }), today = new Date(`${new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date())}T00:00:00Z`);
  const categories = {};
  for (const [position, name] of ["Forros", "Vidrios templados", "Cargadores", "Cables", "Audífonos", "Celulares", "Hidrogel"].entries()) categories[name] = (await db.inventoryCategory.create({ data: { ownerId: owner.id, name, position } })).id;
  const images = Object.fromEntries(await Promise.all(Object.entries({ case: drawings.case("#2F6BFF"), glass: drawings.glass(), charger: drawings.charger(), buds: drawings.buds() }).map(async ([key, bytes]) => [key, await bytes])));
  const product = async (name, category, image, price, { stock = 20, offer, variants = [null], brand = null } = {}) => {
    const row = await db.inventoryProduct.create({ data: { ownerId: owner.id, name, brand, categoryId: categories[category], storeHidden: false } }), at = `${owner.id}/inventory/products/${row.id}/${randomUUID()}.webp`, items = [];
    put(at, images[image]); await db.inventoryProductImage.create({ data: { ownerId: owner.id, productId: row.id, storagePath: at, position: 0, isPrimary: true } });
    for (const variant of variants) { const item = await db.inventoryItem.create({ data: { userId: owner.id, productId: row.id, name: variant ? `${name} ${variant}` : name, sku: `M1-${randomUUID().slice(0, 8)}`, stock, ...(variant ? { attribute1Name: "Modelo", attribute1Value: variant } : {}) } }); items.push(item.id);
      await db.itemCommercialTerms.create({ data: { itemId: item.id, userId: owner.id, unitSalePrice: BigInt(price), ...(offer ? { offerPrice: BigInt(offer), offerStartsOn: today, offerEndsOn: new Date(today.getTime() + 5 * 86_400_000) } : {}) } }); }
    return { id: row.id, items };
  };
  const forro = await product("Forro Magnetic-Case", "Forros", "case", 45000, { offer: 36000, brand: "Apple", variants: ["iPhone 15 Pro", "iPhone 15", "iPhone 16 Pro Max"] });
  const vidrio = await product("Vidrio templado 9D", "Vidrios templados", "glass", 15000, { stock: 1, variants: ["Samsung A15"] });
  const cargador = await product("Cargador carga rápida 25 W", "Cargadores", "charger", 55000), buds = await product("Audífonos Bluetooth Pro", "Audífonos", "buds", 70000, { stock: 0 });
  await product("Cable USB-C trenzado", "Cables", "charger", 18000); await product("Hidrogel mate", "Hidrogel", "glass", 22000);
  for (let at = 1; at <= more; at++) await product(`Accesorio ${String(at).padStart(2, "0")}`, Object.keys(categories)[at % 7], ["case", "glass", "charger", "buds"][at % 4], 12000 + at * 500);
  await db.inventoryProduct.create({ data: { ownerId: owner.id, name: "Cambio de pantalla", kind: "SERVICE" } });

  // The phones of the design; the glass also fits them.
  const set = await db.compatibilitySet.create({ data: { ownerId: owner.id, inventoryItemId: vidrio.items[0], createdById: owner.id, updatedById: owner.id } }), by = { createdById: owner.id, updatedById: owner.id };
  for (const [brandName, names] of [["Apple", ["iPhone 16 Pro Max", "iPhone 15", "iPhone 15 Pro"]], ["Samsung", ["Samsung A15", "Samsung A15 5G"]], ["Xiaomi", ["Redmi Note 14"]], ["Motorola", ["Motorola G85"]], ["Honor", ["Honor X8C"]]]) await db.$transaction(async tx => {
    const brand = await tx.deviceBrand.create({ data: { ownerId: owner.id, ...by } }); await tx.deviceBrandName.create({ data: { ownerId: owner.id, brandId: brand.id, label: brandName, normalizedKey: brandName.toLowerCase(), isCanonical: true } });
    for (const label of names) { const model = await tx.deviceModel.create({ data: { ownerId: owner.id, brandId: brand.id, ...by } }); await tx.deviceModelName.create({ data: { ownerId: owner.id, brandId: brand.id, modelId: model.id, label, normalizedKey: label.toLowerCase().replace(/[^a-z0-9]/g, ""), isCanonical: true } });
      if (!["iPhone 15 Pro", "Samsung A15"].includes(label)) await tx.itemCompatibility.create({ data: { ownerId: owner.id, setId: set.id, modelId: model.id, ...by, verifiedById: owner.id, status: "VERIFIED", evidenceType: "SELLER_TEST", evidenceReference: "Prueba", verifiedAt: new Date() } }); }
  });
  /** The sales as they were left: the triggers of Ventas have their own suites. The quantities are odd on purpose: none may be in a page. */
  const sell = (item, quantity) => db.$transaction(async tx => { const sale = randomUUID(); await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
    await tx.$executeRaw`INSERT INTO "Sale" (id, "userId", status, "createdAt", "updatedAt", "confirmedAt") VALUES (${sale}, ${owner.id}, 'DELIVERED'::"SaleStatus", now(), now(), now())`;
    await tx.$executeRaw`INSERT INTO "SaleLine" (id, "saleId", "inventoryItemId", quantity, "itemName", sku, "unitPrice", "lineTotal", "commercialTermsVersion") VALUES (${randomUUID()}, ${sale}, ${item}, ${quantity}::int, 'x', 'x', 1000, ${quantity * 1000}::int, 1)`; });
  await sell(forro.items[0], 7919); await sell(vidrio.items[0], 6841); await sell(cargador.items[0], 5923); await sell(buds.items[0], 4877);

  const logoAt = `${owner.id}/business/${randomUUID()}.png`; put(logoAt, await sharp(Buffer.from(LOGO)).png().toBuffer(), "image/png");
  await db.businessProfile.create({ data: { ownerId: owner.id, businessName: "Voltinix", logoUrl: logoAt, whatsappPhone: "+573000000000", address: "Dirección del local", businessHours: "Lun a sáb · 9 a. m. – 7 p. m.", instagramUrl: "https://instagram.com/ejemplo" } });
  const catalog = await db.catalog.create({ data: { userId: owner.id, name: "Voltinix", slug: `voltinix-${randomUUID().slice(0, 8)}`, whatsappPhone: "+573000000000", active: true, template: "GRID" } });
  const bannerAt = `${catalog.id}/banners/${randomUUID()}.webp`; put(bannerAt, await sharp({ create: { width: 1600, height: 900, channels: 3, background: "#E8F0FF" } }).composite([{ input: await sharp(images.case).resize(700).toBuffer(), left: 850, top: 100 }]).webp().toBuffer());
  await db.catalogBanner.create({ data: { catalogId: catalog.id, imagePath: bannerAt, title: "Vuelve al colegio", linkType: "CATEGORY", linkValue: categories.Forros } });
  return { catalog, categories, forro, vidrio, cargador, buds };
}
export const SOLD = /\b(?:7919|6841|5923|4877)\b/;
