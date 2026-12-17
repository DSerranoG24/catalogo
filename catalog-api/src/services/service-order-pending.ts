import { Prisma } from "@prisma/client";
import type { ServiceOrder } from "@prisma/client";
import { isToAbandon } from "./service-orders";

/**
 * Devices that nobody picks up, F4-6 (docs/service-contract.md, 7 and 22.4): the one place that says which ready orders have a reminder to send and which
 * ones can be left as abandoned. Servicio técnico, its filters and Inicio count with it. The app suggests; the owner sends and confirms.
 */
export const REMINDER_DAYS = 15;
const DAY = 86_400_000;

/** The days of the order passed since it was ready. `o`: the alias of service_orders. */
export const toAbandonSql = Prisma.sql`(o.status = 'READY' AND o."readyAt" + make_interval(days => o."abandonDays") <= (now() AT TIME ZONE 'UTC'))`;
/** The days of the setting passed since it was ready or since the last reminder, with a phone to write to and not yet in «Para abandono». */
export const toRemindSql = Prisma.sql`(o.status = 'READY' AND o."customerPhoneSnapshot" IS NOT NULL AND NOT ${toAbandonSql}
  AND coalesce(o."lastReminderAt", o."readyAt") + make_interval(days => coalesce((SELECT x."reminderDays" FROM service_settings x WHERE x."ownerId" = o."ownerId"), ${REMINDER_DAYS}::int)) <= (now() AT TIME ZONE 'UTC'))`;

type Waiting = Pick<ServiceOrder, "status" | "readyAt" | "abandonDays" | "lastReminderAt" | "customerPhoneSnapshot">;
/** The same for an order already read. Null unless it is ready. `daysLeft`: until it can be left as abandoned, 0 from that day on. */
export function waitingView(order: Waiting, reminderDays: number, now = new Date()) {
  if (order.status !== "READY" || !order.readyAt) return null;
  const left = order.readyAt.getTime() + order.abandonDays * DAY - now.getTime(), next = (order.lastReminderAt ?? order.readyAt).getTime() + reminderDays * DAY;
  return { daysReady: Math.floor((now.getTime() - order.readyAt.getTime()) / DAY), daysLeft: Math.max(0, Math.ceil(left / DAY)), abandonOn: new Date(order.readyAt.getTime() + order.abandonDays * DAY).toISOString(),
    lastReminderAt: order.lastReminderAt?.toISOString() ?? null, toRemind: order.customerPhoneSnapshot !== null && !isToAbandon(order, now) && next <= now.getTime() };
}
