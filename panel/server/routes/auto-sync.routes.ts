import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import autoSyncRouter from "./auto-sync.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/auto-sync", autoSyncRouter);
}
