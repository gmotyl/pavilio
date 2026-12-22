import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SnapshotSession } from "../../../../server/lib/session-snapshot";
import { __resetAlertsForTests, getAlertsSnapshot } from "../../alerts/store";
import { __resetRestoreDialogForTests, RestoreSessionsDialog } from "../RestoreSessionsDialog";
import { __resetSessionStoreForTests, refreshSessions, subscribeSessions } from "../sessionStore";
import type { SessionMeta } from "../useTerminalSessions";

// The realtime channel, stubbed so no socket is opened; `emit` plays a frame to every subscriber.
const realtime = vi.hoisted(() => ({ listeners: new Set<(frame: { type: string }) => void>() }));
vi.mock("../../realtime/channel", async () => {
  const actual = await vi.importActual<typeof import("../../realtime/channel")>("../../realtime/channel");
  return {
    REALTIME_RECONNECT_FRAME: actual.REALTIME_RECONNECT_FRAME,
    subscribeRealtime: (listener: (frame: { type: string }) => void) => {
      realtime.listeners.add(listener);
      return () => {
        realtime.listeners.delete(listener);
      };
    },
  };
});

/** What the channel publishes once its socket is back after the panel restarted. */
const emitReconnect = () =>
  act(() => {
    for (const listener of [...realtime.listeners]) listener({ type: "realtime-reconnect" });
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
type Issue = { id: string; reason: string };
let restoreAnswer: { sessions: SessionMeta[]; skipped: Issue[]; notes?: Issue[] } = {
  sessions: [],
  skipped: [],
};

const json = (body: unknown, status = 200) =>
  ({ ok: true, status, json: () => Promise.resolve(body) }) as unknown as Response;

/** While set, the restore POST answers only once it resolves. */
let restoreGate: Promise<void> | null = null;

/** While set, the session list GET answers only once it resolves (with the list as it is then). */
let sessionsGate: Promise<void> | null = null;

/** How many of the next restore POSTs fail before reaching the server. */
let restoreFailures = 0;

const fetchMock = vi.fn((url: string, init?: RequestInit) => {
  if (url === "/api/terminal/sessions") return (sessionsGate ?? Promise.resolve()).then(() => json(liveSessions));
  if (url === "/api/terminal/restorable") return Promise.resolve(json({ sessions: restorable }));
  if (url === "/api/terminal/restore" && init?.method === "POST") {
    if (restoreFailures > 0) {
      restoreFailures -= 1;
      return Promise.reject(new Error("network down"));
    }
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
  sessionsGate = null;
  restoreFailures = 0;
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

  it("a stale offer is dismissed while no terminal view is mounted", async () => {
    await loadSessionList();
    const first = render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");

    // Away from every terminal view: sessions open, then all close again.
    first.unmount();
    liveSessions = [live("x")];
    await act(() => refreshSessions());
    liveSessions = [];
    await act(() => refreshSessions());

    // Back on a terminal view, the bare list must not bring the old offer back.
    render(<RestoreSessionsDialog />);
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

  it("skipped and not-resumed sessions share one toast line", async () => {
    restoreAnswer = {
      sessions: [],
      skipped: [{ id: "b", reason: "run-as user not found: greg-ip" }],
      notes: [{ id: "a", reason: "agent cwd /srv/git/pavilio is gone" }],
    };
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("button", { name: "Restore" }));

    await waitFor(() => expect(getAlertsSnapshot()).toHaveLength(1));
    const [toast] = getAlertsSnapshot();
    expect(toast!.title).toBe(
      "Not restored: work-2 (run-as user not found: greg-ip); " +
        "Restored without resuming: Fix the restore dialog (agent cwd /srv/git/pavilio is gone)",
    );
  });

  it("not-resumed sessions alone are reported", async () => {
    restoreAnswer = { sessions: [], skipped: [], notes: [{ id: "b", reason: "agent cwd /srv/git/work is gone" }] };
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("button", { name: "Restore" }));

    await waitFor(() => expect(getAlertsSnapshot()).toHaveLength(1));
    expect(getAlertsSnapshot()[0]!.title).toBe("Restored without resuming: work-2 (agent cwd /srv/git/work is gone)");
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

  it("a failed restore re-enables Restore", async () => {
    restoreFailures = 1;
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(getAlertsSnapshot()[0]?.title).toBe("Restoring sessions failed"));
    expect(posts()).toHaveLength(1);
    // The offer stands: both buttons are back, Cancel no longer reads Hide.
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Restore" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();

    // A retry sends a second POST, and this one succeeds.
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts()).toHaveLength(2);
  });

  it("a reconnect during the restore keeps Restore disabled", async () => {
    let release!: () => void;
    restoreGate = new Promise<void>((r) => {
      release = r;
    });
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(posts()).toHaveLength(1));

    // The socket drops and comes back while the POST is held: the re-armed check finds the
    // list still bare and offers the snapshot again, but the first POST is still running.
    await emitReconnect();
    await waitFor(() => expect(calls("/api/terminal/restorable")).toHaveLength(2));
    await screen.findByRole("dialog");
    const restore = screen.getByRole("button", { name: "Restore" });
    expect(restore).toBeDisabled();
    fireEvent.click(restore);
    await settle();
    expect(posts()).toHaveLength(1);

    await act(async () => release());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts()).toHaveLength(1);
  });

  it("a view mounted while the restore is in flight cannot send another", async () => {
    let release!: () => void;
    restoreGate = new Promise<void>((r) => {
      release = r;
    });
    await loadSessionList();
    const first = render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(posts()).toHaveLength(1));

    // Navigate away and back before the POST settles.
    first.unmount();
    render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");
    const restore = screen.getByRole("button", { name: "Restore" });
    expect(restore).toBeDisabled();
    fireEvent.click(restore);
    // Cancel cannot stop a POST already sent: it only hides the dialog, and says so.
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.getByRole("button", { name: "Hide" })).toBeEnabled();
    // A disabled Restore cannot take focus: it lands on Hide, inside the modal.
    expect(screen.getByRole("button", { name: "Hide" })).toHaveFocus();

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

  it("a reconnect after a restart offers it once", async () => {
    liveSessions = [live("x")];
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    await settle();
    expect(calls("/api/terminal/restorable")).toHaveLength(0);

    // The panel restarts: the open tab's socket comes back and the list it refetches is bare.
    liveSessions = [];
    await emitReconnect();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(calls("/api/terminal/restorable")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    // A later list change without a reconnect does not offer it again.
    await act(() => refreshSessions());
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls("/api/terminal/restorable")).toHaveLength(1);
  });

  it("a re-armed offer starts with every row checked", async () => {
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");

    for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    // The panel restarts under the same mounted view and offers the same snapshot again.
    await emitReconnect();
    await screen.findByRole("dialog");
    for (const box of screen.getAllByRole("checkbox")) expect(box).toBeChecked();
    expect(screen.getByRole("button", { name: "Restore" })).toBeEnabled();
  });

  it("a reconnect with live sessions does not offer it", async () => {
    liveSessions = [live("x")];
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    await settle();

    const listGets = calls("/api/terminal/sessions").length;
    await emitReconnect();
    await waitFor(() => expect(calls("/api/terminal/sessions").length).toBeGreaterThan(listGets));
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls("/api/terminal/restorable")).toHaveLength(0);
  });

  it("the stale list is not examined after a reconnect", async () => {
    liveSessions = [live("x")];
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    await settle();

    // The refetched list is held back: the cache still holds the pre-restart list meanwhile.
    let release!: () => void;
    sessionsGate = new Promise<void>((r) => {
      release = r;
    });
    liveSessions = [];
    await emitReconnect();
    // Renders while only the stale list is cached must not settle the re-armed check.
    await settle();
    expect(calls("/api/terminal/restorable")).toHaveLength(0);

    await act(async () => release());
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(calls("/api/terminal/restorable")).toHaveLength(1);
  });

  it("a double click sends one restore", async () => {
    let release!: () => void;
    restoreGate = new Promise<void>((r) => {
      release = r;
    });
    await loadSessionList();
    render(<RestoreSessionsDialog />);
    await screen.findByRole("dialog");

    // Two native clicks in one tick, outside act: React has not re-rendered (nor disabled the
    // button) between them, so only the in-flight ref can stop the second one.
    const restore = screen.getByRole("button", { name: "Restore" });
    restore.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    restore.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await waitFor(() => expect(restore).toBeDisabled());
    expect(posts()).toHaveLength(1);

    await act(async () => release());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts()).toHaveLength(1);
  });
});
