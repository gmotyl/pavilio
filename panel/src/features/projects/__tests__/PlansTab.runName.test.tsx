import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";

import { renderWithRouter as renderWithRouterOnly } from "../../../test-utils";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { preferences, type TerminalLauncher } from "../../../preferences/declarations";
import { __resetPreferenceStoreForTests, writePreference } from "../../../preferences/store";
import { __resetSessionStoreForTests, refreshSessions } from "../../terminal/sessionStore";

vi.mock("../../realtime/useWebSocket", () => ({
  useWebSocket: () => ({ lastMessage: null }),
}));

vi.mock("../startTaskRun", () => ({
  startTaskRun: vi.fn(async () => "new-1"),
}));

import PlansTab from "../PlansTab";
import { startTaskRun } from "../startTaskRun";
import { __resetWorkspaceRootForTests } from "../useWorkspaceRoot";

/** The tab reads through the query cache: each render gets a provider of its own, fresh cache. */
const renderWithRouter: typeof renderWithRouterOnly = (ui, options = {}) =>
  renderWithRouterOnly(ui, { wrapper: queryWrapper().wrapper, ...options });

type PrefGlobals = { __PAVILIO_PREFS__?: Record<string, unknown> };
const globals = globalThis as unknown as PrefGlobals;

const LAUNCHERS: TerminalLauncher[] = [
  { name: "claude", command: "claude", runLoop: 'claude "/goal {prompt}"' },
];

const CHANGES = "/p/projects/contoso/plans/openspec/changes";
const TITLED_TASKS = `${CHANGES}/cached-reads/tasks.md`;
const UNTITLED_TASKS = `${CHANGES}/2026-12-17-tanstack-query-tabs/tasks.md`;
const LONG_TASKS = `${CHANGES}/long-change/tasks.md`;
const SHARED_PROJECT_TASKS = `${CHANGES}/shared-change/tasks.md`;
const SHARED_REPO_TASKS = "/r/storefront/openspec/changes/shared-change/tasks.md";

const LONG_TITLE = "Make every project tab read through one shared cached query layer";

const artifact = (kind: string, absolutePath: string) => ({
  kind,
  capability: null,
  filename: absolutePath.slice(absolutePath.lastIndexOf("/") + 1),
  modified: 5,
  absolutePath,
  relativeToProjectsDir: null,
});

const change = (source: string, changeId: string, title: string | null, tasks: string) => ({
  changeId,
  source,
  status: "active",
  archiveDate: null,
  title,
  artifacts: [artifact("tasks", tasks)],
});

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
        change("openspec:project", "cached-reads", "Cached reads for project tabs", TITLED_TASKS),
        change("openspec:project", "2026-12-17-tanstack-query-tabs", null, UNTITLED_TASKS),
        change("openspec:project", "long-change", LONG_TITLE, LONG_TASKS),
        change("openspec:project", "shared-change", "Shared in the project", SHARED_PROJECT_TASKS),
      ],
    },
    {
      id: "openspec:repo:storefront",
      label: "storefront (OpenSpec)",
      kind: "openspec",
      mode: "native",
      openspecDir: "/r/storefront/openspec",
      changes: [
        change("openspec:repo:storefront", "shared-change", "Shared in the repo", SHARED_REPO_TASKS),
      ],
    },
  ],
};

const OPEN_CONTENT = "# Tasks\n\n- [x] Step one done\n- [ ] Step two pending\n";
const DONE_CONTENT = "# Tasks\n\n- [x] Step one done\n- [x] Step two done\n";

let content: string;
let liveSessions: Array<{ id: string; name: string; project: string }>;

