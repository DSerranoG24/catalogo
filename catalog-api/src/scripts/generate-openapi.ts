import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { registerSchema, loginSchema } from "../schemas/auth.schema";
import { updateCatalogSchema } from "../schemas/catalog.schema";
import { deleteCatalogPermanentlySchema, deleteOrphansSchema } from "../schemas/catalog-deletion.schema";
import { saveBusinessProfileSchema } from "../schemas/business-profile.schema";
import { saveBrandSchema } from "../schemas/store-brand.schema";
import { createStoreSchema, storeCategoriesSchema, storeFeaturedSchema, storePublicationSchema } from "../schemas/owner-store.schema";
import { createPublicOrderSchema, storeQuoteSchema, updateOrderSchema } from "../schemas/order.schema";
import { createCustomerSchema, updateCustomerSchema, customerListSchema } from "../schemas/customer.schema";
import { createSaleSchema, updateDraftSaleSchema, convertOrderToSaleSchema, confirmSaleSchema, deliverSaleSchema, cancelSaleSchema, returnSaleSchema, salePaymentsSchema,
  voidSalePaymentSchema, replaceSalePaymentSchema, openClaimSchema, exchangeClaimSchema, rejectClaimSchema, closeClaimSchema, saleCustomerLinkSchema, saleRefundSchema, creditRefundSchema, creditRefundVoidSchema } from "../schemas/sales.schema";
import { receiptSchema, receiptVoidSchema, applyCreditSchema, openingDebtSchema, openingDebtVoidSchema, dueDateChangeSchema, paymentTermsSchema, receivableSettingsSchema, receivablesListSchema } from "../schemas/receivables.schema";
import { bucketActionSchema, convertProductSchema, createProductSchema, receiveUnitsSchema } from "../schemas/inventory-v2.schema";
import { accountClosureSchema } from "../schemas/account-closure.schema";
import { orderCustomerPreviewSchema, confirmOrderCustomerSchema, orderCustomerMatchesSchema } from "../schemas/order-customer.schema";
import { customerSalesQuerySchema } from "../schemas/customer-sales.schema";
import { dashboardQuerySchema } from "../services/dashboard-summary";
import { expenseOverviewSchema } from "../repositories/expense-overview.repository";
import { cancelScheduledSchema, createRecurringSchema, createScheduledSchema, payScheduledSchema, recurringListSchema, recurringStateSchema, scheduledListSchema,
  updateRecurringSchema, updateScheduledSchema } from "../schemas/scheduled-expense.schema";
import { quickSaleSchema, advanceServiceOrderSchema, approveServiceOrderSchema, cancelServiceOrderSchema, createQuickOrderSchema, createRepairOrderSchema, deleteUnlockSchema, deliverServiceOrderSchema, estimateServiceOrderSchema, deviceServiceOrderSchema, voidAdvanceSchema, intakeServiceOrderSchema, priceServiceOrderSchema, quoteServiceOrderSchema, serviceNoteSchema, serviceOrderListSchema,
  partOptionsSchema, rejectServiceOrderSchema, returnPartSchema, servicePhotoSchema, serviceSettingsSchema, stepServiceOrderSchema, usePartSchema, unlockServiceOrderSchema,
  abandonSchema, addProductSchema, colleagueCostSchema, createWarrantyOrderSchema, passToStockSchema, reminderSchema, returnColleagueSchema, sendColleagueSchema, stockOptionsSchema } from "../schemas/service-order.schema";

/**
 * `openapi.json` is written in two parts (T-3). The operations (paths, descriptions, answers) are written by hand in the file itself. The
 * schemas of what the API accepts come from Zod: this script puts them in their place and leaves the rest as it was, so it can be run at any
 * time. `src/openapi.test.ts` fails when the schemas are out of date, or an operation is not a route of the application.
 */
