import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import keepAwakeRouter from "./keepAwake.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/keep-awake", keepAwakeRouter);
}
