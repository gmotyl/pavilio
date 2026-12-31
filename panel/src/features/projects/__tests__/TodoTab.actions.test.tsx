import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLayoutEffect, type ReactElement } from "react";
import { act, cleanup, fireEvent, render as renderUi, screen, waitFor, within } from "@testing-library/react";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { MemoryRouter } from "react-router-dom";
import type { TerminalLauncher } from "../../../preferences/declarations";
import { TodoTab } from "../TodoTab";
import { plainRunLine, taskRunLine, todoAskObjective, todoGrillObjective, todoRunObjective } from "../runPrompt";
import { preferences } from "../../../preferences/declarations";
import { __resetPreferenceStoreForTests, readPreference, writePreference } from "../../../preferences/store";
import { __resetSessionStoreForTests, refreshSessions } from "../../terminal/sessionStore";
import type { SessionMeta } from "../../terminal/useTerminalSessions";
import { BLOCKED_TEXT } from "../useProjectLauncher";
import { useTodoCount, type TodoListResponse, type TodoTask } from "../useTodoList";
import { useProjectTabs } from "../useProjectTabs";
import { ProjectTabsBar } from "../ProjectTabs";

const launch = vi.fn(async (_line: string, _opts?: unknown) => {});
const show = vi.fn((_project: string, _sessionId: string) => {});
const launchProjects: string[] = [];
vi.mock("../useLaunchRun", () => ({
  useLaunchRun: (project: string) => {
    launchProjects.push(project);
    return launch;
  },
  useShowTerminal: () => show,
}));

/** Every render gets a fresh query cache, as the panel's one cache would hold. */
const render = (ui: ReactElement) => renderUi(ui, { wrapper: queryWrapper().wrapper });

const PROJECT = "pavilio";

const READY: TerminalLauncher = { name: "mine", command: "tool", runLoop: "/goal {prompt}", promptFlag: "" };
const WHOLE_LINE: TerminalLauncher = { name: "mine", command: "claude", runLoop: 'claude "/goal {prompt}"' };

/** For the agent tests: arguments are added only to a CLI the panel knows. */
const CLAUDE: TerminalLauncher = { name: "claude", command: "claude", runLoop: "/goal {prompt}" };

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

const ROTATE = task({
  id: "t1",
  title: "Rotate the Todoist key",
  description: "Check the public repo.\nSecond line.",
  commentCount: 2,
});
const ARCHIVE = task({ id: "t2", title: "Archive pareto-06" });
const SPIKE = task({ id: "t3", title: "Web push spike" });

