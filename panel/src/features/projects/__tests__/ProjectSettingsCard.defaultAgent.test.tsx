import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { preferences, type TerminalLauncher } from "../../../preferences/declarations";
import {
  __resetPreferenceStoreForTests,
  readPreference,
  writePreference,
} from "../../../preferences/store";
import ProjectSettingsCard from "../ProjectSettingsCard";
import { NO_LAUNCHER_TEXT } from "../useProjectLauncher";

vi.mock("../../speech/ProjectVoiceSelect", () => ({
  ProjectVoiceSelect: () => <div data-testid="project-voice-stub">Speech voice</div>,
}));

type PrefGlobals = { __PAVILIO_PREFS__?: Record<string, unknown> };
const globals = globalThis as unknown as PrefGlobals;

/** `shell` has a blank run loop, so it is never offered. */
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
  cleanup();
  delete globals.__PAVILIO_PREFS__;
  __resetPreferenceStoreForTests();
  vi.unstubAllGlobals();
});

const row = () => screen.getByTestId("project-settings-default-agent-row");
const buttons = () => within(row()).getAllByRole("button");
const cli = (name: string) => within(row()).getByRole("button", { name });
const pressed = () =>
  buttons()
    .filter((b) => b.getAttribute("aria-pressed") === "true")
    .map((b) => b.textContent);
const model = () => within(row()).getByLabelText<HTMLInputElement>("Model");
const effort = () => within(row()).getByLabelText<HTMLSelectElement>("Effort");
const stored = (project = "alpha") => readPreference(preferences.projectDefaultAgent, project);
const type = (value: string) => fireEvent.change(model(), { target: { value } });
const pickEffort = (value: string) => fireEvent.change(effort(), { target: { value } });

