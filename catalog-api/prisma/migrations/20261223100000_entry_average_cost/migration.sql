-- Entradas con costo, F2c-2b (docs/purchases-contract.md, 20; runbook docs/despliegue-f2c-2b.md). Aditiva, una transacción.
--   inventory_movements: "costBefore" y "costAfter", nulas: el costo de la variante antes y después de una entrada con costo que no es una
--   compra (una compra los guarda en su línea, purchase_lines). "costBefore" nulo con "costAfter" puesto: la variante no tenía costo.
--   Un CHECK nuevo: solo en entradas con costo. No recrea ninguna regla, función ni trigger.
-- No copia, cambia ni borra ninguna fila: el historial queda con las dos columnas vacías. Requiere F2c-1 (20261222100000_purchases).
BEGIN;
-- Falla pronto en lugar de hacer cola detrás de una transacción larga.
SET LOCAL lock_timeout = '5s';
-- AlterTable
ALTER TABLE "inventory_movements" ADD COLUMN     "costAfter" BIGINT,
ADD COLUMN     "costBefore" BIGINT;

-- Los dos vacíos, o el de después en una entrada con costo. IS NOT NULL explícito: un CHECK con resultado nulo se aceptaría.
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_cost_average_check" CHECK (
  ("costBefore" IS NULL AND "costAfter" IS NULL)
  OR ("costAfter" IS NOT NULL AND "costAfter" >= 0 AND ("costBefore" IS NULL OR "costBefore" >= 0)
    AND "type" = 'IN' AND "unitCost" IS NOT NULL AND "costTotal" IS NOT NULL));
COMMIT;
