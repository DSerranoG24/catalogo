import { Response, NextFunction } from "express";
import { isDatabaseFailure } from "../config/database-recovery";
import { AuthenticatedRequest } from "../types/auth.types";
import { verifiedSession } from "../services/session-version";
import { findSession } from "../repositories/user.repository";
import { BUSINESS_UNAVAILABLE } from "../config/business-context";

/** The business that the request asks for (contract, 7). It is no permission: the query says whether the person is in it. */
export const BUSINESS_HEADER = "x-business-id";

/**
 * `person`: the routes of the account itself (/me, /auth, /admin), which need no business and ignore the header.
 * The others need one: the header's or, without it, the own business of the person. A problem of the business is never a 401, which would make the
 * panel close the session.
 */
export function makeAuthenticate(lookup = findSession, scope: "business" | "person" = "business") {
return async function authenticate(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  try {
    const authorization = req.headers.authorization;

    if (!authorization) {
      return res.status(401).json({
        success: false,
        message: "Token requerido",
      });
    }

    const [scheme, token] = authorization.split(" ");

    if (scheme !== "Bearer" || !token) {
      return res.status(401).json({
        success: false,
        message: "Formato de autorización inválido",
      });
    }

    const payload = verifiedSession(token);

    const asked = scope === "person" ? undefined : req.headers[BUSINESS_HEADER];
    const businessId = asked === undefined ? payload.userId : typeof asked === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(asked) ? asked : "";
    const user = await lookup(payload.userId, businessId);

    if (!user || user.closedAt || user.sessionVersion !== payload.sessionVersion) {
      return res.status(401).json({
        success: false,
        message: "Sesión no válida. Inicia sesión de nuevo.",
      });
    }

    req.user = {
      id: user.id,
      email: user.email,
      emailVerifiedAt: user.emailVerifiedAt?.toISOString() ?? null,
      hasLocalPassword: Boolean(user.passwordHash),
    };

    if (scope === "business") {
      if (!user.businessOpen) return res.status(403).json(BUSINESS_UNAVAILABLE);
      req.business = { id: businessId };
    }

    next();
  } catch (error) {
    // T-4: the database, not the session, failed (also after the retry of findSession). A 401 would make the panel close the session.
    if (isDatabaseFailure(error)) {
      return res.status(503).json({
        success: false,
        error: "DATABASE_UNAVAILABLE",
        message: "El servidor no pudo leer la base de datos. Intenta de nuevo en unos segundos.",
      });
    }
    return res.status(401).json({
      success: false,
      message: "Token inválido o expirado",
    });
  }
}
}
export const authenticate = makeAuthenticate();
export const authenticatePerson = makeAuthenticate(findSession, "person");
