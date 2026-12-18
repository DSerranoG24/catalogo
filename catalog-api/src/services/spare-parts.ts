import { Prisma } from "@prisma/client";

/**
 * Repuestos (F4-3, docs/service-contract.md, 3.2 and 19): the only place that says what a spare part is and where it does not appear. A part is
 * a QUANTITY reference with `internalUse`. It is used in service orders and never sold on its own, so every list, search, figure or sale asks
 * here: the store (store-eligibility.ts), Vender, Inventario, Inicio, Catálogo and the platform metrics.
 */
export const NOT_A_PART = { internalUse: false } satisfies Prisma.InventoryProductWhereInput;
export const ONLY_PARTS = { internalUse: true } satisfies Prisma.InventoryProductWhereInput;
/** The same rule for SQL, on the alias of inventory_products. `parts`: the section Repuestos asks for the opposite. */
export const sectionSql = (alias: string, parts = false) => Prisma.raw(`${parts ? "" : "NOT "}${alias}."internalUse"`);

/** The answer of a sale that has a spare part, also one whose product became a part after the ticket was saved. */
export const PART_NOT_SELLABLE = "PART_NOT_SELLABLE";
/** I-12: a variant archived with «Quitar variante» (docs/inventory-v2-contract.md, 9.21) is not sold until it is reactivated. */
export const VARIANT_ARCHIVED = "VARIANT_ARCHIVED";
export function assertSellable(items: Iterable<{ archivedAt?: Date | null; product?: { internalUse?: boolean } | null } | null | undefined>) {
  for (const item of items) {
    if (item?.product?.internalUse) throw new Error(PART_NOT_SELLABLE);
    if (item?.archivedAt) throw new Error(VARIANT_ARCHIVED);
  }
}
