import { describe, it, expect, vi } from "vitest";
import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { bulkCloseTargets, killEach } from "../bulkCloseTargets";
import { ConfirmCloseTerminalModal } from "../ConfirmCloseTerminalModal";

const api = vi.hoisted(() => ({
  close: vi.fn(async () => undefined),
  progress: vi.fn(async () => undefined),
}));
vi.mock("../../../lib/api/todo", () => ({ todoApi: api }));

const strip = [
  { id: "a", project: "motyl" },
  { id: "b", project: "motyl" },
  { id: "c", project: "wingtip" },
];

describe("bulkCloseTargets", () => {
  it("close others targets strip minus session including minimised", () => {
    // The strip prop holds every session of the surface, minimised ones too.
    expect(bulkCloseTargets(strip, "b", "others")).toEqual(["a", "c"]);
  });

  it("close all on the global view targets every session", () => {
    expect(bulkCloseTargets(strip, "a", "all")).toEqual(["a", "b", "c"]);
  });
});

describe("killEach", () => {
  it("returns the ids whose kill failed, after trying every one", async () => {
    const kill = vi.fn(async (id: string) => {
      if (id === "b") return false;
      if (id === "c") throw new Error("boom");
      return true;
    });
    expect(await killEach(["a", "b", "c", "d"], kill)).toEqual(["b", "c"]);
    expect(kill).toHaveBeenCalledTimes(4);
  });
});

describe("bulk close of task terminals", () => {
  const taskBulk = {
    others: false,
    sessions: [
      { id: "a", name: "rotate-key", working: false, todo: { project: "motyl", taskId: "t1" } },
      { id: "b", name: "shell", working: false },
      { id: "c", name: "? Spike", working: true, todo: { project: "wingtip", taskId: "t2" } },
    ],
  };

  it("bulk close clears in progress on every task terminal", async () => {
    const onConfirm = vi.fn(async (ids: string[]) => ids);
    render(
      createElement(ConfirmCloseTerminalModal, {
        bulk: {
          others: false,
          sessions: [
            { id: "a", name: "rotate-key", working: false, todo: { project: "motyl", taskId: "t1" } },
            { id: "b", name: "shell", working: false },
            { id: "c", name: "? Spike", working: true, todo: { project: "wingtip", taskId: "t2" } },
          ],
        },
        onCancel: () => {},
        onConfirm,
      }),
    );
    // One confirmation, the existing one: no per-terminal todo question.
    expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
    expect(screen.queryByRole("dialog", { name: "Close the task too?" })).toBeNull();
    fireEvent.click(screen.getByTestId("confirm-close-terminal-confirm"));
    expect(onConfirm).toHaveBeenCalledWith(["a", "b", "c"]);
    await waitFor(() => expect(api.progress).toHaveBeenCalledTimes(2));
    expect(api.progress.mock.calls).toEqual([
      ["motyl", "t1", { on: false }],
      ["wingtip", "t2", { on: false }],
    ]);
    expect(api.close).not.toHaveBeenCalled();
  });

  it("bulk close leaves the todo of a terminal whose kill failed", async () => {
    api.progress.mockClear();
    // "c" could not be killed: only "a" and "b" closed.
    const onConfirm = vi.fn(async (): Promise<string[]> => ["a", "b"]);
    render(createElement(ConfirmCloseTerminalModal, { bulk: taskBulk, onCancel: () => {}, onConfirm }));
    fireEvent.click(screen.getByTestId("confirm-close-terminal-confirm"));
    await waitFor(() => expect(api.progress).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(api.progress.mock.calls).toEqual([["motyl", "t1", { on: false }]]);
  });
});
