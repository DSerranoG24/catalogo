import { OrderStatus } from "@prisma/client";
import { z } from "zod";
import { isAcceptedConsentVersion } from "../services/customer-consent";

export const publicQuoteItemsSchema = z.array(z.object({
    productId: z.string().uuid(),
    quantity: z.number().int().min(1).max(99),
  })).min(1).max(50).refine(
    (items) => new Set(items.map((item) => item.productId)).size === items.length,
    "No repitas productos en la orden"
  );

export const publicQuoteSchema = z.object({ items: publicQuoteItemsSchema });

// C-4: the store reads the inventory. A line is a variant, its quantity and the price the buyer saw (whole COP as text).
const variantLine = z.object({
  inventoryItemId: z.string().uuid(),
  quantity: z.number().int().min(1).max(99),
  unitPrice: z.string().regex(/^\d{1,19}$/),
});
const differentVariants = (items: { inventoryItemId: string }[]) => new Set(items.map(item => item.inventoryItemId)).size === items.length;
const variantLinesSchema = z.array(variantLine).min(1).max(50).refine(differentVariants, "No repitas productos en la orden");
const quotedVariantsSchema = z.array(variantLine.partial({ unitPrice: true })).min(1).max(50).refine(differentVariants, "No repitas productos en la orden");
/** Both formats are read: the lines of the other source of the store get an answer that asks to reload the page. */
export const storeQuoteSchema = z.object({ items: z.union([quotedVariantsSchema, publicQuoteItemsSchema]) });

export const createPublicOrderSchema = z.object({
  idempotencyKey: z.string().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/).optional(),
  customerName: z.string().trim().min(1).max(100),
  customerPhone: z.string().trim().min(7).max(24).regex(/^[+0-9() .-]+$/),
  customerEmail: z.string().trim().email().max(254).optional().or(z.literal("")),
  customerAddress: z.string().trim().min(5).max(300),
  consent: z.literal(true),
  customerConsentVersion: z.string().max(80).refine(isAcceptedConsentVersion, "Versión de consentimiento no admitida").nullable().optional(),
  notes: z.string().trim().max(500).optional(),
  /** Sent by pages opened before C-4 (the products of the catalog, retired in C-8); ignored: each variant brings the price seen. */
  quoteToken: z.string().max(200).optional(),
  items: z.union([publicQuoteItemsSchema, variantLinesSchema]),
});

export const updateOrderSchema = z.object({
  status: z.nativeEnum(OrderStatus),
});
