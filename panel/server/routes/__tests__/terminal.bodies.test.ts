import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { configMock, makeApp, withProjectsDir } from "../../test-kit";

const projects = withProjectsDir();
vi.mock("../../config", () => configMock(() => projects.dir()));
vi.mock("../../lib/terminal-manager", () => ({
  createSession: vi.fn(() => ({ id: "s1" })),
  listSessions: vi.fn(() => []),
  closeSession: vi.fn(),
  updateSession: vi.fn((id: string) => id === "s1"),
}));
vi.mock("../../lib/project-default-user", () => ({ getDefaultUser: vi.fn() }));

import terminalRouter from "../terminal";
import { createSession, updateSession } from "../../lib/terminal-manager";
import { getDefaultUser } from "../../lib/project-default-user";

const app = () => makeApp(terminalRouter, "/api/terminal");
const defaults = () => ({ cwd: projects.root(), cols: 80, rows: 24, project: "" });

beforeEach(() => {
  vi.mocked(createSession).mockClear();
  vi.mocked(updateSession).mockClear();
  vi.mocked(getDefaultUser).mockClear();
});

describe("POST /api/terminal/sessions body", () => {
  it("a malformed lenient field counts as omitted", async () => {
    const res = await request(app())
      .post("/api/terminal/sessions")
      .send({ cwd: 5, cols: "wide", rows: null, name: 7, runAsUser: ["root"], project: "acme" });
    expect(res.status).toBe(201);
    expect(createSession).toHaveBeenCalledWith({ ...defaults(), project: "acme" });

    await request(app()).post("/api/terminal/sessions").send({ project: { a: 1 } }).expect(201);
    expect(getDefaultUser).toHaveBeenLastCalledWith("");
    expect(createSession).toHaveBeenLastCalledWith(defaults());
  });

  it("well-formed fields reach the session", async () => {
    const body = { cwd: projects.dir(), cols: 120, rows: 40, name: "api", runAsUser: "acme-user", project: "acme" };
    await request(app()).post("/api/terminal/sessions").send(body).expect(201);
    expect(createSession).toHaveBeenCalledWith(body);
  });

  it("create without a body uses the defaults", async () => {
    await request(app()).post("/api/terminal/sessions").expect(201);
    expect(createSession).toHaveBeenCalledWith(defaults());
  });

  it("a malformed todo is still refused", async () => {
    const res = await request(app()).post("/api/terminal/sessions").send({ todo: "6j9g" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "todo must be an object" });
    expect(createSession).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/terminal/sessions/:id body", () => {
  it("a non-string name is refused and nothing is renamed", async () => {
    for (const name of [5, null, {}]) {
      const res = await request(app()).patch("/api/terminal/sessions/s1").send({ name });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: "name must be a string" });
    }
    expect(updateSession).not.toHaveBeenCalled();
  });

  it("a non-string project is refused as unknown", async () => {
    // A directory of that name exists, so only the type can be at fault.
    mkdirSync(join(projects.dir(), "5"));
    writeFileSync(join(projects.dir(), "5", "PROJECT.md"), "# 5\n");
    for (const project of [5, null, ["5"]]) {
      const res = await request(app()).patch("/api/terminal/sessions/s1").send({ project });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: "Unknown or archived project" });
    }
    expect(updateSession).not.toHaveBeenCalled();
  });

  it("a missing body or an array changes nothing and is not refused", async () => {
    await request(app()).patch("/api/terminal/sessions/s1").expect(200, { ok: true });
    await request(app()).patch("/api/terminal/sessions/s1").send(["x"]).expect(200, { ok: true });
    await request(app()).patch("/api/terminal/sessions/gone").expect(404);
    for (const [, updates] of vi.mocked(updateSession).mock.calls) expect(updates).toEqual({});
  });
});

describe("POST /api/terminal/reconnect-log body", () => {
  beforeEach(() => vi.stubEnv("PANEL_AUTH_STATE_DIR", projects.root()));
  afterEach(() => vi.unstubAllEnvs());

  const file = () => join(projects.root(), "terminal-reconnect.jsonl");
  const lines = () =>
    existsSync(file())
      ? readFileSync(file(), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>)
      : [];
  const post = () => request(app()).post("/api/terminal/reconnect-log");

  it("a malformed reconnect metric is logged without its bad fields", async () => {
    await post()
      .send({ sessionId: 1, blankAtClick: "yes", wsReadyState: "3", pingMs: null, frameMs: 40, stale: true, extra: 1 })
      .expect(200, { ok: true });
    await post().send(["x"]).expect(200, { ok: true });
    await post().expect(200, { ok: true });
    const ts = expect.any(String);
    expect(lines()).toEqual([{ ts, frameMs: 40, stale: true }, { ts }, { ts }]);
  });

  it("a trigger is logged only when sent, an unknown one as manual", async () => {
    for (const body of [{}, { trigger: "auto-blank" }, { trigger: "made-up" }, { trigger: 7 }, { trigger: null }]) {
      await post().send(body).expect(200);
    }
    expect(lines().map((l) => ("trigger" in l ? l.trigger : "absent"))).toEqual([
      "absent",
      "auto-blank",
      "manual",
      "manual",
      "manual",
    ]);
  });
});
