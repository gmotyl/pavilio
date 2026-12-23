import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import phoneboxRouter, { hideUnreadableBody } from "./phonebox.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/phonebox", phoneboxRouter);
  app.use("/api/phonebox", hideUnreadableBody);
}
