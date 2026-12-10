import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import activityLedRouter from "./activityLed.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api", activityLedRouter);
}
