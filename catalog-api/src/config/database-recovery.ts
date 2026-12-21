import { Prisma } from "@prisma/client";

/**
 * T-4: la API se recupera sola de una conexión a la base que se perdió (docs/despliegue-t-4.md).
 *
 * Tras una pausa, el pool puede guardar conexiones que la red o el pooler ya olvidaron. Hay dos casos:
 * - Cerradas: la consulta falla enseguida (P1017), o la base no responde (P1001).
 * - Colgadas: nadie avisa. La consulta no termina nunca, ni con el `timeout` de la transacción, y su conexión queda ocupada. Cuando todas lo
 *   están, cada transacción nueva falla con P2028 y el proceso no se recupera. `$disconnect` tampoco sirve: también se queda esperando.
 *
 * Por eso una LECTURA tiene un límite de tiempo, y si falla por la conexión se repite UNA vez con un cliente de Prisma nuevo. El anterior no se
 * corta: deja de recibir consultas, termina lo que tenga en curso (una venta de otra petición) y se cierra después.
 * Una ESCRITURA nunca se repite aquí: sin su clave de idempotencia no se sabe si se aplicó.
 */
export const RECOVERABLE_CODES = new Set(["P1001", "P1017", "P2028", "DB_CONNECT"]);

/** La lectura no respondió a tiempo: su conexión puede estar colgada. */
export class DatabaseDeadlineError extends Error {
  readonly code = "DB_DEADLINE";
  constructor() { super("DB_DEADLINE"); this.name = "DatabaseDeadlineError"; }
}

/** Sin código, Prisma no pudo conectar (por ejemplo, PostgreSQL está arrancando): DB_CONNECT. */
const prismaCode = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError ? error.code
  : error instanceof Prisma.PrismaClientInitializationError ? error.errorCode ?? "DB_CONNECT" : undefined;

/** El código de un error recuperable, o null. */
export function recoverableCode(error: unknown): string | null {
  if (error instanceof DatabaseDeadlineError) return error.code;
  const code = prismaCode(error);
  return code && RECOVERABLE_CODES.has(code) ? code : null;
}

/** Falló la base, no los datos de quien pregunta. */
export const isDatabaseFailure = (error: unknown) => error instanceof DatabaseDeadlineError || error instanceof Prisma.PrismaClientKnownRequestError
  || error instanceof Prisma.PrismaClientInitializationError || error instanceof Prisma.PrismaClientUnknownRequestError || error instanceof Prisma.PrismaClientRustPanicError;

/** El código que va al log de un error de la base; nunca su mensaje, que puede llevar datos de la consulta. */
export const databaseCode = (error: unknown) => error instanceof DatabaseDeadlineError ? error.code : prismaCode(error) ?? "UNKNOWN";

/** Solo el código, la operación, la duración y si fue el reintento: nunca datos de una persona, consultas ni URLs. */
export type DatabaseEvent = { event: "DB_RECOVERABLE" | "DB_RETRY_OK" | "DB_RETRY_FAILED"; code: string; operation: string; ms: number; retry: boolean };
export const logDatabaseEvent = (entry: DatabaseEvent) => console.error(JSON.stringify(entry));

/** Mayor que el `timeout` de las transacciones de lectura: solo lo alcanza una conexión colgada. */
export const READ_DEADLINE_MS = 12_000;
/** Lo que un cliente retirado tiene para terminar lo que estaba haciendo: igual que la transacción más larga (60 s, borrar la tienda). */
export const RETIRE_AFTER_MS = 65_000;
/** Con la base caída o muy ocupada no se abre un cliente nuevo en cada petición. P1017 no espera: esa conexión ya se cerró. */
export const REPLACE_INTERVAL_MS = 10_000;
/** Retirados a la vez, como mucho: cada uno conserva sus conexiones hasta que se cierra. Al pasar de aquí se cierra ya el más antiguo. */
export const MAX_RETIRED = 4;

