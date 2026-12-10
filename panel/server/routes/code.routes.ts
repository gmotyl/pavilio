import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import codeRouter from "./code.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/code", codeRouter);
}
