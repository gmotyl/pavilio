import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { preferences, type RunButton, type TerminalLauncher } from "../../../preferences/declarations";
import {
  __resetPreferenceStoreForTests,
  readPreference,
  writePreference,
} from "../../../preferences/store";
import { AgentPencil } from "../AgentPencil";
import { RunAgentModal } from "../RunAgentModal";
import { NO_LAUNCHER_TEXT } from "../useProjectLauncher";

type PrefGlobals = { __PAVILIO_PREFS__?: Record<string, unknown> };
const globals = globalThis as unknown as PrefGlobals;

/** `shell` has a blank run loop, so it is never offered. */
const LAUNCHERS: TerminalLauncher[] = [
  { name: "shell", command: "bash", runLoop: "" },
  { name: "claude", command: "claude", runLoop: "/goal {prompt}" },
  { name: "opencode", command: "opencode", runLoop: "{prompt}", promptFlag: "--prompt" },
  { name: "codex", command: "codex", runLoop: "/goal {prompt}" },
];
const GRILL = { cli: "claude", model: "opus", effort: "high" };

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
  cleanup();
  delete globals.__PAVILIO_PREFS__;
  __resetPreferenceStoreForTests();
  vi.unstubAllGlobals();
});

const stored = () => readPreference(preferences.projectRunAgents, "pavilio");
const store = (agents: ReturnType<typeof stored>) =>
  writePreference(preferences.projectRunAgents, agents, "pavilio");
const dialog = () => screen.getByRole("dialog");
const press = (name: string) => fireEvent.click(within(dialog()).getByRole("button", { name }));
const model = () => within(dialog()).getByLabelText<HTMLInputElement>("Model");
const effort = () => within(dialog()).getByLabelText<HTMLSelectElement>("Effort");
const choices = () =>
  within(within(dialog()).getByRole("group", { name: "Runs with" })).getAllByRole("button");
const pressed = () =>
  choices()
    .filter((b) => b.getAttribute("aria-pressed") === "true")
    .map((b) => b.textContent);
const pencil = (name = "Grill") => screen.getByRole("button", { name: `Edit ${name}'s agent` });

/** A whole click: the window closes only when the press started on the backdrop too. */
const clickBackdrop = () => {
  const backdrop = screen.getByTestId("run-agent-modal-backdrop");
  fireEvent.mouseDown(backdrop);
  fireEvent.click(backdrop);
};

/** Renders a button's pencil and opens its window from it. */
function open(button: RunButton = "todo.grill", name = "Grill") {
  const view = render(<AgentPencil project="pavilio" button={button} />);
  pencil(name).focus();
  fireEvent.click(pencil(name));
  return view;
}

