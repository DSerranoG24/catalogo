import { z } from "zod";
import { ENTRY_AMOUNT_MAX } from "../services/purchases";

const quantity = z.number().int().min(0).max(2147483647);
const pesos = z.string().regex(/^(0|[1-9][0-9]{0,15})$/).refine(value => /^\d{1,16}$/.test(value) && BigInt(value) <= ENTRY_AMOUNT_MAX);
export const inventoryItemSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(160),
  sku: z.string().trim().min(1).max(80).transform(value => value.toUpperCase()).pipe(z.string().max(80)),
  minimumStock: quantity,
}).strict();
export const inventoryPageSchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  q: z.string().trim().max(160).default(""),
});
export const inventoryMovementSchema = z.object({
  key: z.uuid(),
  type: z.enum(["IN", "OUT", "ADJUSTMENT"]),
  quantity,
  reason: z.string().trim().min(3).max(300),
  /** F2c-2b: what each unit of an entry cost; the cost of the variant is averaged. Without it the cost does not change. */
  unitCost: pesos.optional(),
  /** The sale price of a variant sold without one: its cost is kept with it (purchases-contract.md, 6.7). */
  newSalePrice: pesos.optional(),
}).strict().refine(value => value.type === "ADJUSTMENT" || value.quantity > 0)
  .refine(value => value.unitCost === undefined || value.type === "IN", "Solo una entrada lleva costo").refine(value => value.newSalePrice === undefined || value.unitCost !== undefined, "El precio va con el costo");
export type InventoryMovementInput = z.infer<typeof inventoryMovementSchema>;
