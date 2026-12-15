import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import { createTodoRouter } from "./todo.js";

export function mount(app: Express, ctx: ApiRoutesContext): void {
  app.use("/api/todo", createTodoRouter({ workspaceRoot: ctx.workspaceRoot, projectsDir: ctx.projectsDir }));
}
