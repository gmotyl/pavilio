import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import authMobileRouter from "./auth-mobile.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/auth", authMobileRouter);
}