describe("RunAgentModal", () => {
  it("names the button in title and line", () => {
    const names: [RunButton, string][] = [
      ["todo.run", "Run"],
      ["todo.goal", "Run with /goal"],
      ["todo.grill", "Grill"],
      ["todo.ask", "Ask"],
      ["plan.run", "Run"],
      ["plan.archive", "Archive"],
      ["pr.explain", "Explain"],
    ];
    for (const [button, name] of names) {
      open(button, name);
      expect(screen.getByRole("dialog", { name: `${name} agent` })).toBeTruthy();
      expect(within(dialog()).getByText(`For every ${name} in this project.`)).toBeTruthy();
      cleanup();
    }
  });

  it("offers Default and each offered launcher, then Model, Effort, Cancel and Save", () => {
    store({ "todo.grill": GRILL });
    open();
    expect(choices().map((b) => b.textContent)).toEqual(["Default", "claude", "opencode", "codex"]);
    expect(pressed()).toEqual(["claude"]);
    expect(document.activeElement?.textContent).toBe("claude");
    expect(model().value).toBe("opus");
    expect(effort().value).toBe("high");
    const buttons = within(dialog()).getAllByRole("button").map((b) => b.textContent);
    expect(buttons.slice(-2)).toEqual(["Cancel", "Save"]);
  });

  it("Default shows what it means now", () => {
    open();
    expect(pressed()).toEqual(["Default"]);
    expect(within(dialog()).getByText("Now")).toBeTruthy();
    expect(within(dialog()).getByText("claude, sonnet, medium")).toBeTruthy();
    expect(within(dialog()).queryByText("Model")).toBeNull();
    expect(within(dialog()).queryByText("Effort")).toBeNull();

    // Back to Default from a CLI drops the fields again.
    press("codex");
    expect(within(dialog()).queryByText("Now")).toBeNull();
    press("Default");
    expect(within(dialog()).getByText("claude, sonnet, medium")).toBeTruthy();
    expect(within(dialog()).queryByLabelText("Model")).toBeNull();
  });

  it("Default says so when no launcher can run", () => {
    writePreference(preferences.terminalLaunchers, [LAUNCHERS[0]]);
    open();
    expect(within(dialog()).getByText(NO_LAUNCHER_TEXT)).toBeTruthy();
  });

  it("changing the CLI empties the fields", () => {
    store({ "todo.grill": GRILL });
    open();
    press("codex");
    expect(pressed()).toEqual(["codex"]);
    expect(model().value).toBe("");
    expect(model().placeholder).toBe("CLI default");
    expect(effort().value).toBe("");
    expect(effort().selectedOptions[0].textContent).toBe("CLI default");
  });

  it("opencode has no effort", () => {
    open();
    press("opencode");
    expect(within(dialog()).getByText("Not available in opencode")).toBeTruthy();
    expect(within(dialog()).queryByLabelText("Effort")).toBeNull();
    expect(model()).toBeTruthy();
  });

  it("nothing is stored before Save", () => {
    open();
    press("claude");
    fireEvent.change(model(), { target: { value: "opus" } });
    fireEvent.blur(model());
    fireEvent.change(effort(), { target: { value: "high" } });
    expect(stored()).toEqual({});
  });

  it("Escape, Cancel and backdrop store nothing", () => {
    store({ "todo.grill": GRILL });
    const closings = [
      () => fireEvent.keyDown(document.activeElement!, { key: "Escape" }),
      () => press("Cancel"),
      () => clickBackdrop(),
    ];
    for (const close of closings) {
      open();
      press("codex");
      // A click inside is not the backdrop's.
      fireEvent.click(dialog());
      expect(dialog()).toBeTruthy();
      close();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(pencil());
      expect(stored()).toEqual({ "todo.grill": GRILL });
      cleanup();
    }
  });

  it("a drag from a field to the backdrop keeps the window", () => {
    open();
    press("claude");
    fireEvent.change(model(), { target: { value: "opus" } });
    const backdrop = screen.getByTestId("run-agent-modal-backdrop");
    // The browser sends the click of such a drag to the common ancestor.
    fireEvent.mouseDown(model());
    fireEvent.mouseUp(backdrop);
    fireEvent.click(backdrop);
    expect(model().value).toBe("opus");

    clickBackdrop();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Save stores and returns focus", () => {
    store({ "todo.ask": { cli: "codex" } });
    open();
    press("claude");
    fireEvent.change(model(), { target: { value: " opus " } });
    fireEvent.change(effort(), { target: { value: "high" } });
    press("Save");
    expect(stored()).toEqual({ "todo.ask": { cli: "codex" }, "todo.grill": GRILL });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(pencil());
    expect(pencil().title).toBe("claude, opus, high");
  });

  it("saving Default removes the override", () => {
    store({ "todo.grill": GRILL, "todo.ask": { cli: "codex" } });
    open();
    press("Default");
    press("Save");
    expect(stored()).toEqual({ "todo.ask": { cli: "codex" } });
    expect(pencil().title).toBe("claude, sonnet, medium");
  });

  it("a removed launcher stays selected", () => {
    const gone = { cli: "gemini", model: "pro" };
    store({ "todo.grill": gone });
    open();
    expect(choices().map((b) => b.textContent)).toEqual([
      "Default",
      "gemini",
      "claude",
      "opencode",
      "codex",
    ]);
    expect(pressed()).toEqual(["gemini"]);
    press("Save");
    expect(stored()).toEqual({ "todo.grill": gone });
  });

  it("fields stack below sm", () => {
    open();
    press("claude");
    const grid = model().parentElement!;
    expect(grid.className).toContain("grid-cols-1");
    expect(grid.className).toContain("sm:grid-cols-[auto_1fr]");
    // A 16px gutter on each side.
    expect(dialog().className).toContain("w-full");
    expect(dialog().className).toContain("max-w-[min(440px,calc(100vw-32px))]");
  });

  it("traps Tab inside the window", () => {
    open();
    const [first] = choices();
    const save = within(dialog()).getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.keyDown(save, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(save);
  });

  it("keys and clicks do not reach what the pencil sits in", () => {
    const onKeyDown = vi.fn();
    const onClick = vi.fn();
    const onDocumentKey = vi.fn();
    document.addEventListener("keydown", onDocumentKey);
    render(
      <div onKeyDown={onKeyDown} onClick={onClick}>
        <AgentPencil project="pavilio" button="todo.grill" />
      </div>,
    );
    fireEvent.click(pencil());
    onClick.mockClear();
    press("claude");
    fireEvent.keyDown(effort(), { key: "ArrowDown" });
    fireEvent.keyDown(effort(), { key: "Escape" });
    fireEvent.click(pencil());
    onClick.mockClear();
    clickBackdrop();
    document.removeEventListener("keydown", onDocumentKey);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
    expect(onDocumentKey.mock.calls.map(([e]) => (e as KeyboardEvent).key)).not.toContain("Escape");
  });

  it("presses and focus do not reach what the pencil sits in", () => {
    const onMouseDown = vi.fn();
    const onFocus = vi.fn();
    render(
      <div onMouseDown={onMouseDown} onFocus={onFocus}>
        <AgentPencil project="pavilio" button="todo.grill" />
      </div>,
    );
    fireEvent.click(pencil());
    press("claude");
    fireEvent.mouseDown(model());
    act(() => model().focus());
    fireEvent.mouseDown(screen.getByTestId("run-agent-modal-backdrop"));
    expect(document.activeElement).toBe(model());
    expect(onMouseDown).not.toHaveBeenCalled();
    expect(onFocus).not.toHaveBeenCalled();

    // Focus handed back to the pencil is the parent's again.
    press("Cancel");
    expect(onFocus).toHaveBeenCalledTimes(1);
  });

  it("a pencil in a menu leaves the window to its owner", () => {
    const onOpen = vi.fn();
    render(<AgentPencil project="pavilio" button="todo.grill" onOpen={onOpen} />);
    fireEvent.click(pencil());
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("on its own it returns focus to the passed element, else to the opener", () => {
    const caret = document.createElement("button");
    const item = document.createElement("button");
    document.body.append(caret, item);
    const props = { project: "pavilio", button: "todo.grill" as const, onClose: () => {} };

    item.focus();
    const passed = render(<RunAgentModal {...props} returnFocus={{ current: caret }} />);
    // The menu the window was opened from is gone by the time it closes.
    act(() => item.remove());
    passed.unmount();
    expect(document.activeElement).toBe(caret);

    document.body.append(item);
    item.focus();
    render(<RunAgentModal {...props} />).unmount();
    expect(document.activeElement).toBe(item);
    caret.remove();
    item.remove();
  });
});
