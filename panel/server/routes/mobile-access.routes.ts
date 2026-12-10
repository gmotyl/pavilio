import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import mobileAccessRouter from "./mobile-access.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/mobile-access", mobileAccessRouter);
}
