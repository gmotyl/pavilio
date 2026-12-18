import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { preferences } from "../../../preferences/declarations";
import { __resetPreferenceStoreForTests, readPreference } from "../../../preferences/store";
import { localISODate } from "../../time/dateLocal";
import { TodoTab } from "../TodoTab";
import type { TodoListResponse, TodoTask } from "../useTodoList";

/**
 * The Columns view. The drop handlers are driven directly with fireEvent and a dataTransfer
 * stub: no browser automation can start a native HTML5 drag.
 */

const PROJECT = "pavilio";

/** A local day `n` days from today, as the columns read it. */
function day(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return localISODate(d);
}

function task(over: Partial<TodoTask> & { id: string }): TodoTask {
  return {
    title: `Task ${over.id}`,
    description: "",
    recurring: false,
    priority: 4,
    commentCount: 0,
    section: "workspace",
    labels: [],
    url: `https://app.todoist.com/app/task/${over.id}`,
    scope: "project",
    ...over,
  };
}

const due = (n: number) => ({ date: day(n), isOverdue: n < 0, isToday: n === 0 });

const OVERDUE = task({ id: "o1", title: "Rotate the key", due: due(-1) });
const TODAY_A = task({ id: "d1", title: "Archive the change", due: due(0) });
const TODAY_B = task({ id: "d2", title: "Review the PR", due: { ...due(0), date: `${day(0)}T14:00:00`, time: "14:00" } });
const TOMORROW = task({ id: "m1", title: "Ship the release", due: due(1) });
const SPIKE = task({
  id: "r1",
  title: "Web push spike",
  recurring: true,
  due: { ...due(6), string: "every week" },
});
const NONE = task({ id: "n1", title: "Someday idea" });

const ALL = [OVERDUE, TODAY_A, TOMORROW, SPIKE, TODAY_B, NONE];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** The server's list; a due write changes it, as Todoist would. */
let server: TodoTask[];
/** What the next due write answers; 204 applies it. */
let dueStatus: number;
let dueWrites: Array<{ id: string; body: unknown }>;

beforeEach(() => {
  localStorage.clear();
  __resetPreferenceStoreForTests();
  server = ALL.map((t) => ({ ...t }));
  dueStatus = 204;
  dueWrites = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url === `/api/todo/${PROJECT}`) {
        const list: TodoListResponse = {
          status: "ok",
          writeSection: "workspace",
          sectionUrl: "https://app.todoist.com/app/project/p1",
          sections: ["workspace"],
          tasks: server,
        };
        return json(list);
      }
      const m = /^\/api\/todo\/pavilio\/tasks\/([^/]+)\/due$/.exec(url);
      if (m && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { day: "today" | "tomorrow" | "none" };
        dueWrites.push({ id: m[1]!, body });
        if (dueStatus !== 204) return json({ error: "Todoist refused the change" }, dueStatus);
        const offset = { today: 0, tomorrow: 1, none: null }[body.day];
        server = server.map((t) =>
          t.id === m[1] ? { ...t, recurring: false, due: offset === null ? undefined : due(offset) } : t,
        );
        return new Response(null, { status: 204 });
      }
      return json({ error: "unexpected" }, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  __resetPreferenceStoreForTests();
});

async function renderColumns() {
  render(
    <MemoryRouter>
      <TodoTab projectName={PROJECT} />
    </MemoryRouter>,
    { wrapper: queryWrapper().wrapper },
  );
  fireEvent.click(await screen.findByTestId("todo-view-columns"));
  return screen.getByTestId("todo-columns");
}

const COLUMN_IDS = ["overdue", "today", "tomorrow", "future", "other"] as const;
const col = (c: (typeof COLUMN_IDS)[number]) => screen.getByTestId(`todo-col-${c}`);
const titlesIn = (c: (typeof COLUMN_IDS)[number]) =>
  within(col(c))
    .queryAllByTestId("todo-title")
    .map((t) => t.textContent);
const dragOf = (t: TodoTask) => screen.getAllByTestId("todo-drag").find((d) => d.dataset.id === t.id)!;

