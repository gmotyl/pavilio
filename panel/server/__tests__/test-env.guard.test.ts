import { describe, it, expect } from "vitest";
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, sep } from "node:path";

// Captured at import, before any test can stub or set a variable.
const atStart = { ...process.env };

const PINS = ["PANEL_AUTH_STATE_DIR", "PAVILIO_PASTE_DIR"];

describe("test environment", () => {
  it("test environment — panel-owned variables are absent at suite start", () => {
    const leaked = Object.keys(atStart).filter(
      (key) => /^(PAVILIO_|PANEL_)/.test(key) && !PINS.includes(key),
    );
    expect(leaked).toEqual([]);
    expect(atStart.CODEX_HOME).toBeUndefined();
  });

  it("test environment — NODE_ENV is test", () => {
    expect(atStart.NODE_ENV).toBe("test");
  });

  it("test environment — state directories point into a per-file sandbox", () => {
    const state = atStart.PANEL_AUTH_STATE_DIR;
    const pastes = atStart.PAVILIO_PASTE_DIR;
    expect(state).toBeTruthy();
    expect(pastes).toBeTruthy();
    const sandbox = dirname(state!);
    expect(dirname(pastes!)).toBe(sandbox);
    expect(basename(sandbox)).toMatch(/^pavilio-test-env-/);
    expect(existsSync(sandbox)).toBe(true);
    expect(realpathSync(sandbox).startsWith(realpathSync(tmpdir()) + sep)).toBe(true);
  });
});
