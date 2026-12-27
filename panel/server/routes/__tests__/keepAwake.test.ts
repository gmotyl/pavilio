import { expect, it, vi } from "vitest";
import request from "supertest";
import type { HostPlatform } from "../../lib/host-platform.js";
import { makeApp } from "../../test-kit";

const host = vi.hoisted(() => ({ platform: "wsl" as HostPlatform }));
vi.mock("../../lib/host-platform.js", () => ({ detectHostPlatform: () => host.platform }));

import keepAwakeRouter from "../keepAwake.js";

it("answers supported only in WSL", async () => {
  const app = makeApp(keepAwakeRouter, "/api/keep-awake");
  const platforms: HostPlatform[] = ["wsl", "linux", "darwin", "win32"];
  for (const platform of platforms) {
    host.platform = platform;
    const res = await request(app).get("/api/keep-awake");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ supported: platform === "wsl" });
  }
});
