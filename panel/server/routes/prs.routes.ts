import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import prsRouter from "./prs.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/prs", prsRouter);
}
