import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Router } from "express";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { homedir, tmpdir } from "os";
import { join } from "path";
import { configMock, makeApp, withProjectsDir } from "../../test-kit";

const projects = withProjectsDir("pavilio-agent-allowlist-");
vi.mock("../../config", () => configMock(() => projects.dir()));
// Real file access, recorded, so a refusal can prove that it touched no file.
vi.mock("fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs")>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync), writeFileSync: vi.fn(actual.writeFileSync) };
});

// The route reads the home directory once, on import, so it is imported only
// after HOME points at a throwaway directory.
let box = "";
let home = "";
let router: Router;
let settings = "";
let agentFile = "";

beforeAll(async () => {
  box = mkdtempSync(join(tmpdir(), "pavilio-agent-allowlist-home-"));
  home = join(box, "home");
  vi.stubEnv("HOME", home);
  if (homedir() !== home) throw new Error("HOME is not honoured; refusing to touch the real home directory");
  router = (await import("../agent-settings")).default;
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(box, { recursive: true, force: true });
});

beforeEach(() => {
  rmSync(home, { recursive: true, force: true });
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(home, ".config/opencode/agents"), { recursive: true });
  settings = join(home, ".claude/settings.json");
  agentFile = join(home, ".config/opencode/agents/reviewer.md");
  writeFileSync(settings, "before");
  writeFileSync(agentFile, "before");
});

const app = () => makeApp(router, "/api/agent-settings");
const read = (query: string | object) => request(app()).get("/api/agent-settings/read").query(query);
const write = (path: string, content = "after") =>
  request(app()).post("/api/agent-settings/write").send({ path, content });

/** Sends the request and expects this refusal, with no file read or written on the way. */
async function expectRefusal(req: request.Test, status: number, error: string) {
  vi.mocked(readFileSync).mockClear();
  vi.mocked(writeFileSync).mockClear();
  const res = await req;
  expect(res.status).toBe(status);
  expect(res.body).toEqual({ error });
  expect(readFileSync).not.toHaveBeenCalled();
  expect(writeFileSync).not.toHaveBeenCalled();
}

describe("agent-settings allowlist", () => {
  it("reads a listed file, also through a symlink", async () => {
    const plain = await read({ path: settings });
    expect(plain.status).toBe(200);
    expect(plain.body).toEqual({ path: settings, content: "before" });

    const target = join(box, "dotfiles-settings.json");
    writeFileSync(target, "linked");
    const link = join(home, ".claude/settings.local.json");
    symlinkSync(target, link);
    const linked = await read({ path: link });
    expect(linked.status).toBe(200);
    expect(linked.body).toEqual({ path: link, content: "linked" });
  });

  it("refuses to read or write another file under home", async () => {
    const secret = join(home, ".claude/credentials.json");
    const notMarkdown = join(home, ".config/opencode/agents/notes.txt");
    for (const path of [secret, notMarkdown]) {
      writeFileSync(path, "before");
      await expectRefusal(read({ path }), 403, "Not an agent settings file");
      await expectRefusal(write(path), 403, "Not an agent settings file");
      expect(readFileSync(path, "utf-8")).toBe("before");
    }
    // A repeated or array-like `path` is not a single path.
    for (const query of [`path=${secret}&path=${settings}`, `path[]=${secret}`, `path[a]=${secret}`]) {
      vi.mocked(readFileSync).mockClear();
      const res = await read(query);
      expect(res.status, query).toBe(400);
      expect(res.body).toEqual({ error: "Missing path parameter" });
      expect(readFileSync).not.toHaveBeenCalled();
    }
  });

  it("refuses a sibling directory that starts like home", async () => {
    const sibling = `${home}-other`;
    mkdirSync(join(sibling, ".claude"), { recursive: true });
    const path = join(sibling, ".claude/settings.json");
    writeFileSync(path, "before");
    await expectRefusal(read({ path }), 403, "Path outside home directory");
    await expectRefusal(write(path), 403, "Path outside home directory");
    expect(readFileSync(path, "utf-8")).toBe("before");
  });

  it("refuses a path that leaves a known directory", async () => {
    const underHome = join(home, "notes.md");
    const outside = join(box, "outside.md");
    writeFileSync(underHome, "before");
    writeFileSync(outside, "before");
    // Joined by hand: `join` would resolve the parent segments before they are sent.
    const agents = `${home}/.config/opencode/agents`;
    for (const [path, target, error] of [
      [`${agents}/../../../notes.md`, underHome, "Not an agent settings file"],
      [`${agents}/../../../../outside.md`, outside, "Path outside home directory"],
    ]) {
      await expectRefusal(read({ path }), 403, error);
      await expectRefusal(write(path), 403, error);
      expect(readFileSync(target, "utf-8")).toBe("before");
    }
  });

  it("refuses to write a file that is not editable", async () => {
    await expectRefusal(write(settings), 403, "File is not editable");
    expect(readFileSync(settings, "utf-8")).toBe("before");
  });

  it("writes an OpenCode agent file", async () => {
    const res = await write(agentFile);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ path: agentFile, size: 5, modified: expect.any(Number) });
    expect(readFileSync(agentFile, "utf-8")).toBe("after");
  });

  it("answers 404 for a known file that is missing", async () => {
    const missing = join(home, ".claude/hooks.json");
    await expectRefusal(read({ path: missing }), 404, "File not found");
    await expectRefusal(write(missing), 404, "File not found");
    expect(existsSync(missing)).toBe(false);
  });
});
