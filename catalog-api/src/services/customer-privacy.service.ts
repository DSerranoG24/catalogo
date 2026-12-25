import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { prisma } from "../config/prisma";
import { lockAccountForMoney, requireOpenBusiness } from "../repositories/account-lock";
import { presentCustomer } from "../repositories/customer.repository";
import { enqueueStoredFiles } from "../repositories/product-image-cleanup.repository";
import { SERVICE_ORDER_TEXTS } from "./privacy-cleanup";
import { bogotaToday } from "./receivables";
import { customerFigures } from "./receivables.service";
import { authorIn } from "../config/business-context";

type Tx = Prisma.TransactionClient;

export const ANONYMIZE_CONFIRMATION = "ANONIMIZAR";

export class CustomerPrivacyError extends Error {
  constructor(readonly code: string, readonly status: number, readonly details?: Record<string, string | number>) { super(code); }
}

/** The service orders of a customer (alias x): its own, and those of a claim on one of its sales that carry no customer of their own. */
const ordersOf = (ownerId: string, customerId: string) => Prisma.sql`x."ownerId" = ${ownerId} AND (x."customerId" = ${customerId} OR (x."customerId" IS NULL AND x."warrantyClaimId" IN (
  SELECT w.id FROM warranty_claims w JOIN "Sale" v ON v.id = w."saleId" WHERE w."ownerId" = ${ownerId} AND v."customerId" = ${customerId})))`;

/**
 * «Anonimizar cliente» (S-3, docs/s-1-diagnostico.md 9.3 y 11): atiende una solicitud de supresión sin cerrar la cuenta.
 *
 * Una transacción, en el orden de bloqueo de Agents.md: lockAccountForMoney -> pedidos del cliente -> cliente -> sus ventas ->
 * sus reclamos -> sus órdenes de servicio (FOR UPDATE, por id). No tiene recibo de idempotencia: repetirla sobre un cliente ya anonimizado responde el mismo
 * cliente con idempotent: true y no escribe nada.
 *
 * Se bloquea si el cliente tiene saldo en Cartera (por cobrar, a favor o por cobrar de pedidos: CUSTOMER_HAS_BALANCE) o documentos
 * abiertos que todavía copiarían sus datos (pedidos pendientes o confirmados, ventas en borrador o confirmadas,
 * órdenes de servicio sin terminar: CUSTOMER_HAS_OPEN_DOCUMENTS).
 *
 * Con el ámbito de privacidad del cliente (SET LOCAL app.privacy_scope), anonimiza la ficha (que queda archivada y ya no cambia) y
 * sus copias en ventas, pedidos, abonos, deudas iniciales, cambios de vencimiento y garantías; borra sus recibos antiguos (anteriores
 * a S-2) y los de pedido-cliente; y deja un registro sin datos personales (cliente, fecha y actor). Los IMEI y seriales de los
 * equipos vendidos y los textos propios del vendedor se conservan (decisión del dueño del 10/12/2026, docs/s-1-diagnostico.md 11.4).
 *
 * Servicio técnico (F4-1): de sus órdenes borra nombre, teléfono, textos, contraseña, fotos (con su archivo) y también el IMEI y el serial
 * de los equipos que trajo (decisión del dueño del 15/12/2026). Si alguna reparación entregada sigue en garantía, la vista previa lo dice
 * (activeServiceWarranties): después ya no se podrá comprobar por IMEI. Avisa, no bloquea. Un equipo abandonado (F4-6) ya es del negocio, entre o no a
 * Inventario: su IMEI y su serial identifican un bien propio y se conservan, como los de un equipo vendido.
 */
