import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import mockupsRouter from "./mockups.js";
import markRouter from "./mark.js";
import qaRouter from "./qa.js";
import projectsRouter from "./projects.js";

// Order matters: Express matches in registration order, so the more specific
// sub-routers stay ahead of the general projects router.
export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/projects", mockupsRouter);
  app.use("/api/projects", markRouter);
  app.use("/api/projects", qaRouter);
  app.use("/api/projects", projectsRouter);
}
