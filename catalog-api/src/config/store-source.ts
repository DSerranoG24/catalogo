/**
 * Global switch of the public store (docs/catalog-contract.md, D18). By default it reads the inventory; STORE_SOURCE=legacy goes back
 * to the catalog products. Only to undo C-4: it is removed in C-8.
 */
export const storeReadsInventory = () => process.env.STORE_SOURCE?.trim().toLowerCase() !== "legacy";
