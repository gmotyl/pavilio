import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import systemRouter from "./system.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/system", systemRouter);
}
