import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Router } from "express";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { homedir, tmpdir } from "os";
import { join } from "path";
import { configMock, makeApp, withProjectsDir } from "../../test-kit";

const projects = withProjectsDir("pavilio-agent-files-");
vi.mock("../../config", () => configMock(() => projects.dir()));
// No test here may run a workspace action.
vi.mock("node:child_process", () => ({ exec: vi.fn() }));

import { exec } from "node:child_process";

// The route reads the home directory once, on import, so it is imported only
// after HOME points at a throwaway directory.
let box = "";
let home = "";
let router: Router;
let settings = "";

beforeAll(async () => {
  box = mkdtempSync(join(tmpdir(), "pavilio-agent-home-"));
  home = join(box, "home");
  mkdirSync(join(home, ".claude"), { recursive: true });
  settings = join(home, ".claude/settings.json");
  vi.stubEnv("HOME", home);
  if (homedir() !== home) throw new Error("HOME is not honoured; refusing to touch the real home directory");
  router = (await import("../agent-settings")).default;
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(box, { recursive: true, force: true });
});

beforeEach(() => {
  vi.mocked(exec).mockReset();
  writeFileSync(settings, "before");
});

// The list case expects Claude Code alone, so no OpenCode file may outlive its case.
afterEach(() => rmSync(join(home, ".config"), { recursive: true, force: true }));

/** Creates an OpenCode agent file, the one kind of settings file that `/write` accepts. */
function createAgentFile(): string {
  const dir = join(home, ".config/opencode/agents");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "reviewer.md");
  writeFileSync(file, "before");
  return file;
}

const app = () => makeApp(router, "/api/agent-settings");
const write = (body?: object) => {
  const req = request(app()).post("/api/agent-settings/write");
  return body === undefined ? req : req.send(body);
};

describe("agent-settings files", () => {
  it("lists the agents of the home directory and reads their files", async () => {
    const list = await request(app()).get("/api/agent-settings").expect(200);
    expect(list.body).toEqual([
      {
        agent: "Claude Code",
        icon: "claude",
        files: [{ name: "settings.json", path: settings, exists: true, size: 6, modified: expect.any(Number) }],
      },
    ]);
    const read = await request(app()).get("/api/agent-settings/read").query({ path: settings }).expect(200);
    expect(read.body).toEqual({ path: settings, content: "before" });
  });

  it("write refuses a missing or malformed body", async () => {
    for (const body of [
      undefined,
      [],
      {},
      { path: settings },
      { path: settings, content: null },
      { path: settings, content: 5 },
      { path: settings, content: { a: 1 } },
      { path: 5, content: "after" },
      { path: "", content: "after" },
    ]) {
      const res = await write(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body).toEqual({ error: "Missing path or content" });
    }
    expect(readFileSync(settings, "utf-8")).toBe("before");
  });

  it("write stores exactly the content it was sent", async () => {
    const agentFile = createAgentFile();
    const content = "# Zażółć\n{}\n";
    const res = await write({ path: agentFile, content });
    expect(res.status).toBe(200);
    expect(readFileSync(agentFile, "utf-8")).toBe(content);
    expect(res.body).toEqual({ path: agentFile, size: Buffer.byteLength(content), modified: expect.any(Number) });
  });

  it("write accepts empty content", async () => {
    const agentFile = createAgentFile();
    const res = await write({ path: agentFile, content: "" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ path: agentFile, size: 0, modified: expect.any(Number) });
    expect(readFileSync(agentFile, "utf-8")).toBe("");
  });

  it("write keeps 403 and 404", async () => {
    const outside = join(box, "outside.json");
    writeFileSync(outside, "before");
    const refused = await write({ path: outside, content: "after" });
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({ error: "Path outside home directory" });
    expect(readFileSync(outside, "utf-8")).toBe("before");

    const missing = join(home, ".claude/hooks.json");
    const notFound = await write({ path: missing, content: "after" });
    expect(notFound.status).toBe(404);
    expect(notFound.body).toEqual({ error: "File not found" });
    expect(existsSync(missing)).toBe(false);
  });
});

describe("agent-settings run-action body", () => {
  it("run-action refuses a non-string action and a missing body", async () => {
    // The workspace defines the script, so only the body can stop the run.
    writeFileSync(join(projects.root(), "package.json"), JSON.stringify({ scripts: { bootstrap: "true" } }));
    for (const body of [undefined, [], {}, { action: 5 }, { action: ["setup"] }, { action: "nope" }]) {
      const req = request(app()).post("/api/agent-settings/run-action");
      const res = await (body === undefined ? req : req.send(body));
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body).toEqual({ error: "Unknown action" });
    }
    expect(exec).not.toHaveBeenCalled();
  });
});
