import type { Request, Response, NextFunction } from "express";
import { isApiPath } from "../lib/api-path.js";
import { verifySessionCookie } from "../lib/mobile-auth.js";
import { isTrustedLocalRequest } from "../lib/trusted-request.js";

export function mobileAuthMiddleware(req: Request, res: Response, next: NextFunction) {
  // Exact on purpose: another spelling of an exempt path is gated like any API path.
  if (req.path === "/api/auth/mobile-login") return next();
  if (isTrustedLocalRequest(req)) return next();
  if (verifySessionCookie(req)) return next();
  if (isApiPath(req.path)) {
    return res.status(401).json({ error: "mobile pairing required" });
  }
  return next();
}
