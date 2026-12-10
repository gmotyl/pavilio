import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import agentSettingsRouter from "./agent-settings.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/agent-settings", agentSettingsRouter);
}