/** A dataTransfer stand-in: jsdom has no DataTransfer. */
function transfer() {
  const data: Record<string, string> = {};
  return {
    setData: (type: string, value: string) => {
      data[type] = value;
    },
    getData: (type: string) => data[type] ?? "",
    effectAllowed: "",
    dropEffect: "",
  };
}

function startDrag(t: TodoTask) {
  const dataTransfer = transfer();
  fireEvent.dragStart(dragOf(t), { dataTransfer });
  return dataTransfer;
}

/** Hover then drop on a column; returns whether the hover was accepted (default prevented). */
function dropOn(c: (typeof COLUMN_IDS)[number], dataTransfer: ReturnType<typeof transfer>) {
  const accepted = !fireEvent.dragOver(col(c), { dataTransfer });
  fireEvent.drop(col(c), { dataTransfer });
  return accepted;
}

/**
 * Leave a column for `to`. `fireEvent.dragLeave` drops `relatedTarget`, so the handler's
 * "moved onto a child" check would never see it; jsdom has no DragEvent, hence a MouseEvent.
 */
function leave(c: (typeof COLUMN_IDS)[number], to: Element) {
  act(() => {
    col(c).dispatchEvent(new MouseEvent("dragleave", { bubbles: true, relatedTarget: to }));
  });
}

/** No column carries a drag cue: no dashed outline, dimming, hint or ghost. */
function expectAtRest() {
  for (const c of COLUMN_IDS) {
    expect(col(c).dataset.drop).toBeUndefined();
    expect(col(c).className).not.toContain("border-dashed");
    expect(col(c).className).not.toContain("opacity-");
  }
  expect(screen.queryAllByTestId("todo-col-hint")).toHaveLength(0);
  expect(screen.queryByTestId("todo-col-ghost")).toBeNull();
  expect(screen.getByTestId("todo-columns").dataset.dragging).toBeUndefined();
}

