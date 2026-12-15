import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readTodoKey } from "../mcpKey.js";

let root: string;

function writeJson(name: string, value: unknown): void {
  writeFileSync(join(root, name), JSON.stringify(value));
}

const mcp = (key: string) => ({ mcpServers: { todoist: { env: { TODOIST_API_KEY: key } } } });
const opencode = (key: string) => ({ mcp: { todoist: { environment: { TODOIST_API_KEY: key } } } });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "todo-key-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("readTodoKey", () => {
  it("reads the key from .mcp.json", () => {
    writeJson(".mcp.json", mcp("mcp-key"));
    writeJson("opencode.json", opencode("oc-key"));
    expect(readTodoKey(root)).toBe("mcp-key");
  });

  it("falls back to opencode.json", () => {
    writeJson(".mcp.json", { mcpServers: { other: { env: {} } } });
    writeJson("opencode.json", opencode("oc-key"));
    expect(readTodoKey(root)).toBe("oc-key");
  });

  it("returns null when no config holds a key", () => {
    expect(readTodoKey(root)).toBeNull();
    writeJson(".mcp.json", { mcpServers: {} });
    writeJson("opencode.json", { mcp: { todoist: {} } });
    expect(readTodoKey(root)).toBeNull();
  });

  it("returns null on broken JSON or a blank value", () => {
    writeFileSync(join(root, ".mcp.json"), "{ not json");
    expect(readTodoKey(root)).toBeNull();
    writeJson(".mcp.json", mcp("   "));
    writeJson("opencode.json", opencode(""));
    expect(readTodoKey(root)).toBeNull();
  });

  it("returns null for a whitespace-only key in opencode.json", () => {
    writeJson("opencode.json", opencode(" \t\n "));
    expect(readTodoKey(root)).toBeNull();
  });

  it("re-reads the config on every call", () => {
    writeJson(".mcp.json", mcp("first"));
    expect(readTodoKey(root)).toBe("first");
    writeJson(".mcp.json", mcp("second"));
    expect(readTodoKey(root)).toBe("second");
  });
});
