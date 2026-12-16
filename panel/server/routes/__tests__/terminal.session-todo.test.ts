import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import { configMock, makeApp } from "../../test-kit";

vi.mock("../../config", () => configMock(() => "/tmp/unused"));
vi.mock("../../lib/terminal-manager", () => ({
  createSession: vi.fn(() => ({ id: "s1" })),
  listSessions: vi.fn(() => []),
  closeSession: vi.fn(),
  updateSession: vi.fn(() => true),
}));
vi.mock("../../lib/project-default-user", () => ({
  getDefaultUser: vi.fn(),
}));

import terminalRouter from "../terminal";
import { createSession } from "../../lib/terminal-manager";

beforeEach(() => vi.mocked(createSession).mockClear());

describe("POST /api/terminal/sessions todo link", () => {
  it("passes a todo link through to the session", async () => {
    const todo = { project: "pavilio", taskId: "6j9g" };
    const res = await request(makeApp(terminalRouter, "/api/terminal"))
      .post("/api/terminal/sessions")
      .send({ project: "pavilio", todo });

    expect(res.status).toBe(201);
    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({ todo }));
  });

  it.each([
    { todo: "6j9g" },
    { todo: { project: "pavilio" } },
    { todo: { project: "pavilio", taskId: 42 } },
    { todo: { project: "", taskId: "6j9g" } },
  ])("a malformed todo link is refused ($todo)", async ({ todo }) => {
    const res = await request(makeApp(terminalRouter, "/api/terminal"))
      .post("/api/terminal/sessions")
      .send({ project: "pavilio", todo });

    expect(res.status).toBe(400);
    expect(typeof res.body.error).toBe("string");
    expect(createSession).not.toHaveBeenCalled();
  });
});
