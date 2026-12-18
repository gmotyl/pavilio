import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ConfirmCloseTerminalModal } from "../ConfirmCloseTerminalModal";
import { __resetAlertsForTests, getAlertsSnapshot } from "../../alerts/store";
import { todoKey } from "../../projects/useTodoList";
import type { TodoListResponse, TodoTask } from "../../projects/useTodoList";

const api = vi.hoisted(() => ({
  close: vi.fn<(project: string, id: string) => Promise<void>>(),
  progress: vi.fn<(project: string, id: string, body: { on: boolean }) => Promise<void>>(),
}));
vi.mock("../../../lib/api/todo", () => ({ todoApi: api }));

const TODO = { project: "pavilio", taskId: "t1" };
const TASK_SESSION = { id: "s1", name: "rotate-key", todo: TODO };

const listWith = (title: string): TodoListResponse =>
  ({
    status: "ok",
    tasks: [{ id: "t1", title, labels: [{ name: "in-progress" }] } as unknown as TodoTask],
  }) as unknown as TodoListResponse;

let client: QueryClient;
function wrap({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** A host whose kill succeeds: it resolves with every id it was asked to close. */
const killsAll = () => vi.fn(async (ids: string[]) => ids);

function openTaskClose(onConfirm = killsAll()) {
  const onCancel = vi.fn();
  render(<ConfirmCloseTerminalModal session={TASK_SESSION} onCancel={onCancel} onConfirm={onConfirm} />, {
    wrapper: wrap,
  });
  return { onConfirm, onCancel };
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(todoKey("pavilio"), listWith("Rotate Todoist key in .mcp.json"));
  api.close.mockReset().mockResolvedValue(undefined);
  api.progress.mockReset().mockResolvedValue(undefined);
  __resetAlertsForTests();
});

afterEach(() => cleanup());

describe("CloseTaskDialog", () => {
  it("closing a task terminal asks about its todo", () => {
    openTaskClose();
    const dialog = screen.getByRole("dialog", { name: "Close the task too?" });
    expect(dialog.textContent).toContain("Rotate Todoist key in .mcp.json");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "No — clear in progress" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Yes — close task" })).toBeTruthy();
    // The plain kill confirmation is replaced, not stacked.
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  // 💡 Ask and 🔥 Grill terminals, plus `? ` on Ask terminals started before that rename.
  it.each(["💡 Rotate key", "🔥 Rotate key", "? Rotate key", "Rotate key"])(
    "names the todo after the session %j when the todo list is not cached",
    (name) => {
      client.removeQueries({ queryKey: todoKey("pavilio") });
      const onConfirm = killsAll();
      render(
        <ConfirmCloseTerminalModal
          session={{ id: "s2", name, todo: TODO }}
          onCancel={() => {}}
          onConfirm={onConfirm}
        />,
        { wrapper: wrap },
      );
      const body = screen.getByRole("dialog", { name: "Close the task too?" }).querySelector("b");
      expect(body?.textContent).toBe("Rotate key");
    },
  );

  it("yes closes the todo and the terminal", async () => {
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { onConfirm } = openTaskClose();
    fireEvent.click(screen.getByRole("button", { name: "Yes — close task" }));
    expect(onConfirm).toHaveBeenCalledWith(["s1"]);
    await waitFor(() => expect(api.close).toHaveBeenCalledWith("pavilio", "t1"));
    expect(api.progress).not.toHaveBeenCalled();
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: todoKey("pavilio") }));
  });

  it("no clears in progress and closes the terminal", async () => {
    const { onConfirm } = openTaskClose();
    fireEvent.click(screen.getByRole("button", { name: "No — clear in progress" }));
    expect(onConfirm).toHaveBeenCalledWith(["s1"]);
    await waitFor(() => expect(api.progress).toHaveBeenCalledWith("pavilio", "t1", { on: false }));
    expect(api.close).not.toHaveBeenCalled();
  });

  it("close kills the terminal and leaves the todo untouched", async () => {
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { onConfirm } = openTaskClose();
    const close = screen.getByRole("button", { name: "Close" });
    // The same red Close as the plain kill confirmation.
    expect(close.classList.contains("bg-(--red)")).toBe(true);
    fireEvent.click(close);
    expect(onConfirm).toHaveBeenCalledWith(["s1"]);
    await new Promise((r) => setTimeout(r, 0));
    expect(api.close).not.toHaveBeenCalled();
    expect(api.progress).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("cancel keeps the terminal and writes nothing", () => {
    const { onConfirm, onCancel } = openTaskClose();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(api.close).not.toHaveBeenCalled();
    expect(api.progress).not.toHaveBeenCalled();
  });

  it("a failed todo write still closes the terminal and alerts naming the todo", async () => {
    api.close.mockRejectedValue(new Error("HTTP 500"));
    const { onConfirm } = openTaskClose();
    fireEvent.click(screen.getByRole("button", { name: "Yes — close task" }));
    expect(onConfirm).toHaveBeenCalledWith(["s1"]);
    await waitFor(() => expect(getAlertsSnapshot()).toHaveLength(1));
    const [alert] = getAlertsSnapshot();
    expect(alert!.kind).toBe("error");
    expect(alert!.title).toContain("Rotate Todoist key in .mcp.json");
  });

  it("the todo is settled only after its terminal was killed", async () => {
    let kill!: (killed: string[]) => void;
    const onConfirm = vi.fn(() => new Promise<string[]>((resolve) => (kill = resolve)));
    openTaskClose(onConfirm);
    fireEvent.click(screen.getByRole("button", { name: "Yes — close task" }));
    expect(onConfirm).toHaveBeenCalledWith(["s1"]);
    await new Promise((r) => setTimeout(r, 0));
    expect(api.close).not.toHaveBeenCalled();
    kill(["s1"]);
    await waitFor(() => expect(api.close).toHaveBeenCalledWith("pavilio", "t1"));
  });

  it("a failed kill leaves the todo untouched", async () => {
    const onConfirm = vi.fn(async (): Promise<string[]> => []);
    openTaskClose(onConfirm);
    fireEvent.click(screen.getByRole("button", { name: "Yes — close task" }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith(["s1"]));
    await new Promise((r) => setTimeout(r, 0));
    expect(api.close).not.toHaveBeenCalled();
    expect(api.progress).not.toHaveBeenCalled();
  });

  it("an ordinary terminal closes without the todo question", () => {
    const onConfirm = killsAll();
    render(
      <ConfirmCloseTerminalModal session={{ id: "s3", name: "shell" }} onCancel={() => {}} onConfirm={onConfirm} />,
      { wrapper: wrap },
    );
    expect(screen.queryByRole("dialog", { name: "Close the task too?" })).toBeNull();
    fireEvent.click(screen.getByTestId("confirm-close-terminal-confirm"));
    expect(onConfirm).toHaveBeenCalledWith(["s3"]);
    expect(api.close).not.toHaveBeenCalled();
    expect(api.progress).not.toHaveBeenCalled();
  });
});
