import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

import { preferences, type RunButton, type TerminalLauncher } from "../../../preferences/declarations";
import {
  __resetPreferenceStoreForTests,
  readPreference,
  writePreference,
} from "../../../preferences/store";
import { BLOCKED_TEXT, NO_LAUNCHER_TEXT } from "../useProjectLauncher";
import { useRunAgent } from "../useRunAgent";

type PrefGlobals = { __PAVILIO_PREFS__?: Record<string, unknown> };
const globals = globalThis as unknown as PrefGlobals;

/** `shell` has no run loop and `aider`'s is a whole command line: neither can run. */
const LAUNCHERS: TerminalLauncher[] = [
  { name: "shell", command: "bash", runLoop: "" },
  { name: "aider", command: "aider", runLoop: "aider --message {prompt}" },
  { name: "claude", command: "claude", runLoop: "/goal {prompt}" },
  { name: "codex", command: "codex", runLoop: "/goal {prompt}" },
  { name: "opencode", command: "opencode", runLoop: "{prompt}", promptFlag: "--prompt" },
];

const agentOf = (button: RunButton, project = "pavilio") =>
  renderHook(() => useRunAgent(project, button)).result;
const stored = (project = "pavilio") => readPreference(preferences.projectRunAgents, project);

beforeEach(() => {
  globals.__PAVILIO_PREFS__ = { version: 1 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response('{"ok":true}', { status: 200 })),
  );
  writePreference(preferences.terminalLaunchers, LAUNCHERS);
  writePreference(
    preferences.projectDefaultAgent,
    { cli: "claude", model: "sonnet", effort: "medium" },
    "pavilio",
  );
});

afterEach(() => {
  delete globals.__PAVILIO_PREFS__;
  __resetPreferenceStoreForTests();
  vi.unstubAllGlobals();
});

describe("useRunAgent", () => {
  it("an override replaces the whole default", () => {
    writePreference(
      preferences.projectRunAgents,
      { "todo.grill": { cli: "claude", model: "opus" }, "pr.explain": { cli: "opencode" } },
      "pavilio",
    );

    const grill = agentOf("todo.grill").current;
    expect(grill.launcher?.command).toBe("claude --model opus");
    expect(grill.state?.kind).toBe("ready");
    expect(grill.override).toEqual({ cli: "claude", model: "opus" });
    expect(grill.summary).toBe("claude, opus");
    expect(grill.defaultSummary).toBe("claude, sonnet, medium");
    expect(grill.blocked).toBeNull();

    expect(agentOf("pr.explain").current.launcher?.command).toBe("opencode");
  });

  it("a missing launcher blocks by name", () => {
    writePreference(
      preferences.projectRunAgents,
      { "todo.grill": { cli: "codex", model: "gpt-6-luna", effort: "high" } },
      "pavilio",
    );
    const grill = agentOf("todo.grill");
    expect(grill.current.blocked).toBeNull();

    act(() =>
      writePreference(
        preferences.terminalLaunchers,
        LAUNCHERS.filter((entry) => entry.name !== "codex"),
      ),
    );

    expect(grill.current.blocked).toBe("codex is not in the launcher list");
    expect(grill.current.launcher).toBeNull();
    expect(grill.current.state).toBeNull();
    // Still what the button is set to, not what the default would start.
    expect(grill.current.summary).toBe("codex, gpt-6-luna, high");
    expect(agentOf("todo.ask").current.blocked).toBeNull();
  });

  it.each([
    ["aider", BLOCKED_TEXT],
    ["shell", "shell has no run loop"],
  ])("a launcher that is not ready blocks (%s)", (cli, reason) => {
    writePreference(preferences.projectRunAgents, { "plan.archive": { cli } }, "pavilio");

    const archive = agentOf("plan.archive").current;

    expect(archive.blocked).toBe(reason);
    expect(archive.launcher?.name).toBe(cli);
    expect(archive.summary).toBe(cli);
  });

  it("no override follows the default", () => {
    const ask = agentOf("todo.ask");
    expect(ask.current.launcher?.command).toBe("claude --model sonnet --effort medium");
    expect(ask.current.override).toBeNull();
    expect(ask.current.summary).toBe("claude, sonnet, medium");
    expect(ask.current.defaultSummary).toBe("claude, sonnet, medium");
    expect(ask.current.blocked).toBeNull();

    // Its reasons are the default agent's too.
    act(() => writePreference(preferences.projectDefaultAgent, { cli: "aider" }, "pavilio"));
    expect(ask.current.launcher?.name).toBe("aider");
    expect(ask.current.blocked).toBe(BLOCKED_TEXT);

    act(() => writePreference(preferences.terminalLaunchers, [LAUNCHERS[0]]));
    expect(ask.current.launcher).toBeNull();
    expect(ask.current.blocked).toBe(NO_LAUNCHER_TEXT);
    expect(ask.current.summary).toBe("");
  });

  it("saving one button keeps the others", () => {
    const grill = agentOf("todo.grill");
    const ask = agentOf("todo.ask");
    // Both setters come from the same render, before either save.
    const saveGrill = grill.current.setOverride;
    const saveAsk = ask.current.setOverride;

    act(() => {
      saveGrill({ cli: "claude", model: "opus" });
      saveAsk({ cli: "codex" });
    });

    expect(stored()).toEqual({
      "todo.grill": { cli: "claude", model: "opus" },
      "todo.ask": { cli: "codex" },
    });
    expect(grill.current.summary).toBe("claude, opus");
    expect(ask.current.summary).toBe("codex");
  });

  it("removing returns to the default", () => {
    writePreference(
      preferences.projectRunAgents,
      { "todo.grill": { cli: "codex" }, "todo.ask": { cli: "opencode" } },
      "pavilio",
    );
    const grill = agentOf("todo.grill");

    act(() => grill.current.setOverride(null));

    expect(stored()).toEqual({ "todo.ask": { cli: "opencode" } });
    expect(grill.current.override).toBeNull();
    act(() => writePreference(preferences.projectDefaultAgent, { cli: "codex" }, "pavilio"));
    expect(grill.current.launcher?.command).toBe("codex");
  });

  it("removing nothing writes nothing", () => {
    const grill = agentOf("todo.grill");
    act(() => grill.current.setOverride(null));
    expect(Object.keys(globals.__PAVILIO_PREFS__ ?? {}).join()).not.toContain("runAgents");
  });

  it("one project only", () => {
    const pavilio = agentOf("todo.grill");
    const acme = agentOf("todo.grill", "acme");

    act(() => pavilio.current.setOverride({ cli: "codex" }));

    expect(pavilio.current.launcher?.name).toBe("codex");
    expect(acme.current.override).toBeNull();
    expect(acme.current.launcher?.name).toBe("claude");
    expect(stored("acme")).toEqual({});
  });
});
