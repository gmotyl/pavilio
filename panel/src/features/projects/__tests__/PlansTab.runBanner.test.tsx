import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";

import { renderWithRouter as renderWithRouterOnly } from "../../../test-utils";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { preferences, type TerminalLauncher } from "../../../preferences/declarations";
import { __resetPreferenceStoreForTests, writePreference } from "../../../preferences/store";

vi.mock("../../realtime/useWebSocket", () => ({
  useWebSocket: () => ({ lastMessage: null }),
}));

vi.mock("../startTaskRun", () => ({
  startTaskRun: vi.fn(async () => "new-1"),
}));

// Whether the terminal drawer is showing; each test sets it.
const drawer = vi.hoisted(() => ({ visible: false }));
vi.mock("../../terminal/useTerminalDrawer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../terminal/useTerminalDrawer")>()),
  useTerminalDrawerVisible: () => drawer.visible,
}));

vi.mock("../../terminal/useTerminalSessions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../terminal/useTerminalSessions")>()),
  dispatchTerminalFocus: vi.fn(),
}));

import PlansTab from "../PlansTab";
import { startTaskRun } from "../startTaskRun";
import { archiveRunLine } from "../runPrompt";
import { dispatchTerminalFocus } from "../../terminal/useTerminalSessions";
import { __resetWorkspaceRootForTests } from "../useWorkspaceRoot";

/** The tab reads through the query cache: each render gets a provider of its own, fresh cache. */
const renderWithRouter: typeof renderWithRouterOnly = (ui, options = {}) =>
  renderWithRouterOnly(ui, { wrapper: queryWrapper().wrapper, ...options });

type PrefGlobals = { __PAVILIO_PREFS__?: Record<string, unknown> };
const globals = globalThis as unknown as PrefGlobals;

const LAUNCHERS: TerminalLauncher[] = [
  { name: "claude", command: "claude", runLoop: 'claude "/goal {prompt}"' },
];

const ACTIVE_TASKS = "/p/projects/contoso/plans/openspec/changes/live-change/tasks.md";
const ACTIVE_PROPOSAL = "/p/projects/contoso/plans/openspec/changes/live-change/proposal.md";
const OTHER_TASKS = "/p/projects/contoso/plans/openspec/changes/next-change/tasks.md";
const ARCHIVED_TASKS =
  "/p/projects/contoso/plans/openspec/changes/archive/2026-01-05-done-change/tasks.md";

const artifact = (kind: string, absolutePath: string) => {
  const filename = absolutePath.slice(absolutePath.lastIndexOf("/") + 1);
  return {
    kind,
    capability: null,
    filename,
    modified: 5,
    absolutePath,
    relativeToProjectsDir: absolutePath.slice("/p/projects/".length),
  };
};

const TREE = {
  project: "contoso",
  sources: [
    {
      id: "openspec:project",
      label: "contoso (OpenSpec)",
      kind: "openspec",
      mode: "store",
      openspecDir: "/p/projects/contoso/plans/openspec",
      changes: [
        {
          changeId: "live-change",
          source: "openspec:project",
          status: "active",
          archiveDate: null,
          artifacts: [artifact("proposal", ACTIVE_PROPOSAL), artifact("tasks", ACTIVE_TASKS)],
        },
        {
          changeId: "next-change",
          source: "openspec:project",
          status: "active",
          archiveDate: null,
          artifacts: [artifact("tasks", OTHER_TASKS)],
        },
        {
          changeId: "2026-01-05-done-change",
          source: "openspec:project",
          status: "archived",
          archiveDate: "2026-01-05",
          artifacts: [artifact("tasks", ARCHIVED_TASKS)],
        },
      ],
    },
  ],
};

// Every file carries unchecked boxes, so only the PATH decides the banner.
const CONTENT = "# Tasks\n\n- [x] Step one done\n- [ ] Step two pending\n";

// The parent of the projects directory, as `/api/system` reports it. The run
// line names the plan relative to it.
const WORKSPACE_ROOT = "/p";
const ACTIVE_TASKS_RELATIVE = "projects/contoso/plans/openspec/changes/live-change/tasks.md";