beforeEach(() => {
  globals.__PAVILIO_PREFS__ = { version: 1 };
  writePreference(preferences.terminalLaunchers, LAUNCHERS);
  vi.mocked(startTaskRun).mockClear();
  __resetWorkspaceRootForTests();
  __resetSessionStoreForTests();
  content = OPEN_CONTENT;
  liveSessions = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith("/api/system")) {
        return new Response(JSON.stringify({ wslDistro: null, workspaceRoot: "/p" }), {
          status: 200,
        });
      }
      if (url.startsWith("/api/terminal/sessions")) {
        const full = liveSessions.map((s) => ({
          ...s,
          cwd: "/p",
          pid: 1,
          createdAt: "2026-12-17T00:00:00Z",
        }));
        return new Response(JSON.stringify(full), { status: 200 });
      }
      if (url.includes("plans-tree")) return new Response(JSON.stringify(TREE), { status: 200 });
      if (url.includes("plans/read")) {
        return new Response(JSON.stringify({ content }), { status: 200 });
      }
      return new Response('{"ok":true}', { status: 200 });
    }),
  );
});

afterEach(() => {
  delete globals.__PAVILIO_PREFS__;
  __resetPreferenceStoreForTests();
  __resetSessionStoreForTests();
  vi.unstubAllGlobals();
});

async function open(path: string) {
  renderWithRouter(
    <Routes>
      <Route path="/" element={<PlansTab projectName="contoso" />} />
      <Route path="/project/:name/iterm" element={<p>terminal view</p>} />
    </Routes>,
    { initialEntries: [`/?file=${encodeURIComponent(path)}`] },
  );
  await screen.findByText(/Step two/);
  // The tree must have loaded too, so the open tasks.md resolves to its record.
  await screen.findAllByTestId(/plans-tab-artifact-/);
}

/** Clicks Run and returns the options the new session was started with. */
async function clickRun() {
  const run = screen.getByRole("button", { name: "Run" });
  await waitFor(() => expect(run).not.toBeDisabled());
  fireEvent.click(run);
  await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1));
  return vi.mocked(startTaskRun).mock.calls[0][0];
}

describe("PlansTab run and archive session names", () => {
  it("run names the session after the change title", async () => {
    await open(TITLED_TASKS);
    expect((await clickRun()).name).toBe("Cached reads for project tabs");
  });

  it("run without a title names the session after the undated slug", async () => {
    await open(UNTITLED_TASKS);
    expect((await clickRun()).name).toBe("Tanstack query tabs");
  });

  it("a taken name in the project gets (2); other projects do not count", async () => {
    liveSessions = [
      { id: "s1", name: "Cached reads for project tabs", project: "contoso" },
      { id: "s2", name: "Cached reads for project tabs (2)", project: "fabrikam" },
    ];
    await act(() => refreshSessions());
    await open(TITLED_TASKS);
    expect((await clickRun()).name).toBe("Cached reads for project tabs (2)");
  });

  it("a long title is cut to 40 characters with an ellipsis", async () => {
    await open(LONG_TASKS);
    expect((await clickRun()).name).toBe(`${LONG_TITLE.slice(0, 40)}…`);
  });

  it.each([
    ["run banner", OPEN_CONTENT],
    ["done banner", DONE_CONTENT],
  ])("archive names the session with the 📦 prefix (%s)", async (_banner, text) => {
    content = text;
    await open(TITLED_TASKS);
    const archive = await screen.findByTestId("run-banner-archive");
    await waitFor(() => expect(archive).not.toBeDisabled());
    fireEvent.click(archive);
    // An unchecked box arms Archive first; the second click confirms.
    const confirm = screen.queryByRole("button", { name: /unchecked\? Confirm/ });
    if (confirm) fireEvent.click(confirm);
    await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(startTaskRun).mock.calls[0][0].name).toBe(
      "📦 Cached reads for project tabs",
    );
  });

  it("the title comes from the source that owns the open tasks.md", async () => {
    await open(SHARED_REPO_TASKS);
    expect((await clickRun()).name).toBe("Shared in the repo");
  });

  it("run sends a name but no todo link", async () => {
    await open(TITLED_TASKS);
    const opts = await clickRun();
    expect(opts.name).toBe("Cached reads for project tabs");
    expect(opts).not.toHaveProperty("todo");
  });
});