describe("ProjectSettingsCard Default agent", () => {
  it("the default agent row replaces Agent CLI", () => {
    render(<ProjectSettingsCard project="alpha" />);
    const voice = screen.getByTestId("project-voice-stub");
    const language = screen.getByTestId("project-settings-language-row");
    expect(voice.compareDocumentPosition(row()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row().compareDocumentPosition(language) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(screen.queryByText("Agent CLI")).toBeNull();
    expect(within(row()).getByText("Default agent")).toBeTruthy();
    const group = within(row()).getByRole("group", { name: "Runs with" });
    // Only launchers with a run loop: `shell` is not offered.
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "claude",
      "codex",
      "opencode",
    ]);
    // In this order: Runs with, Model, Effort.
    expect(group.compareDocumentPosition(model()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(model().compareDocumentPosition(effort()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The muted token is too faint for a field label.
    for (const label of ["Runs with", "Model", "Effort"]) {
      expect(within(row()).getByText(label).className).toContain("text-(--text-secondary)");
    }
  });

  it("offers the CLI's own models and effort levels", () => {
    render(<ProjectSettingsCard project="alpha" />);
    const options = (el: Element | null) =>
      Array.from(el?.querySelectorAll("option") ?? []).map((o) => o.value);
    const suggestions = () => document.getElementById(model().getAttribute("list") ?? "");
    expect(options(suggestions())).toEqual(["opus", "sonnet", "haiku"]);
    expect(options(effort())).toEqual(["", "low", "medium", "high", "xhigh", "max"]);

    fireEvent.click(cli("codex"));
    expect(options(suggestions())).toEqual(["gpt-6.1-sol", "gpt-6-luna"]);
    expect(options(effort())).toEqual(["", "low", "medium", "high", "xhigh"]);
  });

  it("shows overrides default only for the project's own agent", () => {
    writePreference(preferences.plansRunLauncher, "codex");
    render(<ProjectSettingsCard project="alpha" />);
    expect(within(row()).queryByText("overrides default")).toBeNull();
    expect(pressed()).toEqual(["codex"]);

    act(() => writePreference(preferences.projectRunLauncher, "opencode", "alpha"));
    expect(within(row()).getByText("overrides default")).toBeTruthy();
    expect(pressed()).toEqual(["opencode"]);
    expect(model().value).toBe("");
  });

  it("each field saves as it changes", () => {
    render(<ProjectSettingsCard project="alpha" />);

    fireEvent.click(cli("codex"));
    expect(stored()).toEqual({ cli: "codex" });
    expect(pressed()).toEqual(["codex"]);
    expect(within(row()).getByText("overrides default")).toBeTruthy();

    pickEffort("high");
    expect(stored()).toEqual({ cli: "codex", effort: "high" });

    type(" gpt-6.1-sol ");
    // Not per keystroke: half a name is no model.
    expect(stored()).toEqual({ cli: "codex", effort: "high" });
    fireEvent.blur(model());
    expect(stored()).toEqual({ cli: "codex", model: "gpt-6.1-sol", effort: "high" });
    expect(model().value).toBe("gpt-6.1-sol");

    type("gpt-6-luna");
    fireEvent.keyDown(model(), { key: "Enter" });
    expect(stored()).toEqual({ cli: "codex", model: "gpt-6-luna", effort: "high" });

    expect(stored("beta")).toBeNull();
    expect(readPreference(preferences.projectRunLauncher, "alpha")).toBeNull();
  });

  it("a blank field is stored as absent", () => {
    writePreference(
      preferences.projectDefaultAgent,
      { cli: "claude", model: "opus", effort: "high" },
      "alpha",
    );
    render(<ProjectSettingsCard project="alpha" />);
    type("   ");
    fireEvent.blur(model());
    expect(Object.keys(stored() ?? {})).toEqual(["cli", "effort"]);
    pickEffort("");
    expect(Object.keys(stored() ?? {})).toEqual(["cli"]);
  });

  it("leaving an unchanged model stores nothing", () => {
    render(<ProjectSettingsCard project="alpha" />);
    fireEvent.focus(model());
    fireEvent.blur(model());
    type("opus");
    type(" ");
    fireEvent.blur(model());
    // Else a project that follows the workspace pick would be pinned by a visit.
    expect(stored()).toBeNull();
    expect(model().value).toBe("");
  });

  it("changing the CLI empties model and effort", () => {
    writePreference(
      preferences.projectDefaultAgent,
      { cli: "claude", model: "sonnet", effort: "medium" },
      "alpha",
    );
    render(<ProjectSettingsCard project="alpha" />);
    expect(model().value).toBe("sonnet");
    expect(effort().value).toBe("medium");

    // The CLI already shown changes nothing.
    fireEvent.click(cli("claude"));
    expect(stored()).toEqual({ cli: "claude", model: "sonnet", effort: "medium" });

    fireEvent.click(cli("codex"));
    expect(stored()).toEqual({ cli: "codex" });
    expect(model().value).toBe("");
    expect(effort().value).toBe("");
  });

  it("an empty field reads CLI default", () => {
    render(<ProjectSettingsCard project="alpha" />);
    expect(model().value).toBe("");
    expect(model().placeholder).toBe("CLI default");
    expect(effort().selectedOptions[0]?.textContent).toBe("CLI default");
  });

  it("a model alone stores the shown CLI", () => {
    writePreference(preferences.plansRunLauncher, "codex");
    render(<ProjectSettingsCard project="alpha" />);
    type("gpt-6.1-sol");
    fireEvent.blur(model());
    expect(stored()).toEqual({ cli: "codex", model: "gpt-6.1-sol" });
  });

  it("an effort alone stores the shown CLI", () => {
    writePreference(preferences.plansRunLauncher, "codex");
    render(<ProjectSettingsCard project="alpha" />);
    pickEffort("low");
    expect(stored()).toEqual({ cli: "codex", effort: "low" });
  });

  it("an effort picked after typing a model keeps both", () => {
    render(<ProjectSettingsCard project="alpha" />);
    type("opus");
    fireEvent.blur(model());
    pickEffort("high");
    expect(stored()).toEqual({ cli: "claude", model: "opus", effort: "high" });

    // Also when no blur comes first.
    type("sonnet ");
    pickEffort("low");
    expect(stored()).toEqual({ cli: "claude", model: "sonnet", effort: "low" });
  });

  it.each([true, false])("a typed model never reaches another CLI (blur first: %s)", (blurFirst) => {
    render(<ProjectSettingsCard project="alpha" />);
    type("opus");
    if (blurFirst) fireEvent.blur(model());
    fireEvent.click(cli("codex"));
    expect(stored()).toEqual({ cli: "codex" });
    expect(model().value).toBe("");
    fireEvent.blur(model());
    expect(stored()).toEqual({ cli: "codex" });
  });

  it("a model being typed keeps an effort changed in another tab", () => {
    writePreference(preferences.projectDefaultAgent, { cli: "claude", effort: "low" }, "alpha");
    render(<ProjectSettingsCard project="alpha" />);
    type("opus");
    act(() =>
      writePreference(preferences.projectDefaultAgent, { cli: "claude", effort: "high" }, "alpha"),
    );
    expect(model().value).toBe("opus");
    expect(effort().value).toBe("high");
    fireEvent.blur(model());
    expect(stored()).toEqual({ cli: "claude", model: "opus", effort: "high" });
  });

  it("a CLI changed in another tab drops the model being typed", () => {
    render(<ProjectSettingsCard project="alpha" />);
    type("opus");
    act(() => writePreference(preferences.projectDefaultAgent, { cli: "codex" }, "alpha"));
    expect(pressed()).toEqual(["codex"]);
    expect(model().value).toBe("");
    fireEvent.blur(model());
    expect(stored()).toEqual({ cli: "codex" });

    // Dropped, not hidden: it does not come back with its CLI.
    act(() => writePreference(preferences.projectDefaultAgent, { cli: "claude" }, "alpha"));
    expect(model().value).toBe("");
  });

  it("a typed model does not follow the card to another project", () => {
    const { rerender } = render(<ProjectSettingsCard project="alpha" />);
    type("opus");
    rerender(<ProjectSettingsCard project="beta" />);
    expect(model().value).toBe("");
    fireEvent.blur(model());
    expect(stored("beta")).toBeNull();
  });

  it("opencode has no effort", () => {
    render(<ProjectSettingsCard project="alpha" />);
    fireEvent.click(cli("opencode"));
    expect(within(row()).queryByRole("combobox", { name: "Effort" })).toBeNull();
    expect(within(row()).getByText("Not available in opencode")).toBeTruthy();
    expect(model().value).toBe("");
  });

  it("a custom launcher has neither field", () => {
    writePreference(preferences.terminalLaunchers, [
      ...LAUNCHERS,
      { name: "mine", command: "tool", runLoop: "{prompt}" },
    ]);
    render(<ProjectSettingsCard project="alpha" />);
    fireEvent.click(cli("mine"));
    expect(within(row()).getAllByText("Not available in mine")).toHaveLength(2);
    expect(within(row()).getByText("Model")).toBeTruthy();
    expect(within(row()).getByText("Effort")).toBeTruthy();
    expect(row().querySelector("input, select")).toBeNull();
  });

  it("says so when no launcher is offered", () => {
    writePreference(preferences.terminalLaunchers, [LAUNCHERS[0]]);
    render(<ProjectSettingsCard project="alpha" />);
    expect(within(row()).getByText(NO_LAUNCHER_TEXT)).toBeTruthy();
    expect(within(row()).queryByRole("group")).toBeNull();
  });

  it("fields stack below sm", () => {
    render(<ProjectSettingsCard project="alpha" />);
    const grid = model().parentElement;
    expect(grid?.className).toContain("grid-cols-1");
    expect(grid?.className).toContain("sm:grid-cols-[auto_1fr]");
    // Neither the fields nor a long launcher list may push the row wider than the screen.
    for (const field of [model(), effort()]) {
      expect(field.className).toContain("w-full");
      expect(field.className).toContain("min-w-0");
    }
    expect(within(row()).getByRole("group").className).toContain("flex-wrap");
  });
});
