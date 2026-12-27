import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { helperStarter } from "./fakeHelper";

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  stopOnShutdown: vi.fn<(stop: () => void) => void>(),
  prefs: {} as Record<string, unknown>,
  platform: "wsl",
}));
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: mocks.spawn,
}));
vi.mock("../../host-platform.js", () => ({ detectHostPlatform: () => mocks.platform }));
vi.mock("../../preferences-store.js", () => ({ getPreferences: () => mocks.prefs }));
vi.mock("../../shutdown.js", () => ({ stopOnShutdown: mocks.stopOnShutdown }));
vi.mock("../../terminal-manager.js", () => ({ listSessions: () => [{ id: "a", pid: 10 }] }));

import { _resetForTests, recordOutput } from "../../terminalActivity";
import { getKeepAwake, startPanelKeepAwake, stopPanelKeepAwake } from "../instance";

let helpers: ReturnType<typeof helperStarter>;

/** Steady terminal output up to the first check. */
function workForAMinute() {
  for (let i = 0; i < 120; i++) {
    recordOutput("a");
    vi.advanceTimersByTime(500);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  helpers = helperStarter();
  mocks.spawn.mockReset().mockImplementation(helpers.start);
  mocks.prefs = { keepAwake: { enabled: true } };
  mocks.platform = "wsl";
});
afterEach(() => {
  stopPanelKeepAwake();
  _resetForTests();
  vi.useRealTimers();
});

describe("the panel's keep-awake service", () => {
  it("holds with a hidden PowerShell that asks for both power requests", () => {
    startPanelKeepAwake();
    workForAMinute();
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    const [program, args] = mocks.spawn.mock.calls[0] as [string, string[]];
    expect(program).toBe("powershell.exe");
    expect(args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
    const script = Buffer.from(args[3], "base64").toString("utf16le");
    expect(script).toContain("'Pavilio: agents are working'");
    expect(script).toContain("PowerSetRequest($h,1)");
    expect(script).toContain("PowerSetRequest($h,3)");
  });

  it("the helper says it holds, then waits for its standard input to close", () => {
    startPanelKeepAwake();
    workForAMinute();
    const [, args] = mocks.spawn.mock.calls[0] as [string, string[]];
    const script = Buffer.from(args[3], "base64").toString("utf16le");
    expect(script).toMatch(/WriteLine\('held'\)[^]*\n\[void\]\[Console\]::In\.ReadToEnd\(\)\s*$/);
  });

  it("is off without a well-formed preference", () => {
    for (const keepAwake of [undefined, null, true, "on", [], {}, { enabled: "yes" }]) {
      mocks.prefs = { keepAwake };
      startPanelKeepAwake();
      workForAMinute();
      stopPanelKeepAwake();
    }
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it("is off outside WSL", () => {
    mocks.platform = "linux";
    startPanelKeepAwake();
    workForAMinute();
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it("starts once and releases the hold on shutdown", () => {
    const service = startPanelKeepAwake();
    expect(startPanelKeepAwake()).toBe(service);
    expect(getKeepAwake()).toBe(service);
    workForAMinute();
    expect(helpers.running()).toHaveLength(1);
    mocks.stopOnShutdown.mock.calls[0][0]();
    expect(helpers.running()).toHaveLength(0);
    expect(getKeepAwake()).toBeNull();
  });
});
