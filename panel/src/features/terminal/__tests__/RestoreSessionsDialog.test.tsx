import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SnapshotSession } from "../../../../server/lib/session-snapshot";
import { __resetAlertsForTests, getAlertsSnapshot } from "../../alerts/store";
import { __resetRestoreDialogForTests, RestoreSessionsDialog } from "../RestoreSessionsDialog";
import { __resetSessionStoreForTests, refreshSessions, subscribeSessions } from "../sessionStore";
import type { SessionMeta } from "../useTerminalSessions";

// The store's realtime dependency, stubbed so no socket is opened.
vi.mock("../../realtime/channel", async () => {
  const actual = await vi.importActual<typeof import("../../realtime/channel")>("../../realtime/channel");
  return {
    REALTIME_RECONNECT_FRAME: actual.REALTIME_RECONNECT_FRAME,
    subscribeRealtime: () => () => {},
  };
});

const live = (id: string): SessionMeta => ({
  id,
  name: `pavilio-${id}`,
  project: "pavilio",
  cwd: "/srv/git/pavilio",
  pid: 4242,
  createdAt: "2026-01-01T00:00:00.000Z",
});

const snapshot: SnapshotSession[] = [
  {
    id: "a",
    name: "pavilio-1",
    project: "pavilio",
    cwd: "/srv/git/pavilio",
    createdAt: "2026-01-01T00:00:00.000Z",
    title: "Fix the restore dialog",
    agent: { kind: "claude", conversationId: "c1", cwd: "/srv/git/pavilio" },
  },
  {
    id: "b",
    name: "work-2",
    project: "work",
    cwd: "/srv/git/work",
    createdAt: "2026-01-01T00:00:00.000Z",
    agent: { kind: "codex", conversationId: "c2", cwd: "/srv/git/work" },
  },
];

let liveSessions: SessionMeta[] = [];
let restorable: SnapshotSession[] = snapshot;
let restoreAnswer: { sessions: SessionMeta[]; skipped: { id: string; reason: string }[] } = {
  sessions: [],
  skipped: [],
};

const json = (body: unknown, status = 200) =>
  ({ ok: true, status, json: () => Promise.resolve(body) }) as unknown as Response;

/** While set, the restore POST answers only once it resolves. */
let restoreGate: Promise<void> | null = null;

const fetchMock = vi.fn((url: string, init?: RequestInit) => {
  if (url === "/api/terminal/sessions") return Promise.resolve(json(liveSessions));
  if (url === "/api/terminal/restorable") return Promise.resolve(json({ sessions: restorable }));
  if (url === "/api/terminal/restore" && init?.method === "POST") {
    return (restoreGate ?? Promise.resolve()).then(() => json(restoreAnswer, 201));
  }
  return Promise.reject(new Error(`unexpected fetch ${url}`));
});

const calls = (url: string) => fetchMock.mock.calls.filter(([u]) => u === url);
const posts = () => calls("/api/terminal/restore");

/** Starts the tab-wide session list, as every terminal view does, and waits for its first answer. */
async function loadSessionList(): Promise<void> {
  subscribeSessions(() => {});
  await waitFor(() => expect(calls("/api/terminal/sessions").length).toBeGreaterThan(0));
}

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  liveSessions = [];
  restorable = snapshot;
  restoreAnswer = { sessions: [], skipped: [] };
  restoreGate = null;
  __resetAlertsForTests();
});

/** What a page reload does to the module state: the next load is a fresh page. */
function reloadPage(): void {
  __resetSessionStoreForTests();
  __resetRestoreDialogForTests();
}

/** Lets a would-be request (or its answer) land before asserting it did not. */
const settle = () => new Promise((r) => setTimeout(r, 20));

afterEach(() => {
  __resetSessionStoreForTests();
  __resetRestoreDialogForTests();
  vi.unstubAllGlobals();
});

