import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import filesRouter from "./files.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/files", filesRouter);
}
