import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import skillsRouter from "./skills.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/skills", skillsRouter);
}
