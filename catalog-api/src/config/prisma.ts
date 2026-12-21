import { PrismaClient } from "@prisma/client";
import { makeRenewableClient } from "./database-recovery";

/**
 * T-4: espera y duración de toda transacción interactiva que no diga las suyas. Los 2 s de Prisma para empezar son pocos para la primera
 * después de una pausa.
 */
export const TRANSACTION_DEFAULTS = { maxWait: 5000, timeout: 10000 } as const;

const create = () => makeRenewableClient(() => new PrismaClient({ transactionOptions: TRANSACTION_DEFAULTS }));

const globalForPrisma = globalThis as unknown as {
  database: ReturnType<typeof create> | undefined;
};

const database = globalForPrisma.database ?? create();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.database = database;
}

export const prisma = database.client;

/** T-4: una lectura que se repite una vez si la conexión se perdió (database-recovery.ts). Nunca una escritura. */
export const readWithRetry = database.readWithRetry;
