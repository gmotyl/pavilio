/** The Run menu of real todo cards, in real Chromium: it stays inside the page wherever its card sits. */
import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { box, overflowsX, renderAtWidth } from "../../../test/layoutHarness";
import { localISODate } from "../../time/dateLocal";
import { SplitButton } from "../SplitButton";
import { TodoCard, type TodoCardProps } from "../TodoCard";
import { TodoColumns } from "../TodoColumns";
import type { TodoTask } from "../useTodoList";

const day = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return localISODate(d);
};

const task = (id: string, days?: number): TodoTask => ({
  id,
  title: `Task ${id}`,
  description: "",
  recurring: false,
  priority: 4,
  commentCount: 0,
  section: "workspace",
  labels: [],
  url: `https://app.todoist.com/app/task/${id}`,
  scope: "project",
  ...(days === undefined ? {} : { due: { date: day(days), isOverdue: days < 0, isToday: days === 0 } }),
});

/** One todo per column, left to right. */
const TASKS = [task("overdue", -1), task("today", 0), task("tomorrow", 1), task("future", 9), task("other")];

const agent = {
  override: { cli: "opencode", model: "openai/gpt-6.1-sol" },
  summary: "opencode, openai/gpt-6.1-sol",
  blocked: null,
};
const card: Omit<TodoCardProps, "task" | "projectName"> = {
  agents: { plain: agent, goal: agent, grill: { ...agent, blocked: "opencode is not in the launcher list" }, ask: agent },
  launching: false,
  onRun: () => {},
  onEditAgent: () => {},
  onClose: () => {},
  onClearProgress: () => {},
};

/** The page's scroller beside a sidebar of `sidebar` px, holding the todos in `view`. */
async function renderTodos(view: "list" | "columns", viewport: number, sidebar: number) {
  const { wrapper: Wrapper } = queryWrapper();
  await renderAtWidth(
    <Wrapper>
      <div data-testid="scroller" className="overflow-auto p-4" style={{ marginLeft: sidebar, height: 880 }}>
        {view === "columns" ? (
          <TodoColumns projectName="acme" tasks={TASKS} card={card} />
        ) : (
          <TodoCard {...card} projectName="acme" task={TASKS[0]!} />
        )}
      </div>
    </Wrapper>,
    { viewport },
  );
  return screen.getByTestId("scroller");
}

describe("SplitButton menu", () => {
  it.each([
    ["columns", 1280, 260],
    ["columns", 1280, 0],
    ["columns", 768, 260],
    ["columns", 390, 0],
    ["columns", 320, 0],
    ["list", 390, 0],
    ["list", 320, 0],
  ] as const)("stays inside the page from every card: %s at %ipx, sidebar %ipx", async (view, viewport, sidebar) => {
    const scroller = await renderTodos(view, viewport, sidebar);
    const before = scroller.scrollWidth;
    const left = box(scroller).left;
    for (const row of screen.getAllByTestId("todo-row")) {
      fireEvent.click(within(row).getByTestId("todo-run-caret"));
      const menu = screen.getByRole("menu");
      expect(box(menu).left).toBeGreaterThanOrEqual(left);
      expect(box(menu).right).toBeLessThanOrEqual(left + scroller.clientWidth);
      expect(box(screen.getByTestId("todo-run-edit-ask")).right).toBeLessThanOrEqual(box(menu).right);
      expect(scroller.scrollWidth).toBe(before);
      fireEvent.keyDown(menu, { key: "Escape" });
    }
    expect(overflowsX(scroller)).toBe(false);
  });

  it("opens at the button's left edge where it fits", async () => {
    await renderTodos("columns", 1280, 260);
    const row = screen.getAllByTestId("todo-row")[0]!;
    fireEvent.click(within(row).getByTestId("todo-run-caret"));
    expect(box(screen.getByRole("menu")).left).toBeCloseTo(box(within(row).getByTestId("todo-run")).left, 0);
  });

  it("without pencils it stays at the button's left edge, 170px wide", async () => {
    await renderAtWidth(
      <div style={{ marginLeft: 250 }}>
        <SplitButton
          testId="split"
          main="Main"
          caretLabel="More"
          menuLabel="Options"
          items={[{ key: "a", label: "A", onSelect: () => {} }]}
          partClass=""
        />
      </div>,
      { viewport: 390 },
    );
    fireEvent.click(screen.getByTestId("split-caret"));
    const menu = box(screen.getByRole("menu"));
    expect(menu.left).toBe(box(screen.getByTestId("split")).left);
    expect(menu.width).toBe(170);
  });

  it("a blocked item gets no hover background", async () => {
    await renderTodos("list", 390, 0);
    fireEvent.click(screen.getByTestId("todo-run-caret"));
    const background = (el: Element) => getComputedStyle(el).backgroundColor;
    const none = "rgba(0, 0, 0, 0)";
    // Focus has a background of its own, so it rests on an item that is not measured.
    screen.getByTestId("todo-run-item-plain").focus();
    await page.getByTestId("todo-run-item-ask").hover();
    expect(background(screen.getByTestId("todo-run-item-ask"))).not.toBe(none);
    const blocked = screen.getByTestId("todo-run-item-grill");
    await page.getByTestId("todo-run-item-grill").hover({ force: true });
    expect(blocked.matches(":hover")).toBe(true);
    expect(background(blocked)).toBe(none);
    expect(getComputedStyle(blocked).cursor).toBe("default");
  });
});
