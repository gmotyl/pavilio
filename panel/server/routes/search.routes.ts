import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import searchRouter from "./search.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/search", searchRouter);
}
