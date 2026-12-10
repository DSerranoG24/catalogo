import { randomUUID } from "node:crypto";

/**
 * S-2: server errors are logged as one JSON line with a fixed event, the error's class, a short code, the route pattern
 * and a correlation id. Never the error's message, stack, query or request body: a Prisma validation error carries the
 * arguments of the query (names, phones, reasons), and personal data must not reach the logs (Agents.md).
 */
type RequestLike = { method?: string; baseUrl?: string; route?: { path?: unknown } };

const NAME = /^[A-Za-z][A-Za-z0-9_]{0,59}$/;
// Prisma (P2002), Node (ECONNREFUSED), body-parser (entity.parse.failed) and the API's own codes.
const CODE = /^[A-Za-z0-9_.]{1,60}$/;
// A message is logged only when it is one of the API's codes (`throw new Error("VERSION_CONFLICT")`).
const MESSAGE_CODE = /^[A-Z][A-Z0-9_]{2,59}$/;

export function errorSummary(error: unknown) {
  if (typeof error !== "object" || error === null) return { name: typeof error, code: null };
  const candidate = error as { name?: unknown; code?: unknown; message?: unknown };
  const name = typeof candidate.name === "string" && NAME.test(candidate.name) ? candidate.name : "Error";
  const code = typeof candidate.code === "string" && CODE.test(candidate.code) ? candidate.code
    : typeof candidate.message === "string" && MESSAGE_CODE.test(candidate.message) ? candidate.message : null;
  return { name, code };
}

/** The route's pattern (`/api/sales/:id`), never the URL: no ids, slugs, tokens or query text. */
export function routeOf(req: RequestLike) {
  const path = typeof req.route?.path === "string" ? req.route.path : "";
  return `${req.baseUrl ?? ""}${path}` || "unmatched";
}

/** Logs a server error without its content and returns the correlation id written in the line. */
export function logServerError(event: string, error: unknown, req?: RequestLike) {
  const errorId = randomUUID();
  console.error(JSON.stringify({ event, errorId, ...errorSummary(error), ...(req ? { method: req.method ?? null, route: routeOf(req) } : {}) }));
  return errorId;
}
