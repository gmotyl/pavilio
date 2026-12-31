import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

import { resolveRunLoop } from "../../agents/launcherRunLoop";
import { useProjectLauncher } from "../useProjectLauncher";
import { preferences, type TerminalLauncher } from "../../../preferences/declarations";
import {
  __resetPreferenceStoreForTests,
  readPreference,
  writePreference,
} from "../../../preferences/store";

type PrefGlobals = { __PAVILIO_PREFS__?: Record<string, unknown> };
const globals = globalThis as unknown as PrefGlobals;

/** `shell` has no run loop, so it is never offered; the other three are ready. */
const LAUNCHERS: TerminalLauncher[] = [
  { name: "shell", command: "bash", runLoop: "" },
  { name: "claude", command: "claude", runLoop: "/goal {prompt}" },
  { name: "codex", command: "codex", runLoop: "/goal {prompt}" },
  { name: "opencode", command: "opencode", runLoop: "{prompt}", promptFlag: "--prompt" },
];

beforeEach(() => {
  globals.__PAVILIO_PREFS__ = { version: 1 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response('{"ok":true}', { status: 200 })),
  );
  writePreference(preferences.terminalLaunchers, LAUNCHERS);
});

afterEach(() => {
  delete globals.__PAVILIO_PREFS__;
  __resetPreferenceStoreForTests();
  vi.unstubAllGlobals();
});

