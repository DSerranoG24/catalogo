-- Inventario, I-12 (docs/inventory-v2-contract.md, 9.21; runbook docs/despliegue-i-12.md). Aditiva, una transacción.
--   inventory_items."archivedAt" y "archivedById": una variante archivada con «Quitar variante». Sigue en el historial (ventas, pedidos,
--   órdenes y movimientos), pero no se vende, no se mueve, no está en la tienda ni en las búsquedas. "archivedById" es la cuenta que la archivó.
--   Una regla: las dos columnas van juntas.
-- No copia, cambia ni borra ninguna fila: toda variante queda activa (NULL). Requiere F4-6 (20261218100000_service_products_colleague).
BEGIN;
-- Falla pronto en lugar de hacer cola detrás de una transacción larga.
SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "inventory_items" ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "archivedById" TEXT;

-- Archivada exactamente cuando tiene fecha y autor.
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_archived_check" CHECK (("archivedAt" IS NULL) = ("archivedById" IS NULL));

COMMIT;
