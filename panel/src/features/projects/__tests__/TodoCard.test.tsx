import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { TodoCard, type RunMode, type TodoCardProps } from "../TodoCard";
import { BLOCKED_TEXT } from "../useProjectLauncher";
import type { TodoTask } from "../useTodoList";

const YEAR = new Date().getFullYear();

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

const MARKDOWN = [
  "Merge rules from the 15.12 call.",
  "",
  "- #547 after approval",
  "- #1031 after review by `kilo`",
  "",
  "See [the note](https://example.com/note).",
].join("\n");

type CardAgents = TodoCardProps["agents"];

/** Every mode on a ready default agent, except the ones in `over`. */
function agentsWith(over: Partial<CardAgents> = {}): CardAgents {
  const byDefault = { override: null, summary: "claude, sonnet, medium", blocked: null };
  return { plain: byDefault, goal: byDefault, grill: byDefault, ask: byDefault, ...over };
}

const OPUS = { override: { cli: "claude", model: "opus", effort: "high" }, summary: "claude, opus, high", blocked: null };

function renderCard(over: Partial<TodoCardProps> & { task: TodoTask }) {
  const props: TodoCardProps = {
    projectName: "pavilio",
    agents: agentsWith(),
    launching: false,
    onRun: vi.fn(),
    onEditAgent: vi.fn(),
    onClose: vi.fn(),
    onClearProgress: vi.fn(),
    ...over,
  };
  render(<TodoCard {...props} />);
  return props;
}

/** The classes a control carries with no variant prefix: what it looks like at rest. */
const restClasses = (el: HTMLElement) => el.className.split(/\s+/).filter((c) => c && !c.includes(":"));

/** The menu's items without their pencils, which show no text. */
const itemTexts = (menu: HTMLElement) =>
  within(menu).getAllByRole("menuitem").map((i) => i.textContent).filter(Boolean);

