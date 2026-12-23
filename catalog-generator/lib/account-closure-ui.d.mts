export type ClosurePreview = { unresolvedOrders: number; undeliveredSales: number; pendingOrderBalance: string; balanceDue: string;
  customerCredit: { total: string; customers: number }; refundDue: { total: string; sales: number };
  /** F2-3: open opening debts; zero when the API does not send them. */
  openingDebts: { total: string; count: number }; /** F2c-4: what the owner owes to suppliers; zero when the API does not send it. */ supplierDebts: { total: string; suppliers: number }; requiresConfirmation: boolean };
export function parseClosurePreview(value: unknown): ClosurePreview;
export function closureNoticeRows(preview: ClosurePreview, format: (value: string) => string): { key: string; label: string; value: string }[];
export function supplierDebtNotice(preview: ClosurePreview, format: (value: string) => string): string | null;