export function makeCustomerPrivacyService(database = prisma) {
  async function preview(tx: Tx, ownerId: string, customerId: string) {
    const customer = await tx.customer.findFirst({ where: { id: customerId, ownerId } });
    if (!customer) throw new CustomerPrivacyError("CUSTOMER_NOT_FOUND", 404);
    const today = bogotaToday(new Date());
    const figures = await customerFigures(tx, ownerId, customerId, today);
    const [open] = await tx.$queryRaw<{ orders: number; sales: number; serviceOrders: number }[]>`
      SELECT (SELECT COUNT(*) FROM orders o JOIN catalogs c ON c.id = o."catalogId"
               WHERE o."customerId" = ${customerId} AND c."userId" = ${ownerId} AND o.status IN ('PENDING', 'CONFIRMED'))::int AS orders,
             (SELECT COUNT(*) FROM "Sale" s WHERE s."customerId" = ${customerId} AND s."userId" = ${ownerId} AND s.status IN ('DRAFT', 'CONFIRMED'))::int AS sales,
             (SELECT COUNT(*) FROM service_orders x WHERE ${ordersOf(ownerId, customerId)} AND x.status NOT IN ('DELIVERED', 'ABANDONED', 'CANCELLED'))::int AS "serviceOrders"`;
    // Repairs delivered whose warranty has not ended (Bogotá day), the last one to end first.
    const warranties = await tx.$queryRaw<{ orderId: string; number: number; endsOn: string }[]>`
      SELECT x.id AS "orderId", x.number, x."warrantyEndsOn"::text AS "endsOn" FROM service_orders x
       WHERE ${ordersOf(ownerId, customerId)} AND x."warrantyEndsOn" >= ${today}::date ORDER BY x."warrantyEndsOn" DESC, x.number`;
    const balance = { debt: figures.debt, credit: figures.credit, pendingOrderBalance: figures.pendingOrderBalance };
    const blockers = [
      ...(balance.debt !== 0n || balance.credit !== 0n || balance.pendingOrderBalance !== 0n ? ["CUSTOMER_HAS_BALANCE"] : []),
      ...(open!.orders || open!.sales || open!.serviceOrders ? ["CUSTOMER_HAS_OPEN_DOCUMENTS"] : []),
    ];
    return { customer, balance, openOrders: open!.orders, openSales: open!.sales, openServiceOrders: open!.serviceOrders, warranties, blockers };
  }
  const money = (b: { debt: bigint; credit: bigint; pendingOrderBalance: bigint }) =>
    ({ debt: b.debt.toString(), credit: b.credit.toString(), pendingOrderBalance: b.pendingOrderBalance.toString() });

  return {
    /** What the card shows before the button: whether it can be anonymized, and why not (balance, open documents). Read-only. */
    async preview(ownerId: string, customerId: string) {
      return database.$transaction(async tx => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        await requireOpenBusiness(tx, ownerId);
        const p = await preview(tx, ownerId, customerId);
        const anonymized = p.customer.anonymizedAt !== null;
        return { customerId, anonymizedAt: p.customer.anonymizedAt, ...money(p.balance), openOrders: p.openOrders, openSales: p.openSales, openServiceOrders: p.openServiceOrders,
          activeServiceWarranties: anonymized ? [] : p.warranties, blockers: anonymized ? [] : p.blockers, canAnonymize: !anonymized && p.blockers.length === 0 };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    },

    async anonymize(ownerId: string, customerId: string, input: { confirmation: string }) {
      if (input.confirmation !== ANONYMIZE_CONFIRMATION) throw new CustomerPrivacyError("ANONYMIZE_CONFIRMATION_REQUIRED", 400);
      return database.$transaction(async tx => {
        await lockAccountForMoney(tx, ownerId);
        if (!await tx.customer.findFirst({ where: { id: customerId, ownerId }, select: { id: true } })) throw new CustomerPrivacyError("CUSTOMER_NOT_FOUND", 404);
        // Order -> customer -> sales -> claims -> service orders, each by id.
        await tx.$queryRaw`SELECT o.id FROM orders o JOIN catalogs c ON c.id = o."catalogId" WHERE o."customerId" = ${customerId} AND c."userId" = ${ownerId} ORDER BY o.id FOR UPDATE OF o`;
        await tx.$queryRaw`SELECT id FROM customers WHERE id = ${customerId} AND "ownerId" = ${ownerId} FOR UPDATE`;
        const sales = (await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Sale" WHERE "customerId" = ${customerId} AND "userId" = ${ownerId} ORDER BY id FOR UPDATE`).map(r => r.id);
        const claims = sales.length ? (await tx.$queryRaw<{ id: string }[]>`SELECT id FROM warranty_claims WHERE "ownerId" = ${ownerId} AND "saleId" IN (${Prisma.join(sales)}) ORDER BY id FOR UPDATE`).map(r => r.id) : [];
        const serviceOrders = (await tx.$queryRaw<{ id: string }[]>`SELECT x.id FROM service_orders x WHERE ${ordersOf(ownerId, customerId)} ORDER BY x.id FOR UPDATE`).map(r => r.id);

        const p = await preview(tx, ownerId, customerId);
        if (p.customer.anonymizedAt) return { customer: presentCustomer(p.customer), idempotent: true };
        if (p.blockers.includes("CUSTOMER_HAS_BALANCE")) throw new CustomerPrivacyError("CUSTOMER_HAS_BALANCE", 409, money(p.balance));
        if (p.blockers.includes("CUSTOMER_HAS_OPEN_DOCUMENTS")) throw new CustomerPrivacyError("CUSTOMER_HAS_OPEN_DOCUMENTS", 409, { openOrders: p.openOrders, openSales: p.openSales, openServiceOrders: p.openServiceOrders });

        await tx.$executeRaw`SELECT set_config('app.privacy_scope', ${`customer:${ownerId}:${customerId}`}, true)`;
        const debts = (await tx.customerOpeningDebt.findMany({ where: { ownerId, customerId }, select: { id: true } })).map(d => d.id);
        const receipts = (await tx.customerReceipt.findMany({ where: { ownerId, customerId }, select: { id: true } })).map(r => r.id);
        const inList = (ids: string[]) => ids.length ? Prisma.join(ids) : Prisma.sql`NULL`;
        const anon = (column: string) => Prisma.raw(`"${column}" = CASE WHEN "${column}" IS NULL THEN NULL ELSE privacy_text(id) END`);

        // The customer first: the triggers let its copies change only once it is anonymized.
        await tx.$executeRaw`UPDATE customers SET "fullName" = privacy_name(), phone = privacy_text(id), email = NULL, address = NULL, notes = NULL,
          "archivedAt" = COALESCE("archivedAt", CURRENT_TIMESTAMP), "anonymizedAt" = CURRENT_TIMESTAMP WHERE id = ${customerId} AND "ownerId" = ${ownerId}`;
        await tx.$executeRaw`UPDATE orders SET "customerName" = privacy_name(), "customerPhone" = '', "customerEmail" = NULL, "customerAddress" = NULL, notes = NULL,
          "anonymizedAt" = COALESCE("anonymizedAt", CURRENT_TIMESTAMP)
          WHERE "customerId" = ${customerId} AND "catalogId" IN (SELECT id FROM catalogs WHERE "userId" = ${ownerId})`;
        if (sales.length) {
          await tx.$executeRaw`UPDATE "Sale" SET "customerName" = CASE WHEN "customerName" IS NULL THEN NULL ELSE privacy_name() END, "customerPhone" = NULL,
            "customerNameSnapshot" = CASE WHEN "customerNameSnapshot" IS NULL THEN NULL ELSE privacy_name() END, "customerPhoneSnapshot" = NULL, "customerEmailSnapshot" = NULL
            WHERE id IN (${Prisma.join(sales)})`;
          await tx.$executeRaw`UPDATE "SaleLine" SET ${anon("discountReason")} WHERE "saleId" IN (${Prisma.join(sales)})`;
          await tx.$executeRaw`UPDATE "SaleReturn" SET ${anon("reason")} WHERE "saleId" IN (${Prisma.join(sales)})`;
          await tx.$executeRaw`UPDATE inventory_unit_events SET ${anon("reason")} WHERE "ownerId" = ${ownerId} AND "saleId" IN (${Prisma.join(sales)})`;
          await tx.$executeRaw`UPDATE inventory_movements SET reason = privacy_text(id) WHERE origin = 'SALE' AND "saleId" IN (${Prisma.join(sales)})`;
        }
        await tx.$executeRaw`UPDATE sale_payment_entries SET ${anon("methodNote")}, ${anon("reference")}, ${anon("reason")}
          WHERE "ownerId" = ${ownerId} AND ("saleId" IN (${inList(sales)}) OR "openingDebtId" IN (${inList(debts)}))`;
        await tx.$executeRaw`UPDATE customer_credit_entries SET ${anon("methodNote")}, ${anon("reference")}, ${anon("reason")} WHERE "ownerId" = ${ownerId} AND "customerId" = ${customerId}`;
        await tx.$executeRaw`UPDATE customer_receipts SET ${anon("methodNote")}, ${anon("reference")} WHERE "ownerId" = ${ownerId} AND "customerId" = ${customerId}`;
        await tx.$executeRaw`UPDATE customer_opening_debts SET ${anon("note")}, ${anon("voidReason")} WHERE "ownerId" = ${ownerId} AND "customerId" = ${customerId}`;
        await tx.$executeRaw`UPDATE receivable_due_date_changes SET ${anon("reason")}
          WHERE "ownerId" = ${ownerId} AND ("saleId" IN (${inList(sales)}) OR "openingDebtId" IN (${inList(debts)}))`;
        if (claims.length) {
          await tx.$executeRaw`UPDATE warranty_claims SET ${anon("customerReason")}, ${anon("outOfWarrantyReason")}, ${anon("resolutionReason")} WHERE id IN (${Prisma.join(claims)})`;
          await tx.$executeRaw`UPDATE warranty_claim_events SET ${anon("reason")} WHERE "claimId" IN (${Prisma.join(claims)})`;
          await tx.$executeRaw`UPDATE inventory_movements SET reason = privacy_text(id) WHERE origin = 'WARRANTY' AND "warrantyClaimId" IN (${Prisma.join(claims)})`;
        }

        // Servicio técnico: IMEI and serial too, except the ones of an abandoned device: it is of the business since then (F4-6). The colleague (a third
        // party) and the copy of the business stay; the note of what was sent to them goes, it may name the customer.
        if (serviceOrders.length) {
          const ids = Prisma.join(serviceOrders);
          await tx.$executeRaw`UPDATE service_orders SET "customerNameSnapshot" = CASE WHEN "customerNameSnapshot" IS NULL THEN NULL ELSE privacy_name() END, "customerPhoneSnapshot" = NULL,
            "unlockSecret" = NULL, "deviceImei" = CASE WHEN status = 'ABANDONED' THEN "deviceImei" END, "deviceSerial" = CASE WHEN status = 'ABANDONED' THEN "deviceSerial" END, ${Prisma.join(SERVICE_ORDER_TEXTS.map(anon))} WHERE id IN (${ids})`;
          await tx.$executeRaw`UPDATE service_order_events SET ${anon("reason")}, changes = privacy_service_changes(changes) WHERE "orderId" IN (${ids})`;
          await tx.$executeRaw`UPDATE service_order_notes SET ${anon("body")} WHERE "orderId" IN (${ids})`;
          await tx.$executeRaw`UPDATE service_order_estimates SET ${anon("note")}, ${anon("reason")} WHERE "orderId" IN (${ids})`;
          await tx.$executeRaw`UPDATE service_order_costs SET ${anon("restockReason")}, ${anon("colleagueNote")}, ${anon("discountReason")} WHERE "orderId" IN (${ids})`;
          await tx.$executeRaw`UPDATE inventory_movements SET reason = privacy_text(id) WHERE origin = 'SERVICE_ORDER' AND "serviceOrderId" IN (${ids})`;
          // The rows go now; their files, through the cleanup queue.
          const photos = await tx.serviceOrderPhoto.findMany({ where: { orderId: { in: serviceOrders } }, select: { storagePath: true } });
          await tx.serviceOrderPhoto.deleteMany({ where: { orderId: { in: serviceOrders } } });
          await enqueueStoredFiles(tx, photos.map(photo => photo.storagePath));
        }

        // Receipts: those of order-customer links, and the old ones (before S-2, with the whole answer) of its own resources.
        const legacy = Prisma.sql`("responseSnapshot" ->> 'receiptFormat') IS DISTINCT FROM '2'`;
        await tx.$executeRaw`DELETE FROM order_customer_operations WHERE "ownerId" = ${ownerId} AND "customerId" = ${customerId}`;
        if (sales.length) await tx.$executeRaw`DELETE FROM "SaleOperation" WHERE "userId" = ${ownerId} AND "saleId" IN (${Prisma.join(sales)}) AND "responseSnapshot" IS NOT NULL AND ${legacy}`;
        await tx.$executeRaw`DELETE FROM sale_money_operations WHERE "ownerId" = ${ownerId} AND ${legacy}
          AND "resourceId" IN (${Prisma.join([customerId, ...sales, ...debts, ...receipts])})`;
        if (claims.length) await tx.$executeRaw`DELETE FROM compatibility_operations WHERE "ownerId" = ${ownerId} AND "resourceKind" LIKE 'WARRANTY_CLAIM%' AND ${legacy}
          AND "resourceId" IN (${Prisma.join(claims)})`;
        await tx.$executeRaw`SELECT set_config('app.privacy_scope', '', true)`;

        await tx.customerPrivacyEvent.create({ data: { id: randomUUID(), ownerId, customerId, actorId: authorIn(ownerId) } });
        return { customer: presentCustomer(await tx.customer.findFirstOrThrow({ where: { id: customerId, ownerId } })), idempotent: false };
      }, { timeout: 30000 });
    },
  };
}
