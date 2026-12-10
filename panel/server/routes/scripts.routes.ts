import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import scriptsRouter from "./scripts.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api", scriptsRouter);
}