let fetchMock: ReturnType<typeof vi.fn>;
/** When set, `/api/system` never answers: the workspace root is still loading. */
let systemPending: boolean;

beforeEach(() => {
  globals.__PAVILIO_PREFS__ = { version: 1 };
  writePreference(preferences.terminalLaunchers, LAUNCHERS);
  vi.mocked(startTaskRun).mockClear();
  vi.mocked(dispatchTerminalFocus).mockClear();
  drawer.visible = false;
  __resetWorkspaceRootForTests();
  systemPending = false;
  fetchMock = vi.fn(async (input: string) => {
    const url = String(input);
    if (url.startsWith("/api/system")) {
      if (systemPending) return new Promise<Response>(() => {});
      return new Response(JSON.stringify({ wslDistro: null, workspaceRoot: WORKSPACE_ROOT }), {
        status: 200,
      });
    }
    if (url.includes("plans-tree")) return new Response(JSON.stringify(TREE), { status: 200 });
    if (url.includes("plans/read")) {
      return new Response(JSON.stringify({ content: CONTENT }), { status: 200 });
    }
    return new Response('{"ok":true}', { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  delete globals.__PAVILIO_PREFS__;
  __resetPreferenceStoreForTests();
  vi.unstubAllGlobals();
});

function open(path: string, { archived = false }: { archived?: boolean } = {}) {
  return renderWithRouter(
    <Routes>
      <Route path="/" element={<PlansTab projectName="contoso" archived={archived} />} />
      <Route path="/project/:name/iterm" element={<p>terminal view</p>} />
    </Routes>,
    { initialEntries: [`/?file=${encodeURIComponent(path)}`] },
  );
}

describe("PlansTab run banner", () => {
  it("the banner is shown for an active change's tasks.md", async () => {
    open(ACTIVE_TASKS);
    const checklistItem = await screen.findByText("Step two pending");
    const banner = screen.getByRole("region", { name: "Run this change" });
    // Above the checklist: the banner precedes the rendered markdown.
    expect(
      banner.compareDocumentPosition(checklistItem) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("no banner is shown for a proposal or an archived change", async () => {
    const first = open(ACTIVE_PROPOSAL);
    await screen.findByText("Step two pending");
    expect(screen.queryByRole("region", { name: "Run this change" })).toBeNull();
    first.unmount();

    open(ARCHIVED_TASKS);
    await screen.findByText("Step two pending");
    expect(screen.queryByRole("region", { name: "Run this change" })).toBeNull();
  });

  it("no run banner on an archived project's plans", async () => {
    open(ACTIVE_TASKS, { archived: true });
    await screen.findByText("Step two pending");
    expect(screen.queryByRole("region", { name: "Run this change" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
  });

  it("Run starts a task run for the project and opens its terminal", async () => {
    open(ACTIVE_TASKS);
    await screen.findByText("Step two pending");
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1));
    const [opts] = vi.mocked(startTaskRun).mock.calls[0];
    expect(opts.project).toBe("contoso");
    expect(opts.runLine.startsWith("claude '/goal ")).toBe(true);
    expect(await screen.findByText("terminal view")).toBeTruthy();
  });

  it("Run starts the project's Agent CLI, named by a via link to the Overview", async () => {
    writePreference(preferences.terminalLaunchers, [
      ...LAUNCHERS,
      { name: "codex", command: "codex --no-daemon", runLoop: "/goal {prompt}" },
    ]);
    writePreference(preferences.projectRunLauncher, "codex", "contoso");
    open(ACTIVE_TASKS);
    await screen.findByText("Step two pending");

    expect(screen.queryByRole("group", { name: "CLI" })).toBeNull();
    expect(screen.getByRole("link", { name: "via codex" })).toHaveAttribute(
      "href",
      "/project/contoso",
    );
    const run = screen.getByRole("button", { name: "Run" });
    await waitFor(() => expect(run).not.toBeDisabled());
    fireEvent.click(run);
    await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(startTaskRun).mock.calls[0][0].runLine).toMatch(/^codex --no-daemon '\/goal /);
  });

  it("the run line names the plan by its workspace-relative path", async () => {
    open(ACTIVE_TASKS);
    await screen.findByText("Step two pending");
    const run = screen.getByRole("button", { name: "Run" });
    await waitFor(() => expect(run).not.toBeDisabled());
    fireEvent.click(run);
    await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1));
    const { runLine } = vi.mocked(startTaskRun).mock.calls[0][0];
    // The default objective's `{path}`, resolved against the stubbed root.
    expect(runLine).toContain(`Implement all tasks in ${ACTIVE_TASKS_RELATIVE};`);
    expect(runLine).not.toContain(ACTIVE_TASKS);
  });

  it("Run waits for the workspace root rather than send an absolute path", async () => {
    systemPending = true;
    open(ACTIVE_TASKS);
    await screen.findByText("Step two pending");
    const run = screen.getByRole("button", { name: "Run" });
    expect(run).toBeDisabled();
    fireEvent.click(run);
    // Neither shown nor sent: the owner's tree never stands in for the path.
    const objective = screen.getByRole("textbox", { name: "Objective" }) as HTMLTextAreaElement;
    expect(objective.value).toContain("Implement all tasks in");
    expect(objective.value).not.toContain(ACTIVE_TASKS);
    expect(vi.mocked(startTaskRun)).not.toHaveBeenCalled();
  });

  it("a flagged launcher's line reaches the new session", async () => {
    writePreference(preferences.terminalLaunchers, [
      { name: "opencode", command: "opencode", runLoop: "{prompt}", promptFlag: "--prompt" },
    ]);
    open(ACTIVE_TASKS);
    await screen.findByText("Step two pending");
    const objective = screen.getByRole("textbox", { name: "Objective" }) as HTMLTextAreaElement;
    expect(objective.value).not.toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1));
    // startTaskRun types this line and its Enter into the session it creates.
    expect(vi.mocked(startTaskRun).mock.calls[0][0]).toEqual({
      project: "contoso",
      runLine: `opencode --prompt '${objective.value}'`,
      name: "Live change",
    });
  });

  it("a whole-line launcher never creates a session", async () => {
    writePreference(preferences.terminalLaunchers, [
      { name: "mine", command: "claude", runLoop: 'claude "/goal {prompt}"' },
    ]);
    open(ACTIVE_TASKS);
    await screen.findByText("Step two pending");
    expect(screen.getByTestId("run-banner-blocked")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    const objective = screen.getByRole("textbox", { name: "Objective" });
    fireEvent.keyDown(objective, { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(objective, { key: "Enter", metaKey: true });
    await new Promise((r) => setTimeout(r, 20));

    expect(vi.mocked(startTaskRun)).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/api/terminal"))).toBe(false);
    expect(screen.queryByText("terminal view")).toBeNull();
  });

  it("a failed run is reported in the banner's place", async () => {
    vi.mocked(startTaskRun).mockRejectedValueOnce(new Error("Could not create a terminal"));
    open(ACTIVE_TASKS);
    await screen.findByText("Step two pending");
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Could not start the run: Could not create a terminal");
    expect(screen.queryByText("terminal view")).toBeNull();
  });

  it("a run that fails after switching to another tasks.md shows no error there", async () => {
    let rejectRun: (err: Error) => void = () => {};
    vi.mocked(startTaskRun).mockImplementationOnce(
      () => new Promise<string>((_resolve, reject) => (rejectRun = reject)),
    );
    open(ACTIVE_TASKS);
    await screen.findByText("Step two pending");
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1));

    // The user moves on to the other change's tasks.md before the run settles.
    fireEvent.click(
      await screen.findByTestId("plans-tab-artifact-openspec:project-next-change-tasks"),
    );
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([u]) => String(u).includes("plans/read") && String(u).includes("next-change"),
        ),
      ).toBe(true),
    );
    await screen.findByText("Step two pending");

    rejectRun(new Error("Could not create a terminal"));
    // Let the rejection land, then check nothing was reported under the new file.
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("alert")).toBeNull();
  });
  /** Clicks Archive; CONTENT has one unchecked box, so it arms first and the second click confirms. */
  async function clickArchive() {
    const archive = await screen.findByTestId("run-banner-archive");
    await waitFor(() => expect(archive).not.toBeDisabled());
    fireEvent.click(archive);
    fireEvent.click(screen.getByRole("button", { name: /Archive with 1 unchecked\? Confirm/ }));
  }

  it("archive starts a session with the archive line for the selected change", async () => {
    open(ACTIVE_TASKS);
    await screen.findByText("Step two pending");
    await clickArchive();
    await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(startTaskRun).mock.calls[0][0]).toEqual({
      project: "contoso",
      runLine: archiveRunLine(LAUNCHERS[0], "live-change"),
      name: "📦 Live change",
    });
    await waitFor(() =>
      expect(vi.mocked(dispatchTerminalFocus)).toHaveBeenCalledWith("contoso", "new-1"),
    );
  });

  it("Archive starts its own agent", async () => {
    drawer.visible = true;
    writePreference(
      preferences.projectRunAgents,
      { "plan.archive": { cli: "claude", model: "haiku", effort: "low" } },
      "contoso",
    );
    open(ACTIVE_TASKS);
    await screen.findByText("Step two pending");
    await clickArchive();
    await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1));
    const run = screen.getByRole("button", { name: "Run" });
    await waitFor(() => expect(run).not.toBeDisabled());
    fireEvent.click(run);
    await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(2));
    const [archived, ran] = vi.mocked(startTaskRun).mock.calls.map(([opts]) => opts.runLine);
    expect(archived).toMatch(/^claude --model haiku --effort low 'pavilio-archive-plan /);
    expect(ran).toMatch(/^claude '\/goal /);
  });

  it("run stays on Plans when the drawer is visible", async () => {
    drawer.visible = true;
    open(ACTIVE_TASKS);
    await screen.findByText("Step two pending");
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() =>
      expect(vi.mocked(dispatchTerminalFocus)).toHaveBeenCalledWith("contoso", "new-1"),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("terminal view")).toBeNull();
    expect(screen.getByText("Step two pending")).toBeInTheDocument();
  });

  it("archive stays on Plans when the drawer is visible", async () => {
    drawer.visible = true;
    open(ACTIVE_TASKS);
    await screen.findByText("Step two pending");
    await clickArchive();
    await waitFor(() =>
      expect(vi.mocked(dispatchTerminalFocus)).toHaveBeenCalledWith("contoso", "new-1"),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("terminal view")).toBeNull();
    expect(screen.getByText("Step two pending")).toBeInTheDocument();
  });

  it("run navigates to the terminals page when the drawer is closed", async () => {
    drawer.visible = false;
    open(ACTIVE_TASKS);
    await screen.findByText("Step two pending");
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(await screen.findByText("terminal view")).toBeTruthy();
    expect(vi.mocked(dispatchTerminalFocus)).toHaveBeenCalledWith("contoso", "new-1");
  });

  it("archive navigates to the terminals page when the drawer is closed", async () => {
    drawer.visible = false;
    open(ACTIVE_TASKS);
    await screen.findByText("Step two pending");
    await clickArchive();
    expect(await screen.findByText("terminal view")).toBeTruthy();
  });

  it("archive reports a failed start as an archive error", async () => {
    vi.mocked(startTaskRun).mockRejectedValueOnce(new Error("Could not create a terminal"));
    open(ACTIVE_TASKS);
    await screen.findByText("Step two pending");
    await clickArchive();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Could not start the archive: Could not create a terminal");
    expect(screen.queryByText("terminal view")).toBeNull();
  });

  it("an archive that fails after switching to another tasks.md shows no error there", async () => {
    let rejectRun: (err: Error) => void = () => {};
    vi.mocked(startTaskRun).mockImplementationOnce(
      () => new Promise<string>((_resolve, reject) => (rejectRun = reject)),
    );
    open(ACTIVE_TASKS);
    await screen.findByText("Step two pending");
    await clickArchive();
    await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1));
    fireEvent.click(
      await screen.findByTestId("plans-tab-artifact-openspec:project-next-change-tasks"),
    );
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([u]) => String(u).includes("plans/read") && String(u).includes("next-change"),
        ),
      ).toBe(true),
    );
    await screen.findByText("Step two pending");
    rejectRun(new Error("Could not create a terminal"));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