function ok(tasks: TodoTask[]): TodoListResponse {
  return {
    status: "ok",
    writeSection: "workspace",
    sectionUrl: "https://app.todoist.com/app/project/p1",
    sections: ["workspace"],
    tasks,
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type Handler = (init?: RequestInit) => Response | Promise<Response>;
let routes: Record<string, Handler>;
let fetchMock: ReturnType<typeof vi.fn>;

let liveSessions: SessionMeta[];

beforeEach(() => {
  localStorage.clear();
  __resetPreferenceStoreForTests();
  __resetSessionStoreForTests();
  writePreference(preferences.terminalLaunchers, [READY]);
  liveSessions = [];
  routes = {
    [`GET /api/todo/${PROJECT}`]: () => json(ok([ROTATE, ARCHIVE, SPIKE])),
    "GET /api/terminal/sessions": () => json(liveSessions),
    [`POST /api/todo/${PROJECT}/tasks/t1/progress`]: () => new Response(null, { status: 204 }),
  };
  fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input)}`;
    const handler = routes[key];
    return handler ? handler(init) : json({ error: `unexpected ${key}` }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("alert", vi.fn());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  __resetSessionStoreForTests();
  __resetPreferenceStoreForTests();
  localStorage.clear();
  launch.mockClear();
  show.mockClear();
  launchProjects.length = 0;
});

const titles = () => screen.getAllByTestId("todo-row").map((r) => within(r).getByTestId("todo-title").textContent);
const row = (title: string) =>
  screen.getAllByTestId("todo-row").find((r) => within(r).getByTestId("todo-title").textContent === title)!;
const calls = (key: string) =>
  fetchMock.mock.calls.filter(([url, init]) => `${(init as RequestInit | undefined)?.method ?? "GET"} ${url}` === key);

describe("TodoTab actions", () => {
  it("Run launches the objective with the project's launcher", async () => {
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    const run = within(row(ROTATE.title)).getByTestId("todo-run") as HTMLButtonElement;
    expect(run.disabled).toBe(false);
    fireEvent.click(run);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    expect(launch.mock.calls[0]![0]).toBe(plainRunLine(READY, todoRunObjective(PROJECT, ROTATE, "en")));
    expect(launchProjects.every((p) => p === PROJECT)).toBe(true);
  });

  it("Run starts one launch at a time: every Run is disabled while one is pending", async () => {
    let settle!: () => void;
    launch.mockImplementationOnce(() => new Promise<void>((r) => (settle = r)));
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    const runOf = (title: string) => within(row(title)).getByTestId("todo-run") as HTMLButtonElement;

    fireEvent.click(runOf(ROTATE.title));
    fireEvent.click(runOf(ROTATE.title));
    fireEvent.click(runOf(SPIKE.title));
    expect(launch).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(runOf(ROTATE.title).disabled).toBe(true));
    expect(runOf(SPIKE.title).disabled).toBe(true);

    settle();
    await waitFor(() => expect(runOf(ROTATE.title).disabled).toBe(false));
    expect(runOf(SPIKE.title).disabled).toBe(false);
    fireEvent.click(runOf(SPIKE.title));
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
  });

  it("Run is disabled when the launcher is not ready", async () => {
    writePreference(preferences.terminalLaunchers, [WHOLE_LINE]);
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    const run = within(row(ROTATE.title)).getByTestId("todo-run") as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    expect(run.getAttribute("title")).toBe(BLOCKED_TEXT);
    fireEvent.click(run);
    expect(launch).not.toHaveBeenCalled();
  });

  it("Close removes the row and restores it on failure", async () => {
    let settle!: (r: Response) => void;
    routes[`POST /api/todo/${PROJECT}/tasks/t2/close`] = () => new Promise<Response>((r) => (settle = r));
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");

    fireEvent.click(within(row(ARCHIVE.title)).getByTestId("todo-close"));
    // Gone before the server answers (the cache notifies on the next tick).
    await waitFor(() => expect(titles()).toEqual([ROTATE.title, SPIKE.title]));
    expect(calls(`POST /api/todo/${PROJECT}/tasks/t2/close`)).toHaveLength(1);

    settle(json({ error: "Todoist is down" }, 502));
    // Back in its place, with the reason.
    await waitFor(() => expect(titles()).toEqual([ROTATE.title, ARCHIVE.title, SPIKE.title]));
    expect(globalThis.alert).toHaveBeenCalledWith(expect.stringContaining("Todoist is down"));

    // A close that succeeds keeps the row gone; the server stops listing it, and the settle-time
    // refetch reads that.
    routes[`POST /api/todo/${PROJECT}/tasks/t2/close`] = () => {
      routes[`GET /api/todo/${PROJECT}`] = () => json(ok([ROTATE, SPIKE]));
      return new Response(null, { status: 204 });
    };
    fireEvent.click(within(row(ARCHIVE.title)).getByTestId("todo-close"));
    await waitFor(() => expect(calls(`POST /api/todo/${PROJECT}/tasks/t2/close`)).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 0));
    expect(titles()).toEqual([ROTATE.title, SPIKE.title]);
    expect(globalThis.alert).toHaveBeenCalledTimes(1);
  });

  it("Close lowers the tab count and a failed close restores it", async () => {
    function TabsWithTodo() {
      const todoCount = useTodoCount(PROJECT);
      const { tabs } = useProjectTabs({ projectName: PROJECT, section: "todo", hasRepos: false, todoCount });
      return <ProjectTabsBar tabs={tabs} onToggleSearch={() => {}} />;
    }
    let settle!: (r: Response) => void;
    routes[`POST /api/todo/${PROJECT}/tasks/t2/close`] = () => new Promise<Response>((r) => (settle = r));
    render(
      <MemoryRouter>
        <TabsWithTodo />
        <TodoTab projectName={PROJECT} />
      </MemoryRouter>,
    );
    await screen.findAllByTestId("todo-row");
    const count = () => {
      const link = screen.getByTestId("project-tabs-bar").querySelector(`a[href="/project/${PROJECT}/todo"]`)!;
      return within(link as HTMLElement).queryByTestId("tab-count")?.textContent;
    };
    await waitFor(() => expect(count()).toBe("3"));

    fireEvent.click(within(row(ARCHIVE.title)).getByTestId("todo-close"));
    await waitFor(() => expect(count()).toBe("2"));

    settle(json({ error: "Todoist is down" }, 502));
    await waitFor(() => expect(count()).toBe("3"));
    expect(titles()).toHaveLength(3);
  });

  it("Add to <project> claims a group todo and the refetch shows it as the project's own", async () => {
    const SHARED = task({ id: "g1", title: "Shared D", scope: "group" });
    routes[`GET /api/todo/${PROJECT}`] = () => json(ok([ROTATE, SHARED]));
    let settle!: (r: Response) => void;
    routes[`POST /api/todo/${PROJECT}/tasks/g1/claim`] = () => new Promise<Response>((r) => (settle = r));
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    expect(within(row(ROTATE.title)).queryByRole("button", { name: `Add to ${PROJECT}` })).toBeNull();
    expect(within(row(SHARED.title)).getByTestId("todo-group-badge").textContent).toBe("group");

    const add = within(row(SHARED.title)).getByRole("button", { name: `Add to ${PROJECT}` }) as HTMLButtonElement;
    fireEvent.click(add);
    await waitFor(() => expect(add.disabled).toBe(true));
    expect(calls(`POST /api/todo/${PROJECT}/tasks/g1/claim`)).toHaveLength(1);
    const listReads = calls(`GET /api/todo/${PROJECT}`).length;

    // The server now lists it as pavilio's own todo.
    routes[`GET /api/todo/${PROJECT}`] = () => json(ok([ROTATE, { ...SHARED, scope: "project" }]));
    settle(new Response(null, { status: 204 }));
    await waitFor(() => expect(within(row(SHARED.title)).queryByTestId("todo-group-badge")).toBeNull());
    expect(calls(`GET /api/todo/${PROJECT}`).length).toBeGreaterThan(listReads);
    expect(within(row(SHARED.title)).queryByRole("button", { name: `Add to ${PROJECT}` })).toBeNull();
    expect(globalThis.alert).not.toHaveBeenCalled();
  });

  it("a refused claim alerts the reason and leaves the row unchanged", async () => {
    const SHARED = task({ id: "g1", title: "Shared D", scope: "group" });
    routes[`GET /api/todo/${PROJECT}`] = () => json(ok([ROTATE, SHARED]));
    routes[`POST /api/todo/${PROJECT}/tasks/g1/claim`] = () => json({ error: "Todoist is down" }, 502);
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");

    fireEvent.click(within(row(SHARED.title)).getByRole("button", { name: `Add to ${PROJECT}` }));
    await waitFor(() =>
      expect(globalThis.alert).toHaveBeenCalledWith(expect.stringContaining("Todoist is down")),
    );
    expect(globalThis.alert).toHaveBeenCalledWith(expect.stringContaining(`"Shared D"`));
    expect(titles()).toEqual([ROTATE.title, SHARED.title]);
    expect(within(row(SHARED.title)).getByTestId("todo-group-badge")).toBeTruthy();
    const add = within(row(SHARED.title)).getByRole("button", { name: `Add to ${PROJECT}` }) as HTMLButtonElement;
    await waitFor(() => expect(add.disabled).toBe(false));
  });

  it("the tab count includes group todos", async () => {
    function TabsWithTodo() {
      const todoCount = useTodoCount(PROJECT);
      const { tabs } = useProjectTabs({ projectName: PROJECT, section: "todo", hasRepos: false, todoCount });
      return <ProjectTabsBar tabs={tabs} onToggleSearch={() => {}} />;
    }
    routes[`GET /api/todo/${PROJECT}`] = () =>
      json(ok([ROTATE, task({ id: "g1", title: "Shared D", scope: "group" }), task({ id: "g2", scope: "group" })]));
    render(
      <MemoryRouter>
        <TabsWithTodo />
        <TodoTab projectName={PROJECT} />
      </MemoryRouter>,
    );
    await screen.findAllByTestId("todo-row");
    const link = screen.getByTestId("project-tabs-bar").querySelector(`a[href="/project/${PROJECT}/todo"]`)!;
    await waitFor(() => expect(within(link as HTMLElement).queryByTestId("tab-count")?.textContent).toBe("3"));
  });

  it("a failed launch shows the run error line", async () => {
    launch.mockImplementationOnce(async () => {
      throw new Error("no free terminal");
    });
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    expect(screen.queryByTestId("todo-run-error")).toBeNull();

    fireEvent.click(within(row(ROTATE.title)).getByTestId("todo-run"));
    const line = await screen.findByTestId("todo-run-error");
    expect(line.textContent).toBe("Could not start the run: no free terminal");
    expect(line.getAttribute("role")).toBe("alert");
  });

  it("a close pending on one project that fails after a switch does not land in the next project's list", async () => {
    // Fresh project names: the tab count store is module-wide.
    const A = "switch-close-a";
    const B = "switch-close-b";
    let settle!: (r: Response) => void;
    routes[`GET /api/todo/${A}`] = () => json(ok([ROTATE, ARCHIVE]));
    routes[`GET /api/todo/${B}`] = () => json(ok([SPIKE]));
    routes[`POST /api/todo/${A}/tasks/t2/close`] = () => new Promise<Response>((r) => (settle = r));
    const { rerender } = render(<TodoTab projectName={A} />);
    await screen.findAllByTestId("todo-row");

    fireEvent.click(within(row(ARCHIVE.title)).getByTestId("todo-close"));
    await waitFor(() => expect(calls(`POST /api/todo/${A}/tasks/t2/close`)).toHaveLength(1));

    rerender(<TodoTab projectName={B} />);
    await waitFor(() => expect(titles()).toEqual([SPIKE.title]));

    settle(json({ error: "Todoist is down" }, 502));
    await waitFor(() => expect(globalThis.alert).toHaveBeenCalledWith(expect.stringContaining("Todoist is down")));
    await new Promise((r) => setTimeout(r, 0));
    expect(titles()).toEqual([SPIKE.title]);
  });

  it("a close pending across a switch away and back still removes the row and lowers the count", async () => {
    const A = "switch-back-a";
    const B = "switch-back-b";
    function TabsWithTodo({ project }: { project: string }) {
      const todoCount = useTodoCount(project);
      const { tabs } = useProjectTabs({ projectName: project, section: "todo", hasRepos: false, todoCount });
      return <ProjectTabsBar tabs={tabs} onToggleSearch={() => {}} />;
    }
    function View({ project }: { project: string }) {
      return (
        <MemoryRouter>
          <TabsWithTodo project={project} />
          <TodoTab projectName={project} />
        </MemoryRouter>
      );
    }
    let settle!: (r: Response) => void;
    // Todoist still lists the task until the close goes through.
    routes[`GET /api/todo/${A}`] = () => json(ok([ROTATE, ARCHIVE, SPIKE]));
    routes[`GET /api/todo/${B}`] = () => json(ok([SPIKE]));
    routes[`POST /api/todo/${A}/tasks/t2/close`] = () => new Promise<Response>((r) => (settle = r));
    const countOf = (project: string) => {
      const link = screen.getByTestId("project-tabs-bar").querySelector(`a[href="/project/${project}/todo"]`)!;
      return within(link as HTMLElement).queryByTestId("tab-count")?.textContent;
    };
    const { rerender } = render(<View project={A} />);
    await waitFor(() => expect(countOf(A)).toBe("3"));

    fireEvent.click(within(row(ARCHIVE.title)).getByTestId("todo-close"));
    await waitFor(() => expect(calls(`POST /api/todo/${A}/tasks/t2/close`)).toHaveLength(1));

    rerender(<View project={B} />);
    await waitFor(() => expect(titles()).toEqual([SPIKE.title]));

    // Back on A: its new GET still carries the task while the close is pending.
    rerender(<View project={A} />);
    await waitFor(() => expect(calls(`GET /api/todo/${A}`)).toHaveLength(2));
    await screen.findAllByTestId("todo-row");
    // The close is still in flight, so the row stays hidden and the count leaves it out.
    await new Promise((r) => setTimeout(r, 0));
    expect(titles()).toEqual([ROTATE.title, SPIKE.title]);
    expect(countOf(A)).toBe("2");

    // The close goes through: from now on Todoist no longer lists the task.
    routes[`GET /api/todo/${A}`] = () => json(ok([ROTATE, SPIKE]));
    settle(new Response(null, { status: 204 }));
    await waitFor(() => expect(titles()).toEqual([ROTATE.title, SPIKE.title]));
    await waitFor(() => expect(countOf(A)).toBe("2"));
    expect(globalThis.alert).not.toHaveBeenCalled();
  });

  it("after a project switch the tab never shows the previous project's count", async () => {
    const A = "switch-count-a";
    const B = "switch-count-b";
    function TabsWithTodo({ project }: { project: string }) {
      const todoCount = useTodoCount(project);
      const { tabs } = useProjectTabs({ projectName: project, section: "todo", hasRepos: false, todoCount });
      return <ProjectTabsBar tabs={tabs} onToggleSearch={() => {}} />;
    }
    function View({ project }: { project: string }) {
      return (
        <MemoryRouter>
          <TabsWithTodo project={project} />
          <TodoTab projectName={project} />
        </MemoryRouter>
      );
    }
    let answerB!: (r: Response) => void;
    routes[`GET /api/todo/${A}`] = () => json(ok([ROTATE, ARCHIVE, SPIKE]));
    routes[`GET /api/todo/${B}`] = () => new Promise<Response>((r) => (answerB = r));
    const countOf = (project: string) => {
      const link = screen.getByTestId("project-tabs-bar").querySelector(`a[href="/project/${project}/todo"]`)!;
      return within(link as HTMLElement).queryByTestId("tab-count")?.textContent;
    };
    const { rerender } = render(<View project={A} />);
    await waitFor(() => expect(countOf(A)).toBe("3"));

    rerender(<View project={B} />);
    // B's list is still loading: no count yet, and never A's.
    expect(countOf(B)).toBeUndefined();
    await waitFor(() => expect(calls(`GET /api/todo/${B}`)).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(countOf(B)).toBeUndefined();

    answerB(json(ok([SPIKE])));
    await waitFor(() => expect(countOf(B)).toBe("1"));
  });

  it("a refresh that started before a close succeeded does not bring the closed row back", async () => {
    const P = "stale-refresh";
    function TabsWithTodo() {
      const todoCount = useTodoCount(P);
      const { tabs } = useProjectTabs({ projectName: P, section: "todo", hasRepos: false, todoCount });
      return <ProjectTabsBar tabs={tabs} onToggleSearch={() => {}} />;
    }
    // Each GET after the first waits for the test to answer it, in order.
    const answers: Array<(r: Response) => void> = [];
    let gets = 0;
    routes[`GET /api/todo/${P}`] = () => {
      gets += 1;
      if (gets === 1) return json(ok([ROTATE, ARCHIVE, SPIKE]));
      return new Promise<Response>((r) => answers.push(r));
    };
    routes[`POST /api/todo/${P}/tasks/t2/close`] = () => new Response(null, { status: 204 });
    render(
      <MemoryRouter>
        <TabsWithTodo />
        <TodoTab projectName={P} />
      </MemoryRouter>,
    );
    await screen.findAllByTestId("todo-row");
    const count = () => {
      const link = screen.getByTestId("project-tabs-bar").querySelector(`a[href="/project/${P}/todo"]`)!;
      return within(link as HTMLElement).queryByTestId("tab-count")?.textContent;
    };
    await waitFor(() => expect(count()).toBe("3"));

    // The refresh goes out first and stays in flight.
    fireEvent.click(screen.getByTestId("todo-refresh"));
    await waitFor(() => expect(gets).toBe(2));

    // The close succeeds while it is in flight.
    fireEvent.click(within(row(ARCHIVE.title)).getByTestId("todo-close"));
    await waitFor(() => expect(calls(`POST /api/todo/${P}/tasks/t2/close`)).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(count()).toBe("2");

    // The stale refresh answers with the task it read before the close; the refetch the close
    // settled with reads the list without it.
    answers[0]!(json(ok([ROTATE, ARCHIVE, SPIKE])));
    await waitFor(() => expect(gets).toBe(3));
    await new Promise((r) => setTimeout(r, 0));
    expect(titles()).toEqual([ROTATE.title, SPIKE.title]);
    answers[1]!(json(ok([ROTATE, SPIKE])));
    await waitFor(() => expect((screen.getByTestId("todo-refresh") as HTMLButtonElement).disabled).toBe(false));
    expect(titles()).toEqual([ROTATE.title, SPIKE.title]);
    expect(count()).toBe("2");
  });

  it("the first render after a project switch shows none of the previous project's rows", async () => {
    const A = "first-render-a";
    const B = "first-render-b";
    routes[`GET /api/todo/${A}`] = () => json(ok([ROTATE, ARCHIVE]));
    routes[`GET /api/todo/${B}`] = () => new Promise<Response>(() => {});
    // Runs in the commit, before passive effects: it sees exactly what the first render put on screen.
    const seen: Array<{ project: string; rows: number; runs: number }> = [];
    function Probe({ project }: { project: string }) {
      useLayoutEffect(() => {
        seen.push({
          project,
          rows: screen.queryAllByTestId("todo-row").length,
          runs: screen.queryAllByTestId("todo-run").length,
        });
      });
      return null;
    }
    function View({ project }: { project: string }) {
      return (
        <>
          <TodoTab projectName={project} />
          <Probe project={project} />
        </>
      );
    }
    const { rerender } = render(<View project={A} />);
    await screen.findAllByTestId("todo-row");

    rerender(<View project={B} />);
    const onB = seen.filter((s) => s.project === B);
    expect(onB.length).toBeGreaterThan(0);
    expect(onB.every((s) => s.rows === 0 && s.runs === 0)).toBe(true);
  });

  it("Open links to the task in a new tab", async () => {
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    const open = within(row(ROTATE.title)).getByTestId("todo-open");
    expect(open.tagName).toBe("A");
    expect(open.getAttribute("href")).toBe(ROTATE.url);
    expect(open.getAttribute("target")).toBe("_blank");
    expect(open.getAttribute("rel")).toBe("noopener");
  });

  it("comment toggle loads once and collapses", async () => {
    routes[`GET /api/todo/${PROJECT}/tasks/t1/comments`] = () =>
      json([
        { author: "Greg", postedAt: "2026-12-14T09:30:00Z", content: "The key is also in opencode.json" },
        { postedAt: "2026-12-15T10:00:00Z", content: "Rotated already?" },
      ]);
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");

    const toggle = within(row(ROTATE.title)).getByTestId("todo-comments-toggle");
    expect(toggle.textContent).toBe("💬 2");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(within(row(ROTATE.title)).queryByTestId("todo-comments")).toBeNull();

    fireEvent.click(toggle);
    const list = await within(row(ROTATE.title)).findByTestId("todo-comments");
    await waitFor(() => expect(within(list).getAllByTestId("todo-comment")).toHaveLength(2));
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const [first, second] = within(list).getAllByTestId("todo-comment");
    expect(within(first!).getByTestId("todo-comment-author").textContent).toBe("Greg");
    expect(within(first!).getByTestId("todo-comment-time").getAttribute("dateTime")).toBe("2026-12-14T09:30:00Z");
    expect(within(first!).getByTestId("todo-comment-content").textContent).toBe("The key is also in opencode.json");
    // No author: omitted, not "undefined" or a placeholder.
    expect(within(second!).queryByTestId("todo-comment-author")).toBeNull();
    expect(within(second!).getByTestId("todo-comment-content").textContent).toBe("Rotated already?");
    // Read-only: no inputs or buttons inside the list.
    expect(list.querySelectorAll("input, textarea, button")).toHaveLength(0);

    fireEvent.click(toggle);
    expect(within(row(ROTATE.title)).queryByTestId("todo-comments")).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    expect(await within(row(ROTATE.title)).findByTestId("todo-comments")).toBeTruthy();
    expect(calls(`GET /api/todo/${PROJECT}/tasks/t1/comments`)).toHaveLength(1);
  });

  it("offers no comment toggle at N = 0, since the count now comes from the sync notes", async () => {
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    expect(within(row(ROTATE.title)).getByTestId("todo-comments-toggle").textContent).toBe("💬 2");
    expect(within(row(ARCHIVE.title)).queryByTestId("todo-comments-toggle")).toBeNull();
    expect(within(row(SPIKE.title)).queryByTestId("todo-comments-toggle")).toBeNull();
  });
});

/** A live session of `project`, a task terminal when `taskId` is given. */
function session(id: string, name: string, project = PROJECT, taskId?: string): SessionMeta {
  return {
    id,
    name,
    project,
    cwd: "/srv",
    pid: 1,
    createdAt: "2026-12-16T10:00:00Z",
    ...(taskId ? { todo: { project, taskId } } : {}),
  };
}

const IN_PROGRESS = { name: "in-progress", color: "#e5a50a" };
const progressBodies = (id: string) =>
  calls(`POST /api/todo/${PROJECT}/tasks/${id}/progress`).map(([, init]) =>
    JSON.parse(String((init as RequestInit).body)),
  );

describe("TodoTab task terminals", () => {
  it("run starts a plain-prompt task terminal named after the todo", async () => {
    // One terminal already carries the todo's name in this project; one elsewhere does not count.
    liveSessions = [session("s1", ROTATE.title), session("s2", `${ROTATE.title} (2)`, "other")];
    // Todoist lists the label once it is written.
    routes[`POST /api/todo/${PROJECT}/tasks/t1/progress`] = () => {
      routes[`GET /api/todo/${PROJECT}`] = () => json(ok([{ ...ROTATE, labels: [IN_PROGRESS] }, ARCHIVE, SPIKE]));
      return new Response(null, { status: 204 });
    };
    // The launch creates the linked terminal, which then reaches the session store.
    launch.mockImplementationOnce(async () => {
      liveSessions = [...liveSessions, session("s3", `${ROTATE.title} (2)`, PROJECT, ROTATE.id)];
      await refreshSessions();
    });
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    await act(() => refreshSessions());

    fireEvent.click(within(row(ROTATE.title)).getByTestId("todo-run"));
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    expect(launch).toHaveBeenCalledWith(plainRunLine(READY, todoRunObjective(PROJECT, ROTATE, "en")), {
      name: `${ROTATE.title} (2)`,
      todo: { project: PROJECT, taskId: ROTATE.id },
    });
    // Marked in progress once the terminal is up.
    await waitFor(() => expect(progressBodies(ROTATE.id)).toEqual([{ on: true }]));
    await waitFor(() => expect(within(row(ROTATE.title)).getByTestId("todo-run-spinner")).toBeTruthy());
  });

  it("run with goal uses the launcher run loop", async () => {
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");

    fireEvent.click(within(row(ROTATE.title)).getByTestId("todo-run-caret"));
    fireEvent.click(within(row(ROTATE.title)).getByTestId("todo-run-item-goal"));
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    expect(launch).toHaveBeenCalledWith(taskRunLine(READY, todoRunObjective(PROJECT, ROTATE, "en")), {
      name: ROTATE.title,
      todo: { project: PROJECT, taskId: ROTATE.id },
    });
    await waitFor(() => expect(progressBodies(ROTATE.id)).toEqual([{ on: true }]));
  });

  it("Grill opens a 🔥 terminal with the grill objective as a plain prompt", async () => {
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");

    fireEvent.click(within(row(ROTATE.title)).getByTestId("todo-run-caret"));
    fireEvent.click(within(row(ROTATE.title)).getByTestId("todo-run-item-grill"));
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    expect(launch).toHaveBeenCalledWith(plainRunLine(READY, todoGrillObjective(PROJECT, ROTATE, "en")), {
      name: `🔥 ${ROTATE.title}`,
      todo: { project: PROJECT, taskId: ROTATE.id },
    });
    await waitFor(() => expect(progressBodies(ROTATE.id)).toEqual([{ on: true }]));
  });

  it("Ask opens a 💡 terminal and marks the todo in progress", async () => {
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");

    fireEvent.click(within(row(ROTATE.title)).getByTestId("todo-run-caret"));
    fireEvent.click(within(row(ROTATE.title)).getByTestId("todo-run-item-ask"));
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    expect(launch).toHaveBeenCalledWith(plainRunLine(READY, todoAskObjective(PROJECT, ROTATE, "en")), {
      name: `💡 ${ROTATE.title}`,
      todo: { project: PROJECT, taskId: ROTATE.id },
    });
    await waitFor(() => expect(progressBodies(ROTATE.id)).toEqual([{ on: true }]));
  });

  it("every todo prompt uses the project language", async () => {
    // The project picks Polish; the workspace default stays English.
    writePreference(preferences.projectLanguage, "pl", PROJECT);
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");

    for (const mode of ["plain", "goal", "grill", "ask"] as const) {
      await waitFor(() => expect((within(row(ROTATE.title)).getByTestId("todo-run") as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(within(row(ROTATE.title)).getByTestId("todo-run-caret"));
      fireEvent.click(within(row(ROTATE.title)).getByTestId(`todo-run-item-${mode}`));
    }
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(4));
    const lines = launch.mock.calls.map(([line]) => line);
    expect(lines).toEqual([
      plainRunLine(READY, todoRunObjective(PROJECT, ROTATE, "pl")),
      taskRunLine(READY, todoRunObjective(PROJECT, ROTATE, "pl")),
      plainRunLine(READY, todoGrillObjective(PROJECT, ROTATE, "pl")),
      plainRunLine(READY, todoAskObjective(PROJECT, ROTATE, "pl")),
    ]);
    for (const line of lines) expect(line).toContain("Answer in Polish.");
  });

  it("the spinning run focuses the live task terminal", async () => {
    const running = { ...ROTATE, labels: [IN_PROGRESS] };
    routes[`GET /api/todo/${PROJECT}`] = () => json(ok([running, ARCHIVE]));
    // A task terminal of another todo, and this todo's.
    liveSessions = [session("s1", "Archive pareto-06", PROJECT, ARCHIVE.id), session("s9", ROTATE.title, PROJECT, ROTATE.id)];
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    await act(() => refreshSessions());

    fireEvent.click(within(row(ROTATE.title)).getByTestId("todo-run"));
    expect(show).toHaveBeenCalledWith(PROJECT, "s9");
    expect(launch).not.toHaveBeenCalled();
    expect(within(row(ROTATE.title)).queryByTestId("todo-run-item-again")).toBeNull();
    expect(progressBodies(ROTATE.id)).toEqual([]);
  });

  it("Grill while a run is live opens a second 🔥 terminal", async () => {
    const running = { ...ROTATE, labels: [IN_PROGRESS] };
    routes[`GET /api/todo/${PROJECT}`] = () => json(ok([running, ARCHIVE]));
    liveSessions = [session("s9", ROTATE.title, PROJECT, ROTATE.id)];
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    await act(() => refreshSessions());

    fireEvent.click(within(row(ROTATE.title)).getByTestId("todo-run-caret"));
    fireEvent.click(within(row(ROTATE.title)).getByTestId("todo-run-item-grill"));
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    expect(launch).toHaveBeenCalledWith(plainRunLine(READY, todoGrillObjective(PROJECT, running, "en")), {
      name: `🔥 ${ROTATE.title}`,
      todo: { project: PROJECT, taskId: ROTATE.id },
    });
    // The first terminal keeps running: it is neither focused nor closed.
    expect(show).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "DELETE")).toBe(false);
  });

  it("a labelled todo without a live terminal shows a plain Run with Clear in progress", async () => {
    const labelled = { ...ROTATE, labels: [IN_PROGRESS] };
    routes[`GET /api/todo/${PROJECT}`] = () => json(ok([labelled, ARCHIVE]));
    // Only another todo's task terminal is open — and, in another project, a task
    // terminal for a todo with the same task id, which is not this todo's.
    liveSessions = [
      session("s1", "Archive pareto-06", PROJECT, ARCHIVE.id),
      session("s7", ROTATE.title, "other", ROTATE.id),
    ];
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    await act(() => refreshSessions());

    const run = within(row(ROTATE.title)).getByTestId("todo-run");
    expect(run.textContent).toBe("▶ Run");
    expect(within(row(ROTATE.title)).queryByTestId("todo-run-spinner")).toBeNull();
    // The label still shows on the card.
    expect(within(row(ROTATE.title)).getAllByTestId("todo-label").map((l) => l.textContent)).toEqual([
      "◆in-progress",
    ]);

    // The menu offers Clear in progress beside the two runs.
    fireEvent.click(within(row(ROTATE.title)).getByTestId("todo-run-caret"));
    expect(within(row(ROTATE.title)).getByTestId("todo-run-item-plain")).toBeTruthy();
    expect(within(row(ROTATE.title)).getByTestId("todo-run-item-goal")).toBeTruthy();
    fireEvent.click(within(row(ROTATE.title)).getByTestId("todo-run-item-clear"));
    await waitFor(() => expect(progressBodies(ROTATE.id)).toEqual([{ on: false }]));

    // The main part starts a new task terminal; nothing is focused.
    fireEvent.click(run);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    expect(show).not.toHaveBeenCalled();
    expect(launch).toHaveBeenCalledWith(plainRunLine(READY, todoRunObjective(PROJECT, labelled, "en")), {
      name: ROTATE.title,
      todo: { project: PROJECT, taskId: ROTATE.id },
    });
  });

  it("a live linked terminal spins Run even without the label", async () => {
    liveSessions = [session("s9", ROTATE.title, PROJECT, ROTATE.id)];
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    await act(() => refreshSessions());

    expect(within(row(ROTATE.title)).getByTestId("todo-run").textContent).toBe("Running");
    expect(within(row(ARCHIVE.title)).queryByTestId("todo-run-spinner")).toBeNull();
    fireEvent.click(within(row(ROTATE.title)).getByTestId("todo-run"));
    expect(show).toHaveBeenCalledWith(PROJECT, "s9");
    expect(launch).not.toHaveBeenCalled();
  });

  it("the spinner follows the linked terminal opening and closing", async () => {
    const labelled = { ...ROTATE, labels: [IN_PROGRESS] };
    routes[`GET /api/todo/${PROJECT}`] = () => json(ok([labelled, ARCHIVE]));
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    await act(() => refreshSessions());
    expect(within(row(ROTATE.title)).queryByTestId("todo-run-spinner")).toBeNull();

    liveSessions = [session("s9", ROTATE.title, PROJECT, ROTATE.id)];
    await act(() => refreshSessions());
    expect(within(row(ROTATE.title)).getByTestId("todo-run-spinner")).toBeTruthy();

    liveSessions = [];
    await act(() => refreshSessions());
    expect(within(row(ROTATE.title)).queryByTestId("todo-run-spinner")).toBeNull();
    expect(within(row(ROTATE.title)).getByTestId("todo-run").textContent).toBe("▶ Run");
  });

  it("a failed label write keeps the terminal and alerts", async () => {
    routes[`POST /api/todo/${PROJECT}/tasks/t1/progress`] = () => json({ error: "Todoist is down" }, 502);
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");

    fireEvent.click(within(row(ROTATE.title)).getByTestId("todo-run"));
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    const alert = await within(row(ROTATE.title)).findByTestId("todo-card-alert");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("not marked in progress");
    expect(alert.textContent).toContain("Todoist is down");
    // The run itself started: no run error, and nothing closes the terminal.
    expect(screen.queryByTestId("todo-run-error")).toBeNull();
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "DELETE")).toBe(false);
    // No label: the card says not in progress.
    expect(within(row(ROTATE.title)).queryAllByTestId("todo-label")).toEqual([]);
  });
});

describe("TodoTab agents", () => {
  const card = () => row(ROTATE.title);
  const caret = () => within(card()).getByTestId("todo-run-caret");
  const menuItem = (testId: string) => {
    fireEvent.click(caret());
    return within(card()).getByTestId(testId);
  };
  const lineStart = async () => {
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    return launch.mock.calls[0]![0];
  };
  const renderTab = async () => {
    const view = render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    return view;
  };

  beforeEach(() => {
    writePreference(preferences.terminalLaunchers, [CLAUDE, READY]);
    writePreference(preferences.projectDefaultAgent, { cli: "claude", model: "sonnet", effort: "medium" }, PROJECT);
    writePreference(preferences.projectRunAgents, { "todo.grill": { cli: "claude", model: "opus", effort: "high" } }, PROJECT);
  });

  it("Grill starts its override", async () => {
    await renderTab();
    fireEvent.click(menuItem("todo-run-item-grill"));
    const line = await lineStart();
    expect(line.startsWith("claude --model opus --effort high '")).toBe(true);
    expect(launch.mock.calls[0]![1]).toMatchObject({ name: `🔥 ${ROTATE.title}` });
  });

  it("Ask starts the default agent", async () => {
    await renderTab();
    fireEvent.click(menuItem("todo-run-item-ask"));
    expect((await lineStart()).startsWith("claude --model sonnet --effort medium '")).toBe(true);
  });

  it("the main part starts Run's agent", async () => {
    writePreference(preferences.projectRunAgents, { "todo.run": { cli: "claude", model: "haiku" } }, PROJECT);
    await renderTab();
    fireEvent.click(within(card()).getByTestId("todo-run"));
    expect((await lineStart()).startsWith("claude --model haiku '")).toBe(true);
  });

  it("a blocked agent disables only its own item", async () => {
    writePreference(preferences.projectRunAgents, { "todo.run": { cli: "codex" } }, PROJECT);
    await renderTab();
    const main = within(card()).getByTestId("todo-run") as HTMLButtonElement;
    expect(main.disabled).toBe(true);
    expect(main.title).toBe("codex is not in the launcher list");
    fireEvent.click(menuItem("todo-run-item-ask"));
    expect((await lineStart()).startsWith("claude --model sonnet --effort medium '")).toBe(true);
  });

  it("the window saves the item's own agent", async () => {
    await renderTab();
    fireEvent.click(menuItem("todo-run-edit-ask"));
    const dialog = screen.getByRole("dialog", { name: "Ask agent" });
    fireEvent.click(within(dialog).getByRole("button", { name: "mine" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(readPreference(preferences.projectRunAgents, PROJECT)).toEqual({
      "todo.grill": { cli: "claude", model: "opus", effort: "high" },
      "todo.ask": { cli: "mine" },
    });
    expect(menuItem("todo-run-item-ask").textContent).toBe("💡 Askmine");
  });

  it("closing the window returns focus to the card", async () => {
    await renderTab();
    const cancel = () => fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(menuItem("todo-run-edit-grill"));
    expect(within(card()).queryByRole("menu")).toBeNull();
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
    cancel();
    expect(document.activeElement).toBe(caret());

    // The card is rendered anew in the other view while the window is open.
    fireEvent.click(menuItem("todo-run-edit-grill"));
    const before = caret();
    fireEvent.click(screen.getByTestId("todo-view-columns"));
    expect(before.isConnected).toBe(false);
    cancel();
    expect(document.activeElement).toBe(caret());
  });

  it("with the caret disabled, focus returns to another control on the card", async () => {
    let settle!: () => void;
    launch.mockImplementationOnce(() => new Promise<void>((r) => (settle = r)));
    await renderTab();
    fireEvent.click(menuItem("todo-run-edit-grill"));
    // A launch still pending elsewhere locks every Run.
    fireEvent.click(within(row(SPIKE.title)).getByTestId("todo-run"));
    await waitFor(() => expect((caret() as HTMLButtonElement).disabled).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(card().contains(document.activeElement)).toBe(true);
    await act(async () => settle());
  });

  it("a project switch closes the window", async () => {
    routes["GET /api/todo/acme"] = () => json(ok([ROTATE]));
    const { rerender } = await renderTab();
    fireEvent.click(menuItem("todo-run-edit-grill"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    rerender(<TodoTab projectName="acme" />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