const schemas = {
  Register: registerSchema,
  Login: loginSchema,
  GoogleLogin: z.object({ idToken: z.string().min(1).max(10_000) }),
  UpdateCatalog: updateCatalogSchema,
  DeleteCatalogPermanently: deleteCatalogPermanentlySchema,
  DeleteStorageOrphans: deleteOrphansSchema,
  SaveBusinessProfile: saveBusinessProfileSchema,
  CreateStore: createStoreSchema,
  StorePublication: storePublicationSchema,
  StoreFeatured: storeFeaturedSchema,
  StoreCategories: storeCategoriesSchema,
  StoreBrand: saveBrandSchema,
  CreatePublicOrder: createPublicOrderSchema,
  StoreQuote: storeQuoteSchema,
  UpdateOrder: updateOrderSchema,
  CreateCustomer: createCustomerSchema,
  UpdateCustomer: updateCustomerSchema,
  CustomerListQuery: customerListSchema,
  CustomerSalesQuery: customerSalesQuerySchema,
  CreateSale: createSaleSchema,
  UpdateDraftSale: updateDraftSaleSchema,
  ConvertOrderToSale: convertOrderToSaleSchema,
  ConfirmSale: confirmSaleSchema,
  DeliverSale: deliverSaleSchema,
  CancelSale: cancelSaleSchema,
  ReturnSale: returnSaleSchema,
  SalePayments: salePaymentsSchema,
  VoidSalePayment: voidSalePaymentSchema,
  SaleCustomerLink: saleCustomerLinkSchema,
  SaleRefund: saleRefundSchema,
  CreditRefund: creditRefundSchema,
  CreditRefundVoid: creditRefundVoidSchema,
  AccountClosure: accountClosureSchema,
  OrderCustomerPreview: orderCustomerPreviewSchema,
  ConfirmOrderCustomer: confirmOrderCustomerSchema,
  OrderCustomerMatches: orderCustomerMatchesSchema,
  DashboardSummaryQuery: dashboardQuerySchema,
  ExpenseOverviewQuery: expenseOverviewSchema,
  ScheduledListQuery: scheduledListSchema,
  CreateScheduledPayment: createScheduledSchema,
  UpdateScheduledPayment: updateScheduledSchema,
  PayScheduledPayment: payScheduledSchema,
  CancelScheduledPayment: cancelScheduledSchema,
  RecurringListQuery: recurringListSchema,
  CreateRecurringExpense: createRecurringSchema,
  UpdateRecurringExpense: updateRecurringSchema,
  RecurringExpenseState: recurringStateSchema,
  CreateRepairOrder: createRepairOrderSchema,
  CreateQuickOrder: createQuickOrderSchema,
  ServiceOrderListQuery: serviceOrderListSchema,
  ServiceOrderStep: stepServiceOrderSchema,
  QuoteServiceOrder: quoteServiceOrderSchema,
  ApproveServiceOrder: approveServiceOrderSchema,
  CancelServiceOrder: cancelServiceOrderSchema,
  RejectServiceOrder: rejectServiceOrderSchema,
  UseServicePart: usePartSchema,
  ReturnServicePart: returnPartSchema,
  ServicePartOptionsQuery: partOptionsSchema,
  PriceServiceOrder: priceServiceOrderSchema,
  UnlockServiceOrder: unlockServiceOrderSchema,
  DeleteServiceOrderUnlock: deleteUnlockSchema,
  CorrectServiceOrderIntake: intakeServiceOrderSchema,
  ServiceNote: serviceNoteSchema,
  ServicePhotoOperation: servicePhotoSchema,
  ServiceSettings: serviceSettingsSchema,
  DeliverServiceOrder: deliverServiceOrderSchema,
  EstimateServiceOrder: estimateServiceOrderSchema,
  QuickServiceSale: quickSaleSchema,
  CreateWarrantyOrder: createWarrantyOrderSchema,
  AddServiceProduct: addProductSchema,
  SendServiceOrderToColleague: sendColleagueSchema,
  ReturnServiceOrderFromColleague: returnColleagueSchema,
  ServiceColleagueCost: colleagueCostSchema,
  ServiceOrderReminder: reminderSchema,
  AbandonServiceOrder: abandonSchema,
  PassServiceOrderToStock: passToStockSchema,
  ServiceStockOptionsQuery: stockOptionsSchema,
  CorrectServiceOrderDevice: deviceServiceOrderSchema,
  ServiceOrderAdvance: advanceServiceOrderSchema,
  VoidServiceOrderAdvance: voidAdvanceSchema,
  ReplaceSalePayment: replaceSalePaymentSchema,
  CustomerReceipt: receiptSchema,
  CustomerReceiptVoid: receiptVoidSchema,
  ApplyCustomerCredit: applyCreditSchema,
  CreateOpeningDebt: openingDebtSchema,
  VoidOpeningDebt: openingDebtVoidSchema,
  ChangeDueDate: dueDateChangeSchema,
  SalePaymentTerms: paymentTermsSchema,
  ReceivableSettings: receivableSettingsSchema,
  ReceivablesListQuery: receivablesListSchema,
  CreateInventoryProduct: createProductSchema,
  InventoryBucketAction: bucketActionSchema,
  ReceiveInventoryUnits: receiveUnitsSchema,
  ConvertInventoryProduct: convertProductSchema,
  OpenWarrantyClaim: openClaimSchema,
  ExchangeWarrantyClaim: exchangeClaimSchema,
  RejectWarrantyClaim: rejectClaimSchema,
  CloseWarrantyClaim: closeClaimSchema,
} satisfies Record<string, z.ZodType>;

type Contract = { openapi: string; info: object; paths: Record<string, Record<string, unknown>>; components: { schemas: Record<string, unknown> } & Record<string, unknown> };
export const CONTRACT = resolve(__dirname, "../../openapi.json");
export const readContract = () => JSON.parse(readFileSync(CONTRACT, "utf8")) as Contract;

/** The contract with its schemas as Zod has them now. A schema that is not in the list above is refused. */
export function withSchemas(contract: Contract): Contract {
  const unknown = Object.keys(contract.components.schemas).filter(name => !(name in schemas));
  if (unknown.length) throw new Error(`Esquemas de openapi.json sin su esquema Zod en generate-openapi.ts: ${unknown.join(", ")}`);
  const written = contract.components.schemas, order = Object.keys(written);
  const generated = Object.fromEntries(Object.entries(schemas).map(([name, schema]) => {
    const jsonSchema = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });
    delete jsonSchema.$schema;
    // One that says the same stays as it was written: a change of the contract is not lost among keys in another order.
    return [name, isDeepStrictEqual(JSON.parse(JSON.stringify(jsonSchema)), written[name]) ? written[name] : jsonSchema] as const;
  }).sort(([a], [b]) => (order.indexOf(a) + 1 || Infinity) - (order.indexOf(b) + 1 || Infinity) || 0));
  return { ...contract, components: { ...contract.components, schemas: generated } };
}

if (require.main === module) {
  writeFileSync(CONTRACT, `${JSON.stringify(withSchemas(readContract()), null, 2)}\n`, "utf8");
  console.log("openapi.json: esquemas al día");
}
