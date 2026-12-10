import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import terminalRouter from "./terminal.js";

export function mount(app: Express, _ctx: ApiRoutesContext): void {
  app.use("/api/terminal", terminalRouter);
}
