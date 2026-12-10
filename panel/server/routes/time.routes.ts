import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import { mountTimeRoutes } from "./time.js";

export function mount(app: Express, ctx: ApiRoutesContext): void {
  mountTimeRoutes(app, { projectsDir: ctx.projectsDir, hostname: ctx.hostname });
}
