import type { Sale } from "./sales-ui.mjs";
import type { SalePayments } from "./sale-detail-ui.mjs";

export type CreditLimitFigures = { creditLimit: string; currentBalance: string; resultingBalance: string };
export type SaleFiado = { balance: string; dueDate: string | null; overdue: boolean };
export function bogotaToday(now?: Date): string;
export function isCalendarDay(value: unknown): boolean;
export function addDays(day: string, days: number): string;
export function formatDay(value: unknown): string | null;
export function dayOf(value: unknown): string | null;
export function parseReceivableSettings(value: unknown): { defaultTermDays: number };
export function parseTerm(text: unknown): number | null;
export const TERM_ERROR: string;
export function dueDateFor(termDays: number, today?: string): string;
export function creditLimitNotice(details: unknown): CreditLimitFigures | null;
export function fiadoOf(sale: Sale, payments: SalePayments | null, today?: string): SaleFiado | null;
export function dueDateError(value: string, current: string | null): string | null;