describe("useProjectLauncher", () => {
  it("resolves the project pick by name", () => {
    writePreference(preferences.plansRunLauncher, "claude");
    writePreference(preferences.projectRunLauncher, "codex", "pavilio");

    const { result } = renderHook(() => useProjectLauncher("pavilio"));

    expect(result.current.launcher?.name).toBe("codex");
    expect(result.current.state?.kind).toBe("ready");
    expect(result.current.overridden).toBe(true);
    expect(result.current.offered.map((entry) => entry.name)).toEqual([
      "claude",
      "codex",
      "opencode",
    ]);
  });

  it("falls back to the workspace plansRunLauncher when unset", () => {
    writePreference(preferences.plansRunLauncher, "opencode");

    const { result } = renderHook(() => useProjectLauncher("pavilio"));

    expect(result.current.launcher?.name).toBe("opencode");
    expect(result.current.overridden).toBe(false);
  });

  it("a project pick whose launcher is gone falls back to the workspace pick", () => {
    writePreference(preferences.projectRunLauncher, "gone", "pavilio");
    writePreference(preferences.plansRunLauncher, "opencode");

    const { result } = renderHook(() => useProjectLauncher("pavilio"));

    expect(result.current.launcher?.name).toBe("opencode");
    expect(result.current.overridden).toBe(false);
  });

  it("falls back to the first ready launcher when nothing resolves", () => {
    // The project pick names a launcher that is gone, the workspace one names a
    // launcher that is not offered (no run loop): neither resolves.
    // `aider` is offered but its run loop is a whole command line (not ready)
    // and sits AHEAD of the first ready one, so "first offered" would pick it.
    writePreference(preferences.terminalLaunchers, [
      LAUNCHERS[0],
      { name: "aider", command: "aider", runLoop: "aider --message {prompt}" },
      ...LAUNCHERS.slice(1),
    ]);
    writePreference(preferences.projectRunLauncher, "gone", "pavilio");
    writePreference(preferences.plansRunLauncher, "shell");

    const { result } = renderHook(() => useProjectLauncher("pavilio"));

    expect(result.current.offered[0]?.name).toBe("aider");
    expect(result.current.launcher?.name).toBe("claude");
    expect(result.current.state?.kind).toBe("ready");
    expect(result.current.overridden).toBe(false);
  });

  it("falls back to the first offered launcher when none is ready", () => {
    writePreference(preferences.terminalLaunchers, [
      LAUNCHERS[0],
      { name: "aider", command: "aider", runLoop: "aider --message {prompt}" },
      { name: "goose", command: "goose", runLoop: "goose run {prompt}" },
    ]);

    const { result } = renderHook(() => useProjectLauncher("pavilio"));

    expect(result.current.launcher?.name).toBe("aider");
    expect(result.current.state?.kind).toBe("wholeLine");
    expect(result.current.overridden).toBe(false);
  });

  it("resolves to null when no launcher is offered", () => {
    writePreference(preferences.terminalLaunchers, [LAUNCHERS[0]]);

    const { result } = renderHook(() => useProjectLauncher("pavilio"));

    expect(result.current.launcher).toBeNull();
    expect(result.current.agent).toBeNull();
    expect(result.current.state).toBeNull();
    expect(result.current.offered).toEqual([]);
  });

  it("keeps the pick across a reordered launcher list", () => {
    writePreference(preferences.projectRunLauncher, "codex", "pavilio");
    const { result } = renderHook(() => useProjectLauncher("pavilio"));
    expect(result.current.launcher?.name).toBe("codex");

    act(() => writePreference(preferences.terminalLaunchers, [...LAUNCHERS].reverse()));

    expect(result.current.launcher?.name).toBe("codex");
    expect(result.current.overridden).toBe(true);
  });

  it("the default agent's arguments are in the command", () => {
    writePreference(preferences.terminalLaunchers, [
      LAUNCHERS[1],
      { name: "codex", command: "codex --no-daemon", runLoop: "/goal {prompt}" },
    ]);
    writePreference(
      preferences.projectDefaultAgent,
      { cli: "codex", model: "gpt-6.1-sol", effort: "high" },
      "pavilio",
    );

    const { result } = renderHook(() => useProjectLauncher("pavilio"));

    expect(result.current.launcher?.command).toBe(
      "codex --no-daemon --model gpt-6.1-sol -c model_reasoning_effort=high",
    );
    expect(result.current.agent).toEqual({ cli: "codex", model: "gpt-6.1-sol", effort: "high" });
    expect(result.current.overridden).toBe(true);
    // What is offered stays as the user wrote it.
    expect(result.current.offered.map((entry) => entry.command)).toEqual(["claude", "codex --no-daemon"]);
  });

  it("arguments leave the run-loop state as it was", () => {
    const ready = { name: "claude", command: " claude ", runLoop: "/goal {prompt}" };
    const wholeLine = { name: "codex", command: "codex --no-daemon", runLoop: "codex --continue" };
    writePreference(preferences.terminalLaunchers, [ready, wholeLine]);

    for (const entry of [ready, wholeLine]) {
      writePreference(
        preferences.projectDefaultAgent,
        { cli: entry.name, model: "m", effort: "low" },
        "pavilio",
      );
      const { result, unmount } = renderHook(() => useProjectLauncher("pavilio"));
      const { launcher, state } = result.current;
      expect(launcher?.command).toContain("--model m");
      expect(state).toEqual(resolveRunLoop(entry));
      // The line builders resolve it again, from the launcher with the arguments.
      expect(launcher && resolveRunLoop(launcher)).toEqual(state);
      unmount();
    }
  });

  it("an earlier Agent CLI pick still resolves", () => {
    writePreference(preferences.plansRunLauncher, "claude");
    writePreference(preferences.projectRunLauncher, "opencode", "pavilio");

    const { result } = renderHook(() => useProjectLauncher("pavilio"));

    expect(result.current.launcher?.command).toBe("opencode");
    expect(result.current.agent).toEqual({ cli: "opencode" });
    expect(result.current.overridden).toBe(true);
  });

  it("a stored default agent wins over an earlier Agent CLI pick", () => {
    writePreference(preferences.projectRunLauncher, "opencode", "pavilio");
    writePreference(preferences.projectDefaultAgent, { cli: "claude" }, "pavilio");
    const { result } = renderHook(() => useProjectLauncher("pavilio"));
    expect(result.current.agent).toEqual({ cli: "claude" });

    // The old pick is not a second fallback either once a default agent is stored.
    act(() => writePreference(preferences.projectDefaultAgent, { cli: "gone" }, "pavilio"));
    expect(result.current.agent).toEqual({ cli: "claude" });
    expect(result.current.overridden).toBe(false);
  });

  it("a dropped launcher takes its model and effort with it", () => {
    writePreference(
      preferences.projectDefaultAgent,
      { cli: "gone", model: "opus", effort: "high" },
      "pavilio",
    );
    const { result } = renderHook(() => useProjectLauncher("pavilio"));

    expect(result.current.launcher?.command).toBe("claude");
    expect(result.current.agent).toEqual({ cli: "claude" });
    expect(result.current.overridden).toBe(false);

    act(() => writePreference(preferences.plansRunLauncher, "codex"));
    expect(result.current.launcher?.command).toBe("codex");
    expect(result.current.agent).toEqual({ cli: "codex" });
  });

  it("saving never writes the old key", () => {
    writePreference(preferences.plansRunLauncher, "claude");
    writePreference(preferences.projectRunLauncher, "codex", "pavilio");
    const pavilio = renderHook(() => useProjectLauncher("pavilio"));
    const other = renderHook(() => useProjectLauncher("other"));

    act(() => pavilio.result.current.setAgent({ cli: "opencode", model: "openai/gpt-6.1-sol" }));

    expect(pavilio.result.current.launcher?.command).toBe("opencode --model openai/gpt-6.1-sol");
    expect(pavilio.result.current.overridden).toBe(true);
    expect(readPreference(preferences.projectDefaultAgent, "pavilio")).toEqual({
      cli: "opencode",
      model: "openai/gpt-6.1-sol",
    });
    expect(readPreference(preferences.projectRunLauncher, "pavilio")).toBe("codex");
    expect(other.result.current.launcher?.name).toBe("claude");
    expect(other.result.current.overridden).toBe(false);
    expect(readPreference(preferences.projectDefaultAgent, "other")).toBeNull();
    expect(readPreference(preferences.plansRunLauncher)).toBe("claude");
  });
});
