import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import gitRouter from "./git.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/git", gitRouter);
}
