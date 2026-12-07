export type ProductPromotion = {
  price: number;
  salePrice: number | null;
  saleStartsAt: Date | null;
  saleEndsAt: Date | null;
};

export function validateProductPromotion(promotion: ProductPromotion) {
  const hasSalePrice = promotion.salePrice !== null;
  const hasSaleDates = promotion.saleStartsAt !== null || promotion.saleEndsAt !== null;

  if (!hasSalePrice) {
    if (hasSaleDates) throw new Error("INVALID_PRODUCT_PROMOTION");
    return;
  }

  if (
    !Number.isInteger(promotion.salePrice) ||
    promotion.salePrice! < 0 ||
    promotion.salePrice! >= promotion.price ||
    !promotion.saleStartsAt ||
    !promotion.saleEndsAt ||
    !Number.isFinite(promotion.saleStartsAt.getTime()) ||
    !Number.isFinite(promotion.saleEndsAt.getTime()) ||
    promotion.saleStartsAt >= promotion.saleEndsAt
  ) {
    throw new Error("INVALID_PRODUCT_PROMOTION");
  }
}

/**
 * Price shown and charged by the store. The offer lives in the catalog product and the price may come from the inventory, so
 * lowering the inventory price can leave an offer that no longer discounts: it is ignored instead of failing (catalog-diagnosis 4.1).
 */
export function getPublicProductPricing(promotion: ProductPromotion, now = new Date()) {
  try {
    return getCurrentProductPricing(promotion, now);
  } catch (error) {
    if (!(error instanceof Error && error.message === "INVALID_PRODUCT_PROMOTION")) throw error;
    return getCurrentProductPricing({ price: promotion.price, salePrice: null, saleStartsAt: null, saleEndsAt: null }, now);
  }
}

export function getCurrentProductPricing(
  promotion: ProductPromotion,
  now = new Date()
) {
  validateProductPromotion(promotion);

  const saleIsActive = Boolean(
    promotion.salePrice !== null &&
    promotion.saleStartsAt &&
    promotion.saleEndsAt &&
    now >= promotion.saleStartsAt &&
    now < promotion.saleEndsAt
  );

  if (!saleIsActive) {
    return {
      price: promotion.price,
      regularPrice: null,
      discountPercent: null,
      saleEndsAt: null,
    };
  }

  return {
    price: promotion.salePrice!,
    regularPrice: promotion.price,
    discountPercent: Math.round(((promotion.price - promotion.salePrice!) / promotion.price) * 100),
    saleEndsAt: promotion.saleEndsAt!.toISOString(),
  };
}