export type ReadWithRetry = <T>(operation: string, work: () => Promise<T>, deadlineMs?: number) => Promise<T>;

async function withDeadline<T>(work: () => Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new DatabaseDeadlineError()), ms); });
  try { return await Promise.race([work(), late]); } finally { clearTimeout(timer); }
}

/** `renew(generation, code)` cambia el cliente, salvo que otra lectura ya lo haya cambiado desde `generation`. */
export function makeReadRetry(generation: () => number, renew: (since: number, code: string) => void, log: (entry: DatabaseEvent) => void = logDatabaseEvent): ReadWithRetry {
  return async (operation, work, deadlineMs = READ_DEADLINE_MS) => {
    const since = generation(), started = Date.now();
    try {
      return await withDeadline(work, deadlineMs);
    } catch (error) {
      const code = recoverableCode(error);
      if (!code) throw error;
      log({ event: "DB_RECOVERABLE", code, operation, ms: Date.now() - started, retry: false });
      renew(since, code);
      const again = Date.now();
      try {
        const result = await withDeadline(work, deadlineMs);
        log({ event: "DB_RETRY_OK", code, operation, ms: Date.now() - again, retry: true });
        return result;
      } catch (second) {
        // Un error propio de la consulta (P2002, PRODUCT_NOT_FOUND) dice que la base ya responde.
        const failed = isDatabaseFailure(second) && recoverableCode(second);
        log({ event: failed ? "DB_RETRY_FAILED" : "DB_RETRY_OK", code: failed || code, operation, ms: Date.now() - again, retry: true });
        throw second;
      }
    }
  };
}

type Closable = { $disconnect(): Promise<void> };
const retries = new WeakMap<object, ReadWithRetry>();

/**
 * Un cliente que se puede reemplazar sin que lo note quien lo usa: `client` siempre pasa cada llamada al vigente. No lo guardes por partes
 * (`const { user } = prisma`): esa parte seguiría en el anterior.
 */
export function makeRenewableClient<T extends Closable>(create: () => T, { log = logDatabaseEvent, retireAfterMs = RETIRE_AFTER_MS, intervalMs = REPLACE_INTERVAL_MS } = {}) {
  let current = create(), generation = 0, renewedAt = -Infinity;
  const retired = new Map<T, NodeJS.Timeout>();
  const drop = (old: T) => { clearTimeout(retired.get(old)); retired.delete(old); return old.$disconnect().catch(() => undefined); };
  const renew = (since: number, code: string) => {
    if (since !== generation || (code !== "P1017" && Date.now() - renewedAt < intervalMs)) return;
    if (retired.size >= MAX_RETIRED) void drop(retired.keys().next().value!);
    const old = current;
    current = create(); generation++; renewedAt = Date.now();
    const timer = setTimeout(() => { void drop(old); }, retireAfterMs);
    timer.unref(); retired.set(old, timer);
  };
  const disconnectAll = async () => {
    // Un cliente retirado con conexiones colgadas no termina de cerrarse: no se espera.
    for (const old of [...retired.keys()]) void drop(old);
    await current.$disconnect();
  };
  const client = new Proxy(current, {
    get(_first, key) {
      if (key === "$disconnect") return disconnectAll;
      const value: unknown = Reflect.get(current, key, current);
      return typeof value === "function" ? value.bind(current) : value;
    },
  });
  const readWithRetry = makeReadRetry(() => generation, renew, log);
  retries.set(client, readWithRetry);
  return { client, readWithRetry };
}

/**
 * La lectura con reintento del cliente que usa cada repositorio. El de una prueba, que no se puede reemplazar, repite la lectura con el mismo.
 */
export function readRetryFor(client: object): ReadWithRetry {
  let retry = retries.get(client);
  if (!retry) retries.set(client, retry = makeReadRetry(() => 0, () => undefined));
  return retry;
}
