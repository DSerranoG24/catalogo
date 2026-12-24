import { Request } from "express";

export interface AuthenticatedRequest extends Request {
  /** The person of the session. */
  user?: {
    id: string;
    email: string;
    emailVerifiedAt?: string | null;
    hasLocalPassword?: boolean;
  };
  /** The business it works in (A-1b). Read it only through `inBusiness` (config/business-context.ts), which also says who acts. */
  business?: { id: string };
}
