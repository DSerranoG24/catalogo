import { Prisma, PrismaClient } from "@prisma/client";
import { makeRenewableClient } from "./database-recovery";

/**
 * T-4: espera y duración de toda transacción interactiva que no diga las suyas. Los 2 s de Prisma para empezar son pocos para la primera
 * después de una pausa.
 */
export const TRANSACTION_DEFAULTS = { maxWait: 5000, timeout: 10000 } as const;

/**
 * A-1c: los modelos cuyo `actorId` lo pone la base (quién escribió la fila). Ninguna lectura lo trae sin pedirlo: varias respuestas y recibos
 * llevan la fila entera, y el autor no debe salir en ellos. Quien lo necesite lo pide con `select` u `omit: { actorId: false }`.
 */
export const AUTHOR_OMITTED = Object.fromEntries(Prisma.dmmf.datamodel.models.filter(model => model.fields.some(field => field.name === "actorId" && !field.isRequired))
  .map(model => [model.name[0]!.toLowerCase() + model.name.slice(1), { actorId: true }]));

const create = () => makeRenewableClient(() => new PrismaClient({ transactionOptions: TRANSACTION_DEFAULTS, omit: AUTHOR_OMITTED }) as PrismaClient);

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
