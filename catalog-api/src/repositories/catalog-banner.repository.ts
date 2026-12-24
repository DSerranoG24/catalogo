import { prisma } from "../config/prisma";
import { lockHighlightWrites } from "./catalog-write-lock";
import { bannerFieldsSchema, createBannerSchema, type BannerInput } from "../schemas/catalog-banner.schema";
import type { Prisma } from "@prisma/client";
import { storeFilterWhere } from "../services/store-eligibility";
import { NOT_A_PART } from "../services/spare-parts";
import { recordActivity } from "./business-activity";

/** C-6: the target is a reference or a category of the owner's inventory. A hidden one can be chosen: the store leaves the banner out until it is shown. */
async function validateTarget(tx: Prisma.TransactionClient, userId: string, data: BannerInput) {
  const found = data.linkType === "PRODUCT" ? await tx.inventoryProduct.findFirst({ where: { id: data.linkValue, ownerId: userId, status: "ACTIVE", kind: { not: "SERVICE" }, ...NOT_A_PART }, select: { id: true } })
    : data.linkType === "CATEGORY" ? await tx.inventoryCategory.findFirst({ where: { id: data.linkValue, ownerId: userId }, select: { id: true } }) : true;
  if (!found) throw new Error("BANNER_TARGET_INVALID");
}

export async function listBanners(catalogId: string, userId: string, database = prisma) {
  if (!await database.catalog.findFirst({ where: { id: catalogId, userId }, select: { id: true } })) throw new Error("CATALOG_NOT_FOUND");
  const banners = await database.catalogBanner.findMany({ where: { catalogId, catalog: { userId } }, orderBy: [{ position: "asc" }, { id: "asc" }] });
  const ids = (type: string) => banners.filter(banner => banner.linkType === type).map(banner => banner.linkValue);
  const [products, categories] = await Promise.all([
    database.inventoryProduct.findMany({ where: { ownerId: userId, id: { in: ids("PRODUCT") } }, select: { id: true, name: true } }),
    database.inventoryCategory.findMany({ where: { ownerId: userId, id: { in: ids("CATEGORY") } }, select: { id: true, name: true } }),
  ]);
  const visible = await database.inventoryProduct.findMany({ where: { ownerId: userId, ...storeFilterWhere.visible, OR: [{ id: { in: ids("PRODUCT") } }, { categoryId: { in: ids("CATEGORY") } }] }, select: { id: true, categoryId: true } });
  const shown = new Set(visible.flatMap(({ id, categoryId }) => categoryId ? [id, categoryId] : [id])), names = new Map([...products, ...categories].map(({ id, name }) => [id, name]));
  // C-6: the name of the target and whether the store shows it now. Null: a link, or a target that is no longer in the inventory.
  return banners.map(banner => { const name = banner.linkType === "EXTERNAL" ? undefined : names.get(banner.linkValue); return { ...banner, target: name === undefined ? null : { name, visible: shown.has(banner.linkValue) } }; });
}

export async function saveBanner(catalogId: string, userId: string, id: string | undefined, input: Partial<BannerInput>, imagePath?: string, database = prisma) {
  return database.$transaction(async tx => {
    await lockHighlightWrites(tx, catalogId, userId);
    const current = id ? await tx.catalogBanner.findFirst({ where: { id, catalogId, catalog: { userId } } }) : null;
    if (id && !current) throw new Error("BANNER_NOT_FOUND");
    const data = bannerFieldsSchema.parse({ ...current, ...input });
    if (!current || data.linkType !== current.linkType || data.linkValue !== current.linkValue) {
      createBannerSchema.parse(data);
      await validateTarget(tx, userId, data);
    }
    const banners = await tx.catalogBanner.findMany({ where: { catalogId }, select: { id: true, position: true } });
    if (!current && banners.length >= 3) throw new Error("BANNER_LIMIT");
    const position = data.position ?? [0, 1, 2].find(slot => !banners.some(banner => banner.position === slot));
    if (position === undefined || banners.some(banner => banner.position === position && banner.id !== id)) throw new Error("BANNER_POSITION_OCCUPIED");
    const path = imagePath ?? current?.imagePath;
    if (!path) throw new Error("BANNER_IMAGE_REQUIRED");
    const write = { ...data, position, imagePath: path };
    const banner = current
      ? await tx.catalogBanner.update({ where: { id: current.id }, data: write })
      : await tx.catalogBanner.create({ data: { ...write, catalogId } });
    await recordActivity(tx, userId, current ? "BANNER_UPDATED" : "BANNER_CREATED", "BANNER", banner.id);
    return { banner, previousPath: current?.imagePath ?? null };
  });
}

export async function removeBanner(catalogId: string, userId: string, id: string, database = prisma) {
  return database.$transaction(async tx => {
    await lockHighlightWrites(tx, catalogId, userId);
    const banner = await tx.catalogBanner.findFirst({ where: { id, catalogId, catalog: { userId } } });
    if (!banner) throw new Error("BANNER_NOT_FOUND");
    await tx.catalogBanner.delete({ where: { id: banner.id } });
    await recordActivity(tx, userId, "BANNER_DELETED", "BANNER", banner.id);
    return banner.imagePath;
  });
}

export async function reorderBanners(catalogId: string, userId: string, ids: string[], database = prisma) {
  return database.$transaction(async tx => {
    await lockHighlightWrites(tx, catalogId, userId);
    const banners = await tx.catalogBanner.findMany({ where: { catalogId }, select: { id: true } });
    if (new Set(ids).size !== ids.length || banners.length !== ids.length || banners.some(banner => !ids.includes(banner.id))) throw new Error("BANNER_ORDER_INVALID");
    for (const [position, id] of ids.entries()) await tx.catalogBanner.update({ where: { id }, data: { position } });
    await recordActivity(tx, userId, "BANNERS_REORDERED", "STORE", catalogId);
    return { count: ids.length };
  });
}
