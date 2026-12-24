import { AsyncLocalStorage } from "node:async_hooks";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../types/auth.types";

/**
 * A-1b (docs/business-contract.md, 7, 8 and 10): the data belong to a business and a person acts in it.
 *
 * A private route only gets the id of its business through `inBusiness`, which at the same time says who is acting. The repositories receive the
 * business as always (their first argument, `ownerId` or `userId`) and sign what they write with `authorIn(businessId)`.
 */
const acting = new AsyncLocalStorage<{ businessId: string; personId: string }>();

/** Runs `work` with the business of the session. The guard of the route already put it in the request; without it there is no way to its data. */
export function inBusiness<T>(req: AuthenticatedRequest, work: (businessId: string) => T): T {
  if (!req.user || !req.business) throw new Error("BUSINESS_NOT_RESOLVED");
  const context = { businessId: req.business.id, personId: req.user.id };
  return acting.run(context, () => work(context.businessId));
}

/**
 * Who signs a change in this business: the person of the session. Outside a request (workers, scripts) it is the owner of the business of its same
 * id; in a business with an id of its own the database refuses it. A change of another business inside a request is a mistake of the code.
 */
export function authorIn(businessId: string): string {
  const context = acting.getStore();
  if (!context) return businessId;
  if (context.businessId !== businessId) throw new Error("AUTHOR_OUTSIDE_BUSINESS");
  return context.personId;
}

/**
 * The business was closed, or the person left it, while the request was waiting. In the own business of the person it is its account that was closed:
 * ACCOUNT_CLOSED, as always (401). In another one it is never a 401: the panel would close the session of all its businesses.
 */
export const closedBusinessError = (businessId: string) => new Error(authorIn(businessId) === businessId ? "ACCOUNT_CLOSED" : "BUSINESS_UNAVAILABLE");

export const BUSINESS_UNAVAILABLE = { success: false, error: "BUSINESS_UNAVAILABLE", message: "Ya no tienes acceso a este negocio. Elige otro para continuar." };
/** Answers that error (403) in the `catch` of a route. */
export function businessUnavailable(error: unknown, res: Response): boolean {
  if (!(error instanceof Error) || error.message !== "BUSINESS_UNAVAILABLE") return false;
  res.status(403).json(BUSINESS_UNAVAILABLE);
  return true;
}
