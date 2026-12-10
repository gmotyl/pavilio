import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import agentsRouter from "./agents.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/agents", agentsRouter);
}
