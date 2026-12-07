import { z } from "zod";

export const catalogIdSchema = z.string().uuid();
export const deleteCatalogPermanentlySchema = z.object({ operationId: z.string().uuid(), name: z.string().min(1).max(500) }).strict();
export const deleteOrphansSchema = z.object({
  listId: z.string().datetime(), listHash: z.string().regex(/^[a-f0-9]{64}$/), confirmation: z.literal("ELIMINAR"),
}).strict();
