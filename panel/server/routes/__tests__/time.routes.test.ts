import { describe, expect, it, vi } from "vitest";
import express from "express";

vi.mock("../time.js", () => ({ mountTimeRoutes: vi.fn() }));

import { mountTimeRoutes } from "../time.js";
import { mount } from "../time.routes.js";
import type { ApiRoutesContext } from "../index.js";

/** Distinct values so a swapped or dropped field cannot pass. */
const STUB_CTX: ApiRoutesContext = {
  ttsHolder: {} as ApiRoutesContext["ttsHolder"],
  openaiCatalog: {} as ApiRoutesContext["openaiCatalog"],
  openaiBaseUrl: () => undefined,
  usageStore: {} as ApiRoutesContext["usageStore"],
  answerCache: {} as ApiRoutesContext["answerCache"],
  workspaceRoot: "/tmp/pavilio-time-routes-test-workspace",
  projectsDir: "/tmp/pavilio-time-routes-test-workspace/projects",
  hostname: "time-routes-test-host",
};

describe("time.routes mount", () => {
  it("passes ctx.projectsDir and ctx.hostname to mountTimeRoutes", () => {
    const app = express();
    mount(app, STUB_CTX);
    expect(mountTimeRoutes).toHaveBeenCalledTimes(1);
    expect(mountTimeRoutes).toHaveBeenCalledWith(app, {
      projectsDir: STUB_CTX.projectsDir,
      hostname: STUB_CTX.hostname,
    });
  });
});