describe("TodoColumns", () => {
  it("columns render in order with counts", async () => {
    const board = await renderColumns();
    expect(screen.queryByTestId("todo-list")).toBeNull();
    const sections = [...board.querySelectorAll("section")];
    expect(sections.map((s) => s.dataset.testid)).toEqual(COLUMN_IDS.map((c) => `todo-col-${c}`));
    expect(sections.map((s) => s.querySelector("h3")?.firstChild?.textContent)).toEqual([
      "Overdue",
      "Today",
      "Tomorrow",
      "Future",
      "Other",
    ]);
    expect(sections.map((s) => within(s).getByTestId("todo-col-count").textContent)).toEqual(["1", "2", "1", "1", "1"]);
    // Cards keep the List order inside a column, and are the shared card.
    expect(titlesIn("today")).toEqual(["Archive the change", "Review the PR"]);
    expect(titlesIn("other")).toEqual(["Someday idea"]);
    expect(within(col("today")).getAllByTestId("todo-row")).toHaveLength(2);
    // Wraps instead of scrolling sideways (one column per row at 390px); no outline at rest.
    expect(board.className).toContain("grid-cols-[repeat(auto-fit,minmax(230px,1fr))]");
    expect(board.className).not.toMatch(/overflow-x|grid-flow-col/);
    expectAtRest();
  });

  it("drag start shows drop cues only on accepting columns", async () => {
    await renderColumns();
    const dt = startDrag(OVERDUE);
    expect(dt.getData("text/plain")).toBe(OVERDUE.id);
    expect(screen.getByTestId("todo-columns").dataset.dragging).toBe("true");
    for (const c of ["today", "tomorrow", "other"] as const) {
      expect(col(c).dataset.drop).toBe("ok");
      expect(col(c).className).toContain("border-dashed");
    }
    for (const c of ["overdue", "future"] as const) {
      expect(col(c).dataset.drop).toBe("no");
      expect(col(c).className).toContain("opacity-55");
      expect(col(c).className).not.toContain("border-dashed");
    }
    expect(screen.getAllByTestId("todo-col-hint").map((h) => h.textContent)).toEqual([
      "Drop: due today, time kept",
      "Drop: due tomorrow, time kept",
      "Drop: remove the date",
    ]);
    // Only the hovered accepting column shows the ghost.
    expect(screen.queryByTestId("todo-col-ghost")).toBeNull();
    expect(fireEvent.dragOver(col("other"), { dataTransfer: dt })).toBe(false);
    expect(within(col("other")).getByTestId("todo-col-ghost")).toBeTruthy();
    expect(screen.getAllByTestId("todo-col-ghost")).toHaveLength(1);
    // Moving onto a child of the hovered column is not leaving it: the ghost stays.
    const ghost = within(col("other")).getByTestId("todo-col-ghost");
    leave("other", ghost);
    expect(within(col("other")).getByTestId("todo-col-ghost")).toBeTruthy();
    // Hovering a refusing column neither accepts nor moves the ghost.
    expect(fireEvent.dragOver(col("future"), { dataTransfer: dt })).toBe(true);
    expect(within(col("future")).queryByTestId("todo-col-ghost")).toBeNull();
    leave("other", col("future"));
    expect(screen.queryByTestId("todo-col-ghost")).toBeNull();

    fireEvent.dragEnd(dragOf(OVERDUE), { dataTransfer: dt });
    expectAtRest();

    // A todo's own column takes no drop: it is dimmed while that todo is dragged.
    startDrag(TODAY_A);
    expect(col("today").dataset.drop).toBe("no");
    expect(col("tomorrow").dataset.drop).toBe("ok");
    fireEvent.dragEnd(dragOf(TODAY_A));
    expectAtRest();
  });

  it("drop on today moves the todo", async () => {
    await renderColumns();
    const dt = startDrag(OVERDUE);
    expect(dropOn("today", dt)).toBe(true);
    // The cues go on drop, before the server answers.
    expectAtRest();
    // Optimistic: the card moves to Today with the cache patch, before the server answers.
    await waitFor(() => expect(titlesIn("today")).toContain("Rotate the key"));
    expect(titlesIn("overdue")).toEqual([]);
    await waitFor(() => expect(dueWrites).toEqual([{ id: OVERDUE.id, body: { day: "today" } }]));
    await waitFor(() => expect(within(col("today")).getByTestId("todo-col-count").textContent).toBe("3"));
    expect(screen.queryByTestId("todo-move-error")).toBeNull();
  });

  it("a failed move puts the card back with an alert on it", async () => {
    await renderColumns();
    dueStatus = 409;
    dropOn("tomorrow", startDrag(TODAY_A));
    await waitFor(() => expect(dueWrites).toHaveLength(1));
    const alert = await screen.findByTestId("todo-move-error");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain('Couldn\'t move "Archive the change"');
    // Back in its column, and the alert sits with that card.
    expect(titlesIn("today")).toEqual(["Archive the change", "Review the PR"]);
    expect(titlesIn("tomorrow")).toEqual(["Ship the release"]);
    expect(dragOf(TODAY_A).contains(alert)).toBe(true);
  });

  it("drop on a refused column writes nothing", async () => {
    await renderColumns();
    expect(dropOn("future", startDrag(TODAY_A))).toBe(false);
    expectAtRest();
    expect(dropOn("overdue", startDrag(TODAY_A))).toBe(false);
    // Its own column refuses too.
    expect(dropOn("today", startDrag(TODAY_A))).toBe(false);
    expectAtRest();
    expect(titlesIn("today")).toEqual(["Archive the change", "Review the PR"]);
    expect(screen.queryByRole("dialog")).toBeNull();
    // Give a stray write the chance to show up.
    await new Promise((r) => setTimeout(r, 20));
    expect(dueWrites).toEqual([]);
  });

  it("drop of a recurring todo on other asks first; cancel writes nothing", async () => {
    await renderColumns();
    dropOn("other", startDrag(SPIKE));
    expectAtRest();
    let dialog = screen.getByRole("dialog", { name: "Remove the recurrence?" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.textContent).toContain("Web push spike repeats every week.");
    expect(within(dialog).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Cancel",
      "Remove date and recurrence",
    ]);
    // The safe choice has focus; Tab cycles inside the dialog.
    const cancel = screen.getByTestId("recurrence-cancel");
    const confirm = screen.getByTestId("recurrence-confirm");
    expect(document.activeElement).toBe(cancel);
    confirm.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(titlesIn("future")).toEqual(["Web push spike"]);

    // Escape cancels too.
    dropOn("other", startDrag(SPIKE));
    screen.getByRole("dialog", { name: "Remove the recurrence?" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(dueWrites).toEqual([]);

    // Confirming removes the date and the recurrence.
    dropOn("other", startDrag(SPIKE));
    dialog = screen.getByRole("dialog", { name: "Remove the recurrence?" });
    fireEvent.click(within(dialog).getByText("Remove date and recurrence"));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(titlesIn("other")).toEqual(["Web push spike", "Someday idea"]));
    await waitFor(() => expect(dueWrites).toEqual([{ id: SPIKE.id, body: { day: "none", dropRecurrence: true } }]));
  });

  it("a press on a card action does not start a drag; a press on the card body does", async () => {
    // A group todo, so the card carries the `Add to <project>` button.
    const GROUP = task({ id: "g1", title: "Shared chore", scope: "group", due: due(1) });
    server = [...server, GROUP];
    await renderColumns();
    const card = dragOf(GROUP);

    /** Press on `el` (pointer + mouse, as a browser does), then start the drag on the wrapper. */
    const pressThenDrag = (el: Element) => {
      const dataTransfer = transfer();
      const setData = vi.spyOn(dataTransfer, "setData");
      fireEvent.pointerDown(el);
      fireEvent.mouseDown(el);
      // The browser fires dragstart at the draggable wrapper, never at the pressed button.
      const notCancelled = fireEvent.dragStart(card, { dataTransfer });
      return { setData, notCancelled };
    };

    for (const action of [
      within(card).getByRole("button", { name: "Add to pavilio" }),
      within(card).getByTestId("todo-run"),
      within(card).getByRole("button", { name: "Close task" }),
      within(card).getByTestId("todo-open"),
    ]) {
      const { setData, notCancelled } = pressThenDrag(action);
      expect(notCancelled).toBe(false);
      expect(setData).not.toHaveBeenCalled();
      expectAtRest();
      fireEvent.pointerUp(action);
      fireEvent.mouseUp(action);
    }

    // The title link opts into the card drag (draggable=false): a drag from it moves the card.
    const fromTitle = pressThenDrag(within(card).getByTestId("todo-title-link"));
    expect(fromTitle.setData).toHaveBeenCalledWith("text/plain", GROUP.id);
    fireEvent.dragEnd(card);
    expectAtRest();

    // Control: a press on the card body drags the card as before.
    const { setData, notCancelled } = pressThenDrag(within(card).getByTestId("todo-title"));
    expect(notCancelled).toBe(true);
    expect(setData).toHaveBeenCalledWith("text/plain", GROUP.id);
    expect(screen.getByTestId("todo-columns").dataset.dragging).toBe("true");
    fireEvent.dragEnd(card);
    expectAtRest();
  });

  it("the chosen view is stored", async () => {
    render(
      <MemoryRouter>
        <TodoTab projectName={PROJECT} />
      </MemoryRouter>,
      { wrapper: queryWrapper().wrapper },
    );
    await screen.findByTestId("todo-list");
    expect(readPreference(preferences.todoView)).toBe("list");
    fireEvent.click(screen.getByTestId("todo-view-columns"));
    expect(readPreference(preferences.todoView)).toBe("columns");
    expect(screen.getByTestId("todo-columns")).toBeTruthy();
    expect(screen.getByTestId("todo-view-columns").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("todo-view-list"));
    expect(readPreference(preferences.todoView)).toBe("list");
    expect(screen.getByTestId("todo-list")).toBeTruthy();
    expect(screen.queryByTestId("todo-columns")).toBeNull();
  });
});
