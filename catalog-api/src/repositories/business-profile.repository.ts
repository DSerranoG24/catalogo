import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { readRetryFor } from "../config/database-recovery";
import type { SaveBusinessProfile } from "../schemas/business-profile.schema";
import { storeMissing } from "../services/owner-store";
import { isStoredFilePath } from "../services/storage-path";
import { InventoryV2Error } from "./inventory-v2.repository";
import { enqueueStoredFiles } from "./product-image-cleanup.repository";
import { makeStoreWrite } from "./store-operations";

/** «Mi negocio», C-7 (docs/catalog-contract.md, 4.7): one ficha per account with the data of the business. */
const shared = {
  description: true, logoUrl: true, whatsappPhone: true, whatsappMessage: true, phone: true, email: true, address: true, businessHours: true,
  mapUrl: true, instagramUrl: true, facebookUrl: true, tiktokUrl: true, nit: true, quotationTerms: true,
} as const;
type Field = keyof typeof shared;
export const BUSINESS_FIELDS = Object.keys(shared) as Field[];
/** `logoUrl` is the private path in Storage. `saved`: there is a ficha; otherwise these are the data of the store, only as a proposal. */
export type BusinessData = { name: string; country: string; saved: boolean; version: number } & Record<Field, string | null>;
type Reader = Pick<Prisma.TransactionClient, "businessProfile" | "catalog">;

/**
 * The only reader of the business: the ficha or, while the owner has not saved one, the store. The public store, the quotations, the
 * WhatsApp messages, the reminders of Cartera and the rule to publish ask here. It never writes.
 */
export async function datosDelNegocio(ownerId: string, database: Reader = prisma): Promise<BusinessData> {
  const profile = await database.businessProfile.findUnique({ where: { ownerId }, select: { ...shared, businessName: true, country: true, version: true } });
  if (profile) { const { businessName, ...data } = profile; return { ...data, name: businessName ?? "", saved: true }; }
  const store = await database.catalog.findFirst({ where: { userId: ownerId }, select: { ...shared, name: true } });
  return { ...(Object.fromEntries(BUSINESS_FIELDS.map(field => [field, store?.[field] ?? null])) as Record<Field, string | null>), name: store?.name ?? "", country: "CO", saved: false, version: 0 };
}

/** The same row with the data of the business: only the fields the query selected, so a private one never joins a public answer. */
export function withBusiness<T extends object>(row: T, business: BusinessData): T {
  if (!business.saved) return row;
  const own = (["name", ...BUSINESS_FIELDS] as const).filter(field => field in row);
  return { ...row, ...Object.fromEntries(own.map(field => [field, business[field]])) };
}

const fail = (code: string, details?: Record<string, unknown>): never => { throw new InventoryV2Error(code, details); };
type Tx = Prisma.TransactionClient;

export function makeBusinessProfileRepository(database = prisma) {
  const write = makeStoreWrite(database);
  const retry = readRetryFor(database);
  const get = (ownerId: string) => retry("business.read", () => database.$transaction(tx => datosDelNegocio(ownerId, tx), { isolationLevel: "RepeatableRead" }));
  /** The store first: PUT /catalogs/:id and the publication decide with the same row locked. */
  async function lock(tx: Tx, ownerId: string, expectedVersion: number) {
    const [store] = await tx.$queryRaw<{ published: boolean }[]>`SELECT (active AND "archivedAt" IS NULL) AS published FROM catalogs WHERE "userId" = ${ownerId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "ownerId" FROM business_profiles WHERE "ownerId" = ${ownerId} FOR UPDATE`;
    const current = await datosDelNegocio(ownerId, tx);
    if (current.version !== expectedVersion) fail("VERSION_CONFLICT");
    return { current, published: store?.published ?? false };
  }
  return {
    get,
    /** The receipt keeps only the version (C-7b): these are personal data. The answer is the ficha as it is now. */
    async save(ownerId: string, { operationId, requestId: _requestId, expectedVersion, ...data }: SaveBusinessProfile) {
      const { idempotent } = await write(ownerId, operationId, "BUSINESS_PROFILE", ownerId, { expectedVersion, ...data }, "money", async tx => {
        const { current, published } = await lock(tx, ownerId, expectedVersion);
        // A public store keeps what it needs to receive orders. One already public without WhatsApp can still be edited.
        const before = storeMissing(current), missing = storeMissing({ name: data.businessName, whatsappPhone: data.whatsappPhone }).filter(field => !before.includes(field));
        if (published && missing.length) fail("BUSINESS_NEEDED_BY_STORE", { missing });
        // The first save keeps the logo the owner saw in the proposal. It is the same file: the cleanup asks both rows before removing it.
        if (current.saved) await tx.businessProfile.update({ where: { ownerId }, data: { ...data, version: { increment: 1 } } });
        else await tx.businessProfile.create({ data: { ownerId, ...data, logoUrl: current.logoUrl } });
        return { result: { version: current.version + 1 } };
      });
      return { result: await get(ownerId), idempotent };
    },
    /** `path`: the file just uploaded, or null to leave the business without a logo. `digest` identifies the image of a retry. */
    async setLogo(ownerId: string, input: { operationId: string; expectedVersion: number }, path: string | null, digest: string | null) {
      const { idempotent } = await write(ownerId, input.operationId, "BUSINESS_LOGO", ownerId, { expectedVersion: input.expectedVersion, digest }, "money", async tx => {
        const { current } = await lock(tx, ownerId, input.expectedVersion);
        if (!current.saved) fail("BUSINESS_NOT_SAVED");
        await tx.businessProfile.update({ where: { ownerId }, data: { logoUrl: path, version: { increment: 1 } } });
        // The worker removes it unless the store still names it.
        if (current.logoUrl && current.logoUrl !== path && isStoredFilePath(current.logoUrl)) await enqueueStoredFiles(tx, [current.logoUrl]);
        return { result: { version: current.version + 1 } };
      });
      return { result: await get(ownerId), idempotent };
    },
  };
}
export type BusinessProfileRepository = ReturnType<typeof makeBusinessProfileRepository>;
