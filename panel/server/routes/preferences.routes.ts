import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import preferencesRouter from "./preferences.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api", preferencesRouter);
}
