import { Response, NextFunction } from "express";
import { isDatabaseFailure } from "../config/database-recovery";
import { AuthenticatedRequest } from "../types/auth.types";
import { verifiedSession } from "../services/session-version";
import { findUserById } from "../repositories/user.repository";

export function makeAuthenticate(lookup = findUserById) {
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

    const user = await lookup(payload.userId);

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

    next();
  } catch (error) {
    // T-4: the database, not the session, failed (also after the retry of findUserById). A 401 would make the panel close the session.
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
