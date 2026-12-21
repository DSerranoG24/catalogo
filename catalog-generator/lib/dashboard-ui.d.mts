export { formatCop } from "./sales-ui.mjs";
export type DashboardDays = 7 | 30 | 90;
export type RecentSale = { kind: "SALE"; id: string; status: "CONFIRMED" | "DELIVERED" | "CANCELLED" | "RETURNED"; total: string; at: string; customerName: string | null };
export type PeriodKey = "hoy" | "ayer" | "7d" | "mes" | "mes_anterior";
/** What the owner chose; it is what the browser remembers. */
export type PeriodChoice = PeriodKey | `rango:${string}:${string}`;
type PeriodFigures = { from: string; to: string; salesTotal: string; salesCount: number; costOfSales: string; grossProfit: string; expensesTotal: string | null; netProfit: string };
export type DashboardPeriod = PeriodFigures & { key: PeriodKey | "rango"; salesWithoutCostCount: number; undelivered: { count: number; total: string }; previous: PeriodFigures };
export const PERIODS: { key: PeriodKey; label: string }[];
export const MAX_RANGE_DAYS: number;
export function periodName(period: DashboardPeriod): string;
export function rangeError(from: string, to: string, today: string): string | null;
export function rangeOf(choice: PeriodChoice): { from: string; to: string } | null;
export function periodChoice(stored: string | null, today: string): PeriodChoice;
export function periodQuery(choice: PeriodChoice): string;
export function comparedWith(period: DashboardPeriod): { against: string; equal: string };
export function rangeText(from: string, to: string, today: string): string;
export type DashboardSummary = {
  success: true;
  generatedAt: string;
  today: { date: string; salesTotal: string; salesCount: number; yesterdaySalesTotal: string };
  month: { salesTotal: string; costOfSales: string; salesWithoutCostCount: number; expensesTotal: string | null; estimatedProfit: string;
    previousMonth: { salesTotal: string; expensesTotal: string | null; estimatedProfit: string } };
  /** R2b; null when the API is older. */
  period: DashboardPeriod | null;
  attention: { lowStockCount: number; outOfStockCount: number; pendingOrdersCount: number; scheduledDueSoonCount?: number; scheduledOverdueCount?: number; /** F4-6. */ serviceRemindersCount?: number; serviceAbandonCount?: number };
  salesSeries: { date: string; total: string }[];
  recent: RecentSale[];
  setup: { hasInventoryItems: boolean; hasPublishedCatalog: boolean; hasSales: boolean };
  modules: { expenses: boolean; scheduledExpenses?: boolean; receivables?: boolean };
  /** F2-3 Cartera figures; null when the API does not send them (older API or module off). */
  receivables: DashboardReceivables | null;
};
export type DashboardReceivables = { debtTotal: string; debtCustomers: number; overdueTotal: string; overdueCount: number; pendingOrderBalance: string; creditTotal: string };
export function parseDashboardSummary(value: unknown, days: DashboardDays): DashboardSummary;
export function formatCopCompact(value: string | bigint): string;
export function formatAxis(value: string | bigint): string;
export function compare(current: string, previous: string): { direction: "up" | "down" | "equal"; text: string } | null;
export function isNegative(value: string): boolean;
export function bogotaTime(iso: string): string;
export function movementTime(iso: string, today: string): string;
export function weekday(day: string): string;
export function longDay(day: string): string;
export function plural(n: number, one: string, many: string): string;
