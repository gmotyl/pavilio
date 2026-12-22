import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import pushRouter from "./push.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/push", pushRouter);
}
