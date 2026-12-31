import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const proj = (name: string) => ({
  name,
  path: `/tmp/${name}`,
  hasIndex: false,
  hasNotes: false,
  hasProgress: false,
  hasPlans: false,
  hasWiki: false,
  latestProgressDate: null,
  kind: "project",
  lastActivity: null,
  repos: [],
  group: null,
});
let PROJECTS = [proj("northwind"), proj("workspace")];
vi.mock("../useProjects", () => ({ useProjects: () => PROJECTS }));
vi.mock("../useLaunchRun", () => ({ useLaunchRun: () => async () => {} }));
vi.mock("../../alerts/store", () => ({ alerts: { error: vi.fn(), success: vi.fn() } }));

import { ActionModal } from "../ActionModal";
import { ActionsSection } from "../ActionsSection";
import { preferences } from "../../../preferences/declarations";
import {
  __resetPreferenceStoreForTests,
  clearPreference,
  readPreference,
  writePreference,
} from "../../../preferences/store";

const SEED = [
  { label: "Harvest", runner: "claude", text: "do-harvest", project: "workspace" },
  { label: "Pull", runner: "shell", text: "git pull", project: "northwind" },
];

const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const stored = () => readPreference(preferences.homeActions);

describe("ActionModal", () => {
  beforeEach(() => {
    PROJECTS = [proj("northwind"), proj("workspace")];
    __resetPreferenceStoreForTests();
    writePreference(preferences.homeActions, SEED);
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
    __resetPreferenceStoreForTests();
  });

  it("Delete's base border is a class, so its hover border is not shadowed by an inline style", () => {
    render(<ActionModal index={0} onClose={() => {}} />);
    const del = screen.getByRole("button", { name: "Delete" });
    expect(del.style.borderColor).toBe("");
    expect(del.className).toContain("border-[#5a2a2a]");
    expect(del.className).toContain("hover:border-[#8a3a3a]");
  });

  it("edit opens filled with Delete", () => {
    render(<ActionModal index={0} onClose={() => {}} />);
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(screen.getByRole("heading", { name: "Edit action" })).toBeTruthy();
    expect(field("Label").value).toBe("Harvest");
    expect(field("Prompt").value).toBe("do-harvest");
    expect((field("Project") as unknown as HTMLSelectElement).value).toBe("workspace");
    const group = screen.getByRole("group", { name: "Runs with" });
    const names = Array.from(group.querySelectorAll("button")).map((b) => b.textContent);
    expect(names).toEqual(["claude", "codex", "opencode", "shell"]);
    expect(screen.getByRole("button", { name: "claude" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("action-modal-hint")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    // 390px: the modal never outgrows the viewport.
    expect(dialog.className).toContain("w-full");
    expect(dialog.className).toContain("max-w-[min(440px,calc(100vw-32px))]");
  });

  it("uses readable text and hover/focus styles (no muted-on-elevated, no inert buttons)", () => {
    render(<ActionModal index={0} onClose={() => {}} />);
    const dialog = screen.getByRole("dialog");
    for (const l of Array.from(dialog.querySelectorAll("label"))) {
      expect(l.className).toContain("text-sm");
      expect(l.getAttribute("style") ?? "").not.toContain("--text-muted");
    }
    const ids = ["action-modal-save", "action-modal-delete", "action-modal-cancel", "action-modal-runner-claude", "action-modal-runner-codex"];
    for (const id of ids) {
      const b = screen.getByTestId(id);
      expect(b.className).toMatch(/hover:bg-/);
      expect(b.className).toContain("focus-visible:");
      expect(b.getAttribute("style") ?? "").not.toContain("--text-muted");
    }
    // The hint keeps its original muted 12px look.
    const hint = screen.getByTestId("action-modal-hint");
    expect(hint.className).toContain("text-[12px]");
    expect(hint.getAttribute("style")).toContain("--text-muted");
  });

  it("shell runner relabels the field Command", () => {
    render(<ActionModal index={0} onClose={() => {}} />);
    expect(screen.queryByLabelText("Command")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "shell" }));
    expect(field("Command")).toBeTruthy();
    expect(screen.queryByLabelText("Prompt")).toBeNull();
    // Editing a stored shell action opens with Command already.
    cleanup();
    render(<ActionModal index={1} onClose={() => {}} />);
    expect(field("Command").value).toBe("git pull");
  });

  it("new opens empty with defaults and no Delete", () => {
    render(<ActionModal index={null} onClose={() => {}} />);
    expect(screen.getByRole("heading", { name: "New action" })).toBeTruthy();
    expect(field("Label").value).toBe("");
    expect(field("Prompt").value).toBe("");
    expect(screen.getByRole("button", { name: "claude" }).getAttribute("aria-pressed")).toBe("true");
    expect((field("Project") as unknown as HTMLSelectElement).value).toBe("workspace");
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  });

  it("save is disabled until required fields are filled", () => {
    render(<ActionModal index={null} onClose={() => {}} />);
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(field("Label"), { target: { value: "X" } });
    expect(save.disabled).toBe(true);
    fireEvent.change(field("Prompt"), { target: { value: "  " } });
    expect(save.disabled).toBe(true);
    fireEvent.change(field("Prompt"), { target: { value: "go" } });
    expect(save.disabled).toBe(false);
    fireEvent.change(field("Label"), { target: { value: "" } });
    expect(save.disabled).toBe(true);
  });

  it("save edits in place; save from new appends", () => {
    const onClose = vi.fn();
    const { unmount } = render(<ActionModal index={0} onClose={onClose} />);
    fireEvent.change(field("Label"), { target: { value: "Harvest 2" } });
    fireEvent.click(screen.getByRole("button", { name: "codex" }));
    fireEvent.change(field("Project"), { target: { value: "northwind" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(stored()).toEqual([
      { label: "Harvest 2", runner: "codex", text: "do-harvest", project: "northwind" },
      SEED[1],
    ]);
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();

    render(<ActionModal index={null} onClose={onClose} />);
    fireEvent.change(field("Label"), { target: { value: "New one" } });
    fireEvent.change(field("Prompt"), { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(stored()).toHaveLength(3);
    expect(stored()[2]).toEqual({
      label: "New one",
      runner: "claude",
      text: "hello",
      project: "workspace",
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("writes the full list when home.actions was never stored", () => {
    clearPreference(preferences.homeActions);
    const onClose = vi.fn();
    render(<ActionModal index={1} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(stored()).toHaveLength(1);
    expect(stored()[0].label).toBe("Process meetings");
  });

  it("delete removes and closes", () => {
    const onClose = vi.fn();
    render(<ActionModal index={0} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(stored()).toEqual([SEED[1]]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("cancel, Esc and backdrop write nothing", () => {
    const onClose = vi.fn();
    render(<ActionModal index={0} onClose={onClose} />);
    fireEvent.change(field("Label"), { target: { value: "changed" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getByTestId("action-modal-backdrop"));
    expect(onClose).toHaveBeenCalledTimes(3);
    // A click inside the dialog does not close it.
    fireEvent.click(screen.getByRole("dialog"));
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(stored()).toEqual(SEED);
  });

  it("new action picks up a project list that loads after it opened", () => {
    PROJECTS = [];
    const { rerender } = render(<ActionModal index={null} onClose={() => {}} />);
    expect((field("Project") as unknown as HTMLSelectElement).value).toBe("");
    fireEvent.change(field("Label"), { target: { value: "X" } });
    fireEvent.change(field("Prompt"), { target: { value: "go" } });
    // An empty Project keeps Save disabled.
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    PROJECTS = [proj("northwind"), proj("workspace")];
    rerender(<ActionModal index={null} onClose={() => {}} />);
    expect((field("Project") as unknown as HTMLSelectElement).value).toBe("workspace");
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a project the user picked survives the list loading", () => {
    PROJECTS = [proj("northwind")];
    const { rerender } = render(<ActionModal index={null} onClose={() => {}} />);
    fireEvent.change(field("Project"), { target: { value: "northwind" } });
    PROJECTS = [proj("workspace"), proj("northwind")];
    rerender(<ActionModal index={null} onClose={() => {}} />);
    expect((field("Project") as unknown as HTMLSelectElement).value).toBe("northwind");
  });

  it("save and delete follow the edited action when the list is reordered", () => {
    const { unmount } = render(<ActionModal index={0} onClose={() => {}} />);
    act(() => writePreference(preferences.homeActions, [SEED[1], SEED[0]]));
    fireEvent.change(field("Label"), { target: { value: "Harvest 2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(stored()).toEqual([SEED[1], { ...SEED[0], label: "Harvest 2" }]);
    unmount();

    writePreference(preferences.homeActions, SEED);
    render(<ActionModal index={0} onClose={() => {}} />);
    act(() => writePreference(preferences.homeActions, [SEED[1], SEED[0]]));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(stored()).toEqual([SEED[1]]);
  });

  it("editing the second of two identical actions edits that one", () => {
    writePreference(preferences.homeActions, [SEED[0], SEED[0]]);
    render(<ActionModal index={1} onClose={() => {}} />);
    fireEvent.change(field("Label"), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(stored()).toEqual([SEED[0], { ...SEED[0], label: "Renamed" }]);
  });

  it("closes without writing when the edited action is gone", () => {
    const onClose = vi.fn();
    render(<ActionModal index={0} onClose={onClose} />);
    act(() => writePreference(preferences.homeActions, [SEED[1]]));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(stored()).toEqual([SEED[1]]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("fails closed when an identical twin makes the edited slot ambiguous", () => {
    writePreference(preferences.homeActions, [SEED[0], SEED[0]]);
    const onClose = vi.fn();
    render(<ActionModal index={1} onClose={onClose} />);
    // Another tab deletes the 2nd entry; the survivor is indistinguishable.
    act(() => writePreference(preferences.homeActions, [SEED[0]]));
    fireEvent.change(field("Label"), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(stored()).toEqual([SEED[0]]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("fails closed on Save and Delete when [A, A] shrinks to [A] under index 0", () => {
    for (const name of ["Save", "Delete"]) {
      writePreference(preferences.homeActions, [SEED[0], SEED[0]]);
      const onClose = vi.fn();
      const { unmount } = render(<ActionModal index={0} onClose={onClose} />);
      // Another tab removes the first entry; actions[0] still equals the original.
      act(() => writePreference(preferences.homeActions, [SEED[0]]));
      fireEvent.change(field("Label"), { target: { value: "Renamed" } });
      fireEvent.click(screen.getByRole("button", { name }));
      expect(stored()).toEqual([SEED[0]]);
      expect(onClose).toHaveBeenCalledTimes(1);
      unmount();
    }
  });

  it("fails closed on delete when several matches remain", () => {
    writePreference(preferences.homeActions, [SEED[0], SEED[0], SEED[0]]);
    render(<ActionModal index={2} onClose={() => {}} />);
    act(() => writePreference(preferences.homeActions, [SEED[0], SEED[0], SEED[1]]));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(stored()).toEqual([SEED[0], SEED[0], SEED[1]]);
  });

  it("traps Tab and Shift+Tab inside the dialog", () => {
    render(<ActionModal index={0} onClose={() => {}} />);
    const dialog = screen.getByRole("dialog");
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>("input, select, button:not([disabled])"),
    );
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    first.focus();
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it("mounts the dialog on document.body, outside the actions section", () => {
    // An ancestor stacking context would trap a fixed z-[100] modal under the page.
    const { container } = render(<ActionsSection project="workspace" />);
    fireEvent.click(screen.getByTestId("action-edit-0"));
    const dialog = screen.getByRole("dialog");
    expect(document.body.contains(dialog)).toBe(true);
    // The guard: rendered in place, the dialog would sit inside the render container.
    expect(container.contains(dialog)).toBe(false);
  });

  it("keeps a stored runner that is no longer a launcher pressed", () => {
    writePreference(preferences.homeActions, [
      { label: "Old", runner: "gemini", text: "x", project: "northwind" },
    ]);
    render(<ActionModal index={0} onClose={() => {}} />);
    expect(screen.getByRole("button", { name: "gemini" }).getAttribute("aria-pressed")).toBe("true");
  });

  describe("Model field", () => {
    const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));

    it("shows the Model field with claude suggestions for a claude runner", () => {
      render(<ActionModal index={0} onClose={() => {}} />);
      const model = field("Model");
      expect(model.placeholder).toBe("CLI default");
      const list = document.getElementById(model.getAttribute("list") ?? "");
      expect(list?.tagName).toBe("DATALIST");
      expect(Array.from(list!.querySelectorAll("option")).map((o) => o.value)).toEqual([
        "opus",
        "sonnet",
        "haiku",
      ]);
      // Directly below Runs with: the group's next sibling is the Model label.
      const group = screen.getByRole("group", { name: "Runs with" });
      expect(group.nextElementSibling?.textContent).toBe("Model");
    });

    it("shows no effort field", () => {
      render(<ActionModal index={0} onClose={() => {}} />);
      expect(screen.getByLabelText("Model")).toBeTruthy();
      expect(screen.queryByLabelText("Effort")).toBeNull();
    });

    it("hides the Model field for shell and custom launchers", () => {
      writePreference(preferences.terminalLaunchers, [
        { name: "claude", command: "claude" },
        { name: "mine", command: "my-agent --fast" },
      ]);
      render(<ActionModal index={0} onClose={() => {}} />);
      expect(field("Model")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "shell" }));
      expect(screen.queryByLabelText("Model")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "mine" }));
      expect(screen.queryByLabelText("Model")).toBeNull();
    });

    it("saves a trimmed model", () => {
      clearPreference(preferences.homeActions);
      render(<ActionModal index={0} onClose={() => {}} />);
      expect(field("Label").value).toBe("Process meetings");
      fireEvent.change(field("Model"), { target: { value: "  haiku  " } });
      save();
      expect(stored()[0]).toEqual({
        label: "Process meetings",
        runner: "claude",
        text: "pavilio-note-batch",
        project: "workspace",
        model: "haiku",
      });
    });

    it("omits model when blank", () => {
      clearPreference(preferences.homeActions);
      // Read what the modal hands the store, before the codec: reading back
      // through `stored()` would pass even without the modal's own guard,
      // because `toHomeAction` already drops a blank model on parse.
      const serialize = vi.spyOn(preferences.homeActions.codec, "serialize");
      render(<ActionModal index={0} onClose={() => {}} />);
      fireEvent.change(field("Model"), { target: { value: "   " } });
      save();
      expect(serialize).toHaveBeenCalled();
      const written = serialize.mock.lastCall![0];
      serialize.mockRestore();
      expect("model" in written[0]).toBe(false);
      expect("model" in stored()[0]).toBe(false);
    });

    it("omits model when the runner is unsupported at save", () => {
      render(<ActionModal index={0} onClose={() => {}} />);
      fireEvent.change(field("Model"), { target: { value: "opus" } });
      fireEvent.click(screen.getByRole("button", { name: "shell" }));
      save();
      expect(stored()[0].runner).toBe("shell");
      expect("model" in stored()[0]).toBe(false);
    });

    it("opens filled with the action's model", () => {
      clearPreference(preferences.homeActions);
      render(<ActionModal index={0} onClose={() => {}} />);
      expect(field("Model").value).toBe("sonnet");
    });

    it("treats actions differing only by model as different", () => {
      const base = { label: "A", runner: "claude", text: "go", project: "northwind" };
      writePreference(preferences.homeActions, [
        { ...base, model: "opus" },
        { ...base, model: "haiku" },
      ]);
      render(<ActionModal index={1} onClose={() => {}} />);
      // The list moves underneath: the edited action now sits at index 0.
      act(() => {
        writePreference(preferences.homeActions, [
          { ...base, model: "haiku" },
          { ...base, model: "opus" },
        ]);
      });
      fireEvent.change(field("Label"), { target: { value: "B" } });
      save();
      expect(stored()).toEqual([
        { ...base, label: "B", model: "haiku" },
        { ...base, model: "opus" },
      ]);
    });
  });
});
