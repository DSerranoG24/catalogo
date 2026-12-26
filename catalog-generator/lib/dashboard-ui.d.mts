export { formatCop } from "./sales-ui.mjs";
export type DashboardDays = 7 | 30 | 90;
export type RecentSale = { kind: "SALE"; id: string; status: "CONFIRMED" | "DELIVERED" | "CANCELLED" | "RETURNED"; total: string; at: string; customerName: string | null };
export type PeriodKey = "hoy" | "ayer" | "7d" | "mes" | "mes_anterior";
/** What the owner chose; it is what the browser remembers. */
export type PeriodChoice = PeriodKey | `rango:${string}:${string}`;
type PeriodFigures = { from: string; to: string; salesTotal: string; salesCount: number; costOfSales: string; /** F2c-8: part of costOfSales; absent with an older API. */ supplierReturnLoss?: string; /** F2c-8: also part of costOfSales. */ writeOffLoss?: string; grossProfit: string; expensesTotal: string | null; netProfit: string };
export type DashboardPeriod = PeriodFigures & { key: PeriodKey | "rango"; salesWithoutCostCount: number; undelivered: { count: number; total: string }; previous: PeriodFigures };
export const PERIODS: { key: PeriodKey; label: string }[];
export const MAX_RANGE_DAYS: number;
export function costLines(period: { costOfSales: string; supplierReturnLoss?: string; writeOffLoss?: string }): { sold: string; loss: string | null; writeOff: string | null };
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
  attention: { lowStockCount: number; outOfStockCount: number; pendingOrdersCount: number; scheduledDueSoonCount?: number; scheduledOverdueCount?: number; /** F4-6. */ serviceRemindersCount?: number; serviceAbandonCount?: number; /** F2c-6: debts, not suppliers. */ payablesOverdueCount?: number; payablesDueSoonCount?: number };
  salesSeries: { date: string; total: string }[];
  recent: RecentSale[];
  setup: { hasInventoryItems: boolean; hasPublishedCatalog: boolean; hasSales: boolean; /** F2c-6; absent with an older API. */ hasPurchases?: boolean; /** F2c-7: debts from before Vitrinaya. */ hasSupplierDebts?: boolean };
  modules: { expenses: boolean; scheduledExpenses?: boolean; receivables?: boolean; purchases?: boolean };
  /** F2-3 Cartera figures; null when the API does not send them (older API or module off). */
  receivables: DashboardReceivables | null;
  /** F2c-6 Compras; both null with an older API. */
  purchases: DashboardPurchases | null;
  payables: DashboardPayables | null;
};
export type DashboardReceivables = { debtTotal: string; debtCustomers: number; overdueTotal: string; overdueCount: number; pendingOrderBalance: string; creditTotal: string };
type PurchaseFigures = { invested: string; /** Negative when an abono of another period was reversed in this one. */ paid: string; purchasesCount: number };
export type DashboardPurchases = PurchaseFigures & { /** F2c-7. */ returned?: { total: string; credited: string; refunded: string; returnsCount: number }; previous: PurchaseFigures };
type DueDebts = { count: number; total: string; suppliers: number; items: { supplierId: string; name: string; count: number; total: string; dueDate: string }[] };
export type DashboardPayables = { balance: string; /** F2c-7: in favour with the suppliers. */ credit?: string; suppliers: number; overdue: DueDebts; dueSoon: DueDebts };
export function payableRows(payables: DashboardPayables, today: string): { key: string; overdue: boolean; supplierId: string | null; name: string; total: string; text: string; detail: string }[];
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