describe("RestoreSessionsDialog", () => {
  it("shows the dialog on a bare panel with a snapshot", async () => {
    await loadSessionList();
    render(<RestoreSessionsDialog />);

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Restore terminal sessions");

    const boxes = screen.getAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    for (const box of boxes) expect(box).toBeChecked();

    const first = screen.getByTestId("restore-row-a");
    // An auto-named session is labelled by its title.
    expect(first).toHaveTextContent("Fix the restore dialog");
    expect(first).toHaveTextContent("claude");
    expect(screen.getByTestId("restore-dot-a")).toBeInTheDocument();

    const second = screen.getByTestId("restore-row-b");
    expect(second).toHaveTextContent("work-2");
    expect(second).toHaveTextContent("codex");
    expect(screen.getByTestId("restore-dot-b")).toBeInTheDocument();
  });

  it("no dialog while sessions are live", async () => {
    liveSessions = [live("x")];
    await loadSessionList();
    render(<RestoreSessionsDialog />);

    // Give a would-be restorable fetch every chance to land.
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls("/api/terminal/restorable")).toHaveLength(0);
  });

  it("does not ask for the snapshot before the session list has loaded", async () => {
    render(<RestoreSessionsDialog />);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls("/api/terminal/restorable")).toHaveLength(0);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("cancel closes without a request", async () => {
    await loadSessionList();
    const first = render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(posts()).toHaveLength(0);

    // A page reload with still no sessions offers it again.
    first.unmount();
    reloadPage();
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(posts()).toHaveLength(0);
  });

  it("cancel holds across terminal views", async () => {
    await loadSessionList();
    const first = render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    first.unmount();
    // Another terminal view (or the same one, navigated back to) mounts it again.
    render(<RestoreSessionsDialog />);

    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls("/api/terminal/restorable")).toHaveLength(1);
  });

  it("escape closes without a request", async () => {
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await settle();
    expect(posts()).toHaveLength(0);
  });

  it("closing the last session does not re-offer it", async () => {
    liveSessions = [live("x")];
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    await settle();

    // The last terminal closes: the list turns empty while the snapshot still names it.
    liveSessions = [];
    await act(() => refreshSessions());

    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls("/api/terminal/restorable")).toHaveLength(0);
  });

  it("an open dialog closes when sessions go live", async () => {
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");

    liveSessions = [live("x")];
    await act(() => refreshSessions());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // A stale offer is never shown again, nor asked for anew, once the list is bare again.
    liveSessions = [];
    await act(() => refreshSessions());
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls("/api/terminal/restorable")).toHaveLength(1);
  });

  it("restore posts only checked ids", async () => {
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("checkbox", { name: /work-2/ }));
    liveSessions = [live("a")];
    const listGets = calls("/api/terminal/sessions").length;
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));

    await waitFor(() => expect(posts()).toHaveLength(1));
    const [, init] = posts()[0]!;
    expect(JSON.parse(String(init?.body))).toEqual({ ids: ["a"] });

    // Closed, and the session list refreshed.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(calls("/api/terminal/sessions").length).toBeGreaterThan(listGets));
  });

  it("restore disabled when nothing is checked", async () => {
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");

    const restore = screen.getByRole("button", { name: "Restore" });
    expect(restore).toBeEnabled();
    for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box);
    expect(restore).toBeDisabled();

    fireEvent.click(restore);
    expect(posts()).toHaveLength(0);
  });

  it("skipped sessions are reported", async () => {
    restoreAnswer = { sessions: [], skipped: [{ id: "b", reason: "run-as user not found: greg-ip" }] };
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("button", { name: "Restore" }));

    await waitFor(() => expect(getAlertsSnapshot()).toHaveLength(1));
    const [toast] = getAlertsSnapshot();
    expect(toast!.title).toContain("work-2");
    expect(toast!.title).toContain("run-as user not found: greg-ip");
    expect(toast!.title).not.toContain("\n");
  });

  it("two skipped sessions are reported on one line", async () => {
    restoreAnswer = {
      sessions: [],
      skipped: [
        { id: "a", reason: "cwd missing" },
        { id: "b", reason: "run-as user not found: greg-ip" },
      ],
    };
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("button", { name: "Restore" }));

    await waitFor(() => expect(getAlertsSnapshot()).toHaveLength(1));
    const [toast] = getAlertsSnapshot();
    expect(toast!.title).toBe(
      "Not restored: Fix the restore dialog (cwd missing), work-2 (run-as user not found: greg-ip)",
    );
  });

  it("restore is disabled while the request is in flight", async () => {
    let release!: () => void;
    restoreGate = new Promise<void>((r) => {
      release = r;
    });
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");

    const restore = screen.getByRole("button", { name: "Restore" });
    fireEvent.click(restore);
    fireEvent.click(restore);
    await waitFor(() => expect(restore).toBeDisabled());
    fireEvent.click(restore);
    expect(posts()).toHaveLength(1);

    await act(async () => release());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts()).toHaveLength(1);
  });

  it("shows one dialog when several terminal views mount it", async () => {
    await loadSessionList();
    const first = render(<RestoreSessionsDialog />);
    render(<RestoreSessionsDialog />);

    await screen.findByRole("dialog");
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(calls("/api/terminal/restorable")).toHaveLength(1);

    // The view that showed it goes away: the other one takes over.
    first.unmount();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });
});
