import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import archiveRouter from "./archive.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/archive", archiveRouter);
}