const openMenu = () => {
  fireEvent.click(screen.getByRole("button", { name: "More run options" }));
  return screen.getByRole("menu", { name: "Run" });
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TodoCard", () => {
  it("card renders the whole description as markdown", () => {
    renderCard({ task: task({ id: "t1", title: "Merge PRs", description: MARKDOWN, priority: 1 }) });
    const card = screen.getByTestId("todo-row");
    expect(within(card).getByTestId("todo-prio").style.borderColor).toBe("var(--red)");
    expect(within(card).getByTestId("todo-title").textContent).toBe("Merge PRs");
    const desc = within(card).getByTestId("todo-desc");
    // Paragraphs, list items, inline code and links: the whole text, not its first line.
    expect([...desc.querySelectorAll("p")].map((p) => p.textContent)).toEqual([
      "Merge rules from the 15.12 call.",
      "See the note.",
    ]);
    expect([...desc.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "#547 after approval",
      "#1031 after review by kilo",
    ]);
    expect(desc.querySelector("code")?.textContent).toBe("kilo");
    const link = within(desc).getByRole("link", { name: "the note" });
    expect(link.getAttribute("href")).toBe("https://example.com/note");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(desc.className).not.toContain("truncate");
    // Compact, not the renderer's prose sizes: 13px secondary text, small margins, a code chip
    // without backticks; long words wrap at 390px.
    for (const cls of [
      "[&_.prose]:text-[13px]",
      "[&_.prose]:leading-normal",
      "[&_.prose]:text-(--text-secondary)",
      "[&_p]:my-1",
      "[&_ul]:my-1",
      "[&_code]:before:content-none",
      "[&_code]:after:content-none",
      "[&_code]:bg-(--bg-elevated)",
      "[overflow-wrap:anywhere]",
    ]) {
      expect(desc.classList.contains(cls), cls).toBe(true);
    }
    expect(within(card).getByTestId("todo-title").classList.contains("[overflow-wrap:anywhere]")).toBe(true);
  });

  it("card meta shows due time, recurrence and coloured labels", () => {
    renderCard({
      task: task({
        id: "t1",
        due: { date: `${YEAR}-12-14T15:00:00`, time: "15:00", isOverdue: true, isToday: false },
        labels: [
          { name: "backend", color: "#ff9933" },
          { name: "in-progress", color: "#f2b33d" },
        ],
      }),
    });
    const due = screen.getByTestId("todo-due");
    expect(due.textContent).toBe("Dec 14 15:00");
    expect(due.style.color).toBe("var(--red)");
    const labels = screen.getAllByTestId("todo-label");
    // Mockup: a `◆` in the label's colour before the name.
    expect(labels.map((l) => l.textContent)).toEqual(["◆backend", "◆in-progress"]);
    expect(labels.map((l) => l.querySelector("svg"))).toEqual([null, null]);
    expect(labels.map((l) => l.style.color)).toEqual(["rgb(255, 153, 51)", "rgb(242, 179, 61)"]);
    cleanup();

    renderCard({
      task: task({
        id: "t2",
        due: { date: `${YEAR}-12-16T14:00:00`, time: "14:00", isOverdue: false, isToday: true },
      }),
    });
    expect(screen.getByTestId("todo-due").textContent).toBe("Today 14:00");
    expect(screen.getByTestId("todo-due").style.color).toBe("var(--green)");
    cleanup();

    renderCard({
      task: task({
        id: "t3",
        recurring: true,
        due: { date: `${YEAR}-12-22`, string: "every week", isOverdue: false, isToday: false },
      }),
    });
    expect(screen.getByTestId("todo-due").textContent).toBe("Dec 22 · every week");
    expect(screen.getByTestId("todo-due").style.color).toBe("");
  });

  it("comments toggle is absent when the count is zero", () => {
    renderCard({ task: task({ id: "t1", commentCount: 0 }) });
    expect(screen.queryByTestId("todo-comments-toggle")).toBeNull();
    cleanup();

    renderCard({ task: task({ id: "t2", commentCount: 2 }) });
    expect(screen.getByTestId("todo-comments-toggle").textContent).toBe("💬 2");
  });

  it("card has no Ask button", () => {
    const props = renderCard({ task: task({ id: "t1" }) });
    const actions = screen.getByTestId("todo-actions");
    expect([...actions.children].map((c) => c.textContent)).toEqual(["▶ Run▾", "✕", "↗ Open"]);
    expect(screen.queryByTestId("todo-ask")).toBeNull();

    // Run: the main part runs plain.
    fireEvent.click(screen.getByTestId("todo-run"));
    expect(props.onRun).toHaveBeenLastCalledWith(props.task, "plain");

    // Close is an icon button with a name; Open links to Todoist in a new tab.
    const close = screen.getByRole("button", { name: "Close task" });
    expect(close.textContent).toBe("✕");
    fireEvent.click(close);
    expect(props.onClose).toHaveBeenCalledWith(props.task);
    const open = screen.getByTestId("todo-open");
    expect(open.textContent).toBe("↗ Open");
    expect(open.getAttribute("href")).toBe(props.task.url);
    expect(open.getAttribute("target")).toBe("_blank");
    // The title opens the task in the Todoist app.
    const title = within(screen.getByTestId("todo-title")).getByRole("link", { name: props.task.title });
    expect(title.getAttribute("href")).toBe(`todoist://task?id=${props.task.id}`);
  });

  it("run menu lists Run, Run with /goal, Grill, Ask in order", () => {
    const props = renderCard({ task: task({ id: "t1" }) });
    const runCaret = screen.getByRole("button", { name: "More run options" });
    expect(runCaret.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(runCaret);
    const runMenu = screen.getByRole("menu", { name: "Run" });
    expect(itemTexts(runMenu)).toEqual([
      "▶ RunDefault agent",
      "◎ Run with /goalDefault agent",
      "🔥 GrillDefault agent",
      "💡 AskDefault agent",
    ]);
    fireEvent.click(within(runMenu).getByRole("menuitem", { name: /^◎ Run with \/goal/ }));
    expect(props.onRun).toHaveBeenLastCalledWith(props.task, "goal");
    expect(screen.queryByRole("menu", { name: "Run" })).toBeNull();
    // Each item runs with its own mode.
    for (const [name, mode] of [
      [/^▶ Run/, "plain"],
      [/^🔥 Grill/, "grill"],
      [/^💡 Ask/, "ask"],
    ] as const) {
      fireEvent.click(runCaret);
      fireEvent.click(screen.getByRole("menuitem", { name }));
      expect(props.onRun).toHaveBeenLastCalledWith(props.task, mode);
    }
  });

  it("a group todo shows a group badge and Add to <project>, a project todo neither", () => {
    const onClaim = vi.fn();
    const props = renderCard({
      task: task({ id: "g1", scope: "group", labels: [{ name: "backend" }] }),
      onClaim,
    });
    // The badge sits after the labels, styled as a neutral label chip.
    const meta = screen.getByTestId("todo-group-badge").parentElement!;
    expect([...meta.children].map((c) => c.getAttribute("data-testid"))).toEqual([
      "todo-due",
      "todo-label",
      "todo-group-badge",
    ]);
    const badge = screen.getByTestId("todo-group-badge");
    expect(badge.textContent).toBe("group");
    const neutralLabel = screen.getByTestId("todo-label");
    for (const c of ["rounded-[10px]", "bg-(--bg-elevated)", "border-(--border-default)", "text-(--text-secondary)"]) {
      expect(neutralLabel.className).toContain(c);
      expect(badge.className).toContain(c);
    }

    // Add sits with the actions, before Open, and is neutral at rest like them.
    const add = screen.getByRole("button", { name: "Add to pavilio" });
    expect(add.textContent).toBe("+ Add to pavilio");
    const actions = screen.getByTestId("todo-actions");
    expect([...actions.children].map((c) => c.textContent)).toEqual([
      "▶ Run▾",
      "+ Add to pavilio",
      "✕",
      "↗ Open",
    ]);
    expect(restClasses(add).filter((c) => /(yellow|red|green|accent)/.test(c))).toEqual([]);
    expect(restClasses(add)).toContain("border-(--border-default)");
    expect(restClasses(add)).toContain("text-(--text-secondary)");
    fireEvent.click(add);
    expect(onClaim).toHaveBeenCalledWith(props.task);
    cleanup();

    renderCard({ task: task({ id: "p1", scope: "project" }), onClaim });
    expect(screen.queryByTestId("todo-group-badge")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add to / })).toBeNull();
  });

  it("Add to <project> is disabled while its claim is pending", () => {
    const onClaim = vi.fn();
    const props: TodoCardProps = {
      projectName: "pavilio",
      task: task({ id: "g1", scope: "group" }),
      agents: agentsWith(),
      launching: false,
      onRun: vi.fn(),
      onEditAgent: vi.fn(),
      onClose: vi.fn(),
      onClearProgress: vi.fn(),
      onClaim,
      claimingOf: () => true,
    };
    render(<TodoCard {...props} />);
    const add = screen.getByRole("button", { name: "Add to pavilio" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.click(add);
    expect(onClaim).not.toHaveBeenCalled();
  });

  it("run and close are neutral at rest", () => {
    renderCard({ task: task({ id: "t1" }) });
    const runParts = [screen.getByTestId("todo-run"), screen.getByRole("button", { name: "More run options" })];
    const close = screen.getByRole("button", { name: "Close task" });
    const tinted = /(yellow|red)/;
    for (const el of [...runParts, close]) {
      // At rest: the neutral border and text, no tint.
      expect(restClasses(el).filter((c) => tinted.test(c))).toEqual([]);
      expect(restClasses(el)).toContain("border-(--border-default)");
    }
    // The tint comes only on hover or keyboard focus (of either half, for the split).
    for (const el of runParts) {
      expect(el.className).toContain("group-hover:text-(--yellow)");
      expect(el.className).toContain("group-has-[:focus-visible]:text-(--yellow)");
      expect(el.parentElement!.className).toContain("group");
    }
    expect(close.className).toContain("hover:text-(--red)");
    expect(close.className).toContain("focus-visible:text-(--red)");
  });

  it("running run menu lists Run again, Grill, Ask, Clear in progress", () => {
    const onShowRunning = vi.fn(() => true);
    const props = renderCard({
      task: task({ id: "t1", labels: [{ name: "in-progress", color: "#f2b33d" }] }),
      runningOf: () => true,
      onShowRunning,
    });
    const run = screen.getByTestId("todo-run");
    expect(run.textContent).toBe("Running");
    const spinner = within(run).getByTestId("todo-run-spinner");
    expect(spinner.className).toContain("animate-spin");
    expect(spinner.className).toContain("motion-reduce:animate-none");
    expect(spinner.className).toContain("border-t-(--yellow)");
    // The in-progress label stays among the labels.
    expect(screen.getAllByTestId("todo-label").map((l) => l.textContent)).toEqual(["◆in-progress"]);

    // The main part focuses the terminal and starts nothing.
    fireEvent.click(run);
    expect(onShowRunning).toHaveBeenCalledWith(props.task);
    expect(props.onRun).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "More run options" }));
    const menu = screen.getByRole("menu", { name: "Run" });
    expect(itemTexts(menu)).toEqual([
      "Run againDefault agent",
      "🔥 GrillDefault agent",
      "💡 AskDefault agent",
      "Clear in progress",
    ]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Clear in progress" }));
    expect(props.onClearProgress).toHaveBeenCalledWith(props.task);

    fireEvent.click(screen.getByRole("button", { name: "More run options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Run again/ }));
    expect(props.onRun).toHaveBeenLastCalledWith(props.task, "plain");
  });

  it("a labelled todo without a live terminal shows a plain Run with Clear in progress", () => {
    const props = renderCard({
      task: task({ id: "t1", labels: [{ name: "in-progress", color: "#f2b33d" }] }),
      runningOf: () => false,
    });
    const run = screen.getByTestId("todo-run");
    expect(run.textContent).toBe("▶ Run");
    expect(within(run).queryByTestId("todo-run-spinner")).toBeNull();
    expect(run.getAttribute("title")).toBeNull();
    // The label still says it is in progress.
    expect(screen.getAllByTestId("todo-label").map((l) => l.textContent)).toEqual(["◆in-progress"]);

    fireEvent.click(run);
    expect(props.onRun).toHaveBeenLastCalledWith(props.task, "plain");

    fireEvent.click(screen.getByRole("button", { name: "More run options" }));
    const menu = screen.getByRole("menu", { name: "Run" });
    expect(itemTexts(menu)).toEqual([
      "▶ RunDefault agent",
      "◎ Run with /goalDefault agent",
      "🔥 GrillDefault agent",
      "💡 AskDefault agent",
      "Clear in progress",
    ]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Clear in progress" }));
    expect(props.onClearProgress).toHaveBeenCalledWith(props.task);
  });

  it("a live linked terminal spins Run even without the label", () => {
    renderCard({ task: task({ id: "t1" }), runningOf: () => true, onShowRunning: () => true });
    const run = screen.getByTestId("todo-run");
    expect(run.textContent).toBe("Running");
    expect(within(run).getByTestId("todo-run-spinner")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "More run options" }));
    const menu = screen.getByRole("menu", { name: "Run" });
    // Nothing to clear without the label.
    expect(itemTexts(menu)).toEqual([
      "Run againDefault agent",
      "🔥 GrillDefault agent",
      "💡 AskDefault agent",
    ]);
  });

  it("each item shows its agent and a pencil", () => {
    const props = renderCard({ task: task({ id: "t1" }), agents: agentsWith({ grill: OPUS }) });
    openMenu();
    for (const [mode, name, line] of [
      ["plain", "Run", "Default agent"],
      ["goal", "Run with /goal", "Default agent"],
      ["grill", "Grill", "claude, opus, high"],
      ["ask", "Ask", "Default agent"],
    ] as const) {
      const agent = within(screen.getByTestId(`todo-run-item-${mode}`)).getByText(line);
      // Only the button's own agent is accented.
      expect(agent.classList.contains("text-(--accent)"), mode).toBe(mode === "grill");
      const pencil = screen.getByRole("menuitem", { name: `Edit ${name}'s agent` });
      expect(screen.getByTestId(`todo-run-item-${mode}`).nextElementSibling).toBe(pencil);
    }
    // What Grill and Ask do stays on the name as a tooltip.
    expect(screen.getByText("🔥 Grill").getAttribute("title")).toBe("design first");
    expect(screen.getByText("💡 Ask").getAttribute("title")).toBe("explain, change nothing");

    fireEvent.click(screen.getByRole("menuitem", { name: "Edit Grill's agent" }));
    expect(props.onEditAgent).toHaveBeenCalledWith(props.task, "grill");
    expect(props.onRun).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu", { name: "Run" })).toBeNull();
  });

  it("Run again edits Run's agent", () => {
    const props = renderCard({
      task: task({ id: "t1", labels: [{ name: "in-progress" }] }),
      agents: agentsWith({ plain: OPUS }),
      runningOf: () => true,
    });
    const menu = openMenu();
    expect(itemTexts(menu)[0]).toBe("Run againclaude, opus, high");
    // Clear in progress starts no agent: no agent line, no pencil.
    expect(screen.queryByTestId("todo-run-edit-clear")).toBeNull();
    fireEvent.click(screen.getByTestId("todo-run-edit-again"));
    expect(props.onEditAgent).toHaveBeenCalledWith(props.task, "plain");
  });

  it("a blocked item leaves the others enabled", () => {
    const REASON = "codex is not in the launcher list";
    const blocked = { override: { cli: "codex" }, summary: "codex", blocked: REASON };
    const props = renderCard({ task: task({ id: "t1" }), agents: agentsWith({ grill: blocked }) });
    const main = screen.getByTestId("todo-run") as HTMLButtonElement;
    expect(main.disabled).toBe(false);
    openMenu();
    const item = (mode: RunMode) => screen.getByTestId(`todo-run-item-${mode}`);
    expect(item("grill").getAttribute("aria-disabled")).toBe("true");
    expect(item("grill").getAttribute("title")).toBe(REASON);
    // No tooltip of the name's own over the reason.
    expect(screen.getByText("🔥 Grill").getAttribute("title")).toBeNull();
    for (const mode of ["plain", "goal", "ask"] as const) expect(item(mode).getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(item("grill"));
    expect(props.onRun).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("todo-run-edit-grill"));
    expect(props.onEditAgent).toHaveBeenCalledWith(props.task, "grill");
    cleanup();

    // Run's own agent blocks the main part, not the caret or Ask.
    const run = renderCard({ task: task({ id: "t1" }), agents: agentsWith({ plain: { ...blocked, blocked: BLOCKED_TEXT } }) });
    const runMain = screen.getByTestId("todo-run") as HTMLButtonElement;
    expect(runMain.disabled).toBe(true);
    expect(runMain.getAttribute("title")).toBe(BLOCKED_TEXT);
    openMenu();
    expect(item("plain").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(item("ask"));
    expect(run.onRun).toHaveBeenCalledWith(run.task, "ask");
  });

  it("a spinning Run shows its terminal even when Run's agent is blocked", () => {
    const onShowRunning = vi.fn(() => true);
    renderCard({
      task: task({ id: "t1" }),
      agents: agentsWith({ plain: { ...OPUS, blocked: BLOCKED_TEXT } }),
      runningOf: () => true,
      onShowRunning,
    });
    // It starts nothing, so it needs no agent; only Run again does.
    fireEvent.click(screen.getByTestId("todo-run"));
    expect(onShowRunning).toHaveBeenCalled();
    openMenu();
    expect(screen.getByTestId("todo-run-item-again").getAttribute("aria-disabled")).toBe("true");
  });

  it("a pending launch disables both run parts", () => {
    renderCard({ task: task({ id: "t1" }), launching: true });
    expect((screen.getByTestId("todo-run") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "More run options" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
