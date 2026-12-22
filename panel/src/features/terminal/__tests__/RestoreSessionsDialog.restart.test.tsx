import { QueryObserver } from "@tanstack/react-query";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SnapshotSession } from "../../../../server/lib/session-snapshot";
import { queryClient } from "../../../lib/query/queryClient";
import { startRealtimeBridge } from "../../../lib/query/realtimeBridge";
import { __resetRestoreDialogForTests, RestoreSessionsDialog } from "../RestoreSessionsDialog";
import { isRestorePending } from "../restorePending";
import { __resetSessionStoreForTests, refreshSessions, subscribeSessions } from "../sessionStore";
import { getLayoutPresets } from "../tileLayout";
import { useTerminalSessions, type SessionMeta } from "../useTerminalSessions";
import { useAllTerminalSessions } from "../useAllTerminalSessions";
import { ALL_SCOPE } from "../allScope";
import { preferences } from "../../../preferences/declarations";
import { readPreference } from "../../../preferences/store";

// A panel restart under an open page, end to end on the real session store, the real realtime
// bridge and the real query cache; only the channel (no socket) and fetch are stubbed.
const realtime = vi.hoisted(() => {
  const listeners = new Set<(frame: { type: string; [key: string]: unknown }) => void>();
  return {
    listeners,
    subscribeRealtime(listener: (frame: { type: string; [key: string]: unknown }) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
});

vi.mock("../../realtime/channel", async () => {
  const actual = await vi.importActual<typeof import("../../realtime/channel")>("../../realtime/channel");
  return {
    REALTIME_RECONNECT_FRAME: actual.REALTIME_RECONNECT_FRAME,
    subscribeRealtime: realtime.subscribeRealtime,
  };
});

/** Exactly what the channel publishes on reopen, in one tick: the neutral frame, then the synthetic file-change. */
const publishReconnect = () =>
  act(() => {
    for (const frame of [{ type: "realtime-reconnect" }, { type: "file-change", path: "" }]) {
      for (const listener of [...realtime.listeners]) listener(frame);
    }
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
  { id: "a", name: "pavilio-1", project: "pavilio", cwd: "/srv/git/pavilio", createdAt: "2026-01-01T00:00:00.000Z" },
];

/** What `/restorable` answers. */
let restorable: SnapshotSession[] = snapshot;
/** The live list a restore POST leaves behind. */
let afterRestore: SessionMeta[] = [];

/** The list the server answers with. Read when the GET answers, so a held GET answers with the list as it is then. */
let liveSessions: SessionMeta[] = [];
/** While set, the session list GET answers only once it resolves. */
let sessionsGate: Promise<void> | null = null;
/** While set, `/restorable` fails. */
let restorableFails = false;
/** While set, `/restorable` answers (or fails) only once it resolves. */
let restorableGate: Promise<void> | null = null;
/** How many of the next session list GETs fail. */
let sessionsFailures = 0;
/** While set, the restore POST answers only once it resolves. */
let restoreGate: Promise<void> | null = null;

const json = (body: unknown) => ({ ok: true, status: 200, json: () => Promise.resolve(body) }) as unknown as Response;

const fetchMock = vi.fn((url: string) => {
  if (url === "/api/terminal/sessions") {
    return (sessionsGate ?? Promise.resolve()).then(() => {
      if (sessionsFailures > 0) {
        sessionsFailures -= 1;
        return Promise.reject(new Error("session list unavailable"));
      }
      return json(liveSessions);
    });
  }
  if (url === "/api/terminal/restorable") {
    return (restorableGate ?? Promise.resolve()).then(() => {
      if (restorableFails) return Promise.reject(new Error("restorable unavailable"));
      return json({ sessions: restorable });
    });
  }
  if (url === "/api/terminal/restore") {
    return (restoreGate ?? Promise.resolve()).then(() => {
      liveSessions = afterRestore;
      return json({ sessions: afterRestore, skipped: [] });
    });
  }
  return Promise.reject(new Error(`unexpected fetch ${url}`));
});

const calls = (url: string) => fetchMock.mock.calls.filter(([u]) => u === url);

/** Lets the bridge's zero-delay flush and any would-be request (or its answer) land. */
const settle = () => new Promise((r) => setTimeout(r, 20));

/** Holds the session list GET until the returned release is called. */
function holdSessionList(): () => void {
  let release!: () => void;
  sessionsGate = new Promise<void>((r) => {
    release = r;
  });
  return release;
}

let stopBridge: (() => void) | null = null;
let stopOther: (() => void) | null = null;

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  liveSessions = [live("x")];
  sessionsGate = null;
  restorableFails = false;
  restorableGate = null;
  sessionsFailures = 0;
  restoreGate = null;
  restorable = snapshot;
  afterRestore = [];
  localStorage.clear();
  stopBridge = startRealtimeBridge(queryClient, realtime.subscribeRealtime);
});

afterEach(() => {
  stopBridge?.();
  stopBridge = null;
  stopOther?.();
  stopOther = null;
  queryClient.removeQueries({ queryKey: ["projects"] });
  __resetSessionStoreForTests();
  __resetRestoreDialogForTests();
  realtime.listeners.clear();
  vi.unstubAllGlobals();
});

describe("RestoreSessionsDialog across a panel restart", () => {
  it("dialog on the channel before the store: the held fresh list, not the stale one, is examined", async () => {
    // The dialog's reconnect listener goes in first, so it re-arms the check before the store
    // invalidates the list: the list's `invalidated` and `fetch` updates then reach an armed
    // check, and only the fetch's `success` may release it.
    render(<RestoreSessionsDialog />);
    await settle();
    subscribeSessions(() => {});
    await waitFor(() => expect(calls("/api/terminal/sessions")).toHaveLength(1));
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls("/api/terminal/restorable")).toHaveLength(0);

    const release = holdSessionList();
    liveSessions = [];
    await publishReconnect();
    await settle();
    await settle();

    expect(calls("/api/terminal/sessions").length).toBeGreaterThan(1);
    expect(calls("/api/terminal/restorable")).toHaveLength(0);
    expect(screen.queryByRole("dialog")).toBeNull();

    await act(async () => release());
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(calls("/api/terminal/restorable")).toHaveLength(1);
  });

  it("another query's success in the reconnect flush does not release the check", async () => {
    // A projects read the bridge refetches on reconnect, answering while the list GET is held.
    const other = new QueryObserver(queryClient, {
      queryKey: ["projects", "list"],
      queryFn: () => Promise.resolve([]),
    });
    stopOther = other.subscribe(() => {});
    subscribeSessions(() => {});
    render(<RestoreSessionsDialog />);
    await waitFor(() => expect(calls("/api/terminal/sessions")).toHaveLength(1));
    await settle();
    const otherFetchesBefore = queryClient.getQueryState(["projects", "list"])?.dataUpdateCount ?? 0;

    const release = holdSessionList();
    liveSessions = [];
    await publishReconnect();
    await settle();
    await settle();

    // The other read did refetch successfully while the list was held.
    expect(queryClient.getQueryState(["projects", "list"])?.dataUpdateCount).toBeGreaterThan(otherFetchesBefore);
    expect(calls("/api/terminal/restorable")).toHaveLength(0);
    expect(screen.queryByRole("dialog")).toBeNull();

    await act(async () => release());
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(calls("/api/terminal/restorable")).toHaveLength(1);
  });

  it("a first list GET sent before the reconnect does not answer for the restarted panel", async () => {
    // The page's first GET is in flight when the panel restarts; it answers with the old run's
    // live sessions only after the reconnect.
    let answerFirst!: () => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          answerFirst = () => resolve(json([live("x")]));
        }),
    );
    render(<RestoreSessionsDialog />);
    subscribeSessions(() => {});
    await waitFor(() => expect(calls("/api/terminal/sessions")).toHaveLength(1));

    liveSessions = [];
    await publishReconnect();
    await settle();

    await act(async () => answerFirst());
    await settle();

    // The follow-up GET after the stale answer finds the bare panel: that one is examined.
    expect(calls("/api/terminal/sessions").length).toBeGreaterThan(1);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(calls("/api/terminal/restorable")).toHaveLength(1);
  });

  it("a project grid open across the restart gets its order, tiles and minimised set back", async () => {
    liveSessions = [live("a"), live("b"), live("c")];
    render(<RestoreSessionsDialog />);
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(["a", "b", "c"]));

    // The user's arrangement: a custom order, a non-default tiling, one minimised.
    act(() => result.current.reorder("c", "a"));
    act(() => result.current.minimise("b"));
    const presets = getLayoutPresets(2);
    act(() => result.current.applyPreset(presets[presets.length - 1]!));
    const order = result.current.sessions.map((s) => s.id);
    const tiles = result.current.tiles;
    expect(result.current.minimisedIds).toEqual(["b"]);
    expect(readPreference(preferences.terminalGrid, "pavilio")).toEqual(tiles);

    // The panel restarts: the first list after the reconnect is bare.
    restorable = [live("a"), live("b"), live("c")];
    afterRestore = [live("a"), live("b"), live("c")];
    liveSessions = [];
    await publishReconnect();
    await screen.findByRole("dialog");
    await waitFor(() => expect(result.current.sessions).toEqual([]));

    // Nothing stored was pruned while the offer stands.
    expect(readPreference(preferences.terminalOrder, "pavilio")).toEqual(order);
    expect(readPreference(preferences.terminalGrid, "pavilio")).toEqual(tiles);
    expect(readPreference(preferences.terminalMinimised, "pavilio")).toEqual(["b"]);

    fireEvent.click(screen.getByTestId("restore-sessions-restore"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(order));
    await settle();

    expect(result.current.sessions.map((s) => s.id)).toEqual(order);
    expect(result.current.tiles).toEqual(tiles);
    expect(result.current.minimisedIds).toEqual(["b"]);
    expect(readPreference(preferences.terminalOrder, "pavilio")).toEqual(order);
  });

  it("the All Terminals page open across the restart gets its order, tiles and minimised set back", async () => {
    // The list reaches this page through a state update and its sync runs in a later effect,
    // so the re-sync when the offer ends must not reconcile against the bare list it last synced.
    liveSessions = [live("a"), live("b"), live("c")];
    render(<RestoreSessionsDialog />);
    const { result } = renderHook(() => useAllTerminalSessions({ persist: true }));
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(["a", "b", "c"]));

    act(() => result.current.reorder("c", "a"));
    act(() => result.current.minimise("b"));
    const presets = getLayoutPresets(2);
    act(() => result.current.applyPreset(presets[presets.length - 1]!));
    const order = result.current.sessions.map((s) => s.id);
    const tiles = result.current.tiles;
    expect(result.current.minimisedIds).toEqual(["b"]);
    expect(readPreference(preferences.terminalGrid, ALL_SCOPE)).toEqual(tiles);

    restorable = [live("a"), live("b"), live("c")];
    afterRestore = [live("a"), live("b"), live("c")];
    liveSessions = [];
    await publishReconnect();
    await screen.findByRole("dialog");
    await waitFor(() => expect(result.current.sessions).toEqual([]));
    expect(readPreference(preferences.terminalOrder, ALL_SCOPE)).toEqual(order);

    fireEvent.click(screen.getByTestId("restore-sessions-restore"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(isRestorePending()).toBe(false));
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(order));
    await settle();

    expect(result.current.sessions.map((s) => s.id)).toEqual(order);
    expect(result.current.tiles).toEqual(tiles);
    expect(result.current.minimisedIds).toEqual(["b"]);
    expect(readPreference(preferences.terminalOrder, ALL_SCOPE)).toEqual(order);
    expect(readPreference(preferences.terminalGrid, ALL_SCOPE)).toEqual(tiles);
  });

  it("a cancelled offer prunes the sessions it did not bring back", async () => {
    liveSessions = [live("a"), live("b")];
    render(<RestoreSessionsDialog />);
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(["a", "b"]));
    await waitFor(() => expect(readPreference(preferences.terminalOrder, "pavilio")).toEqual(["a", "b"]));

    restorable = [live("a"), live("b")];
    liveSessions = [];
    await publishReconnect();
    await screen.findByRole("dialog");
    expect(readPreference(preferences.terminalOrder, "pavilio")).toEqual(["a", "b"]);

    fireEvent.click(screen.getByTestId("restore-sessions-cancel"));
    await waitFor(() => expect(readPreference(preferences.terminalOrder, "pavilio")).toEqual([]));
  });

  it("a transient restorable failure holds the layout until a retry settles the offer", async () => {
    liveSessions = [live("a"), live("b")];
    render(<RestoreSessionsDialog />);
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(["a", "b"]));
    await waitFor(() => expect(readPreference(preferences.terminalOrder, "pavilio")).toEqual(["a", "b"]));
    expect(isRestorePending()).toBe(false);

    // The panel restarts bare and cannot say yet what it had: that says nothing, keep the layout.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    restorableFails = true;
    liveSessions = [];
    await publishReconnect();
    await waitFor(() => expect(calls("/api/terminal/restorable")).toHaveLength(1));
    await settle();
    expect(warn).toHaveBeenCalled();
    expect(isRestorePending()).toBe(true);
    expect(readPreference(preferences.terminalOrder, "pavilio")).toEqual(["a", "b"]);

    // The retry answers: the snapshot is confirmed empty, so nothing comes back and it prunes.
    restorableFails = false;
    restorable = [];
    await waitFor(() => expect(calls("/api/terminal/restorable")).toHaveLength(2), { timeout: 3000 });
    warn.mockRestore();
    await waitFor(() => expect(isRestorePending()).toBe(false));
    await waitFor(() => expect(readPreference(preferences.terminalOrder, "pavilio")).toEqual([]));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a restorable request that keeps failing releases the layout once the retries run out", async () => {
    liveSessions = [live("a"), live("b")];
    render(<RestoreSessionsDialog />);
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(["a", "b"]));
    await waitFor(() => expect(readPreference(preferences.terminalOrder, "pavilio")).toEqual(["a", "b"]));

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    restorableFails = true;
    liveSessions = [];
    await publishReconnect();
    await waitFor(() => expect(isRestorePending()).toBe(false), { timeout: 4000 });
    warn.mockRestore();
    expect(calls("/api/terminal/restorable")).toHaveLength(3);
    await waitFor(() => expect(readPreference(preferences.terminalOrder, "pavilio")).toEqual([]));
    expect(screen.queryByRole("dialog")).toBeNull();
    await new Promise((r) => setTimeout(r, 1500));
    expect(calls("/api/terminal/restorable")).toHaveLength(3);
  });

  it("sessions going live while a restorable retry is pending stop the retries", async () => {
    liveSessions = [live("a")];
    render(<RestoreSessionsDialog />);
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(["a"]));

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    restorableFails = true;
    liveSessions = [];
    await publishReconnect();
    // The first ask failed; its retry (300 ms) is now pending.
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(calls("/api/terminal/restorable")).toHaveLength(1);
    expect(isRestorePending()).toBe(true);

    // A session goes live before the retry fires: the offer is over.
    liveSessions = [live("b")];
    await act(() => refreshSessions());
    expect(isRestorePending()).toBe(false);

    // Even with the endpoint healthy again, nothing is asked and nothing is offered.
    restorableFails = false;
    await new Promise((r) => setTimeout(r, 1500));
    warn.mockRestore();
    expect(calls("/api/terminal/restorable")).toHaveLength(1);
    expect(isRestorePending()).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a restorable request that fails after sessions went live arms no retry", async () => {
    liveSessions = [live("a")];
    render(<RestoreSessionsDialog />);
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(["a"]));

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let release!: () => void;
    restorableGate = new Promise<void>((r) => {
      release = r;
    });
    restorableFails = true;
    liveSessions = [];
    await publishReconnect();
    await waitFor(() => expect(calls("/api/terminal/restorable")).toHaveLength(1));

    // The request is still in flight when a session goes live and ends the offer.
    liveSessions = [live("b")];
    await act(() => refreshSessions());
    expect(isRestorePending()).toBe(false);

    // Its failure lands after that: the ended offer must not arm a retry timer.
    const timers = vi.spyOn(globalThis, "setTimeout");
    await act(async () => release());
    await waitFor(() => expect(warn).toHaveBeenCalled());
    await settle();
    // The retry delays are 300 ms, then 600 ms (see `RESTORABLE_RETRY_MS`).
    expect(timers.mock.calls.filter(([, ms]) => ms === 300 || ms === 600)).toHaveLength(0);
    timers.mockRestore();
    warn.mockRestore();
    expect(calls("/api/terminal/restorable")).toHaveLength(1);
    expect(isRestorePending()).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a restore whose refresh fails keeps the layout until a list holds the restored sessions", async () => {
    liveSessions = [live("a"), live("b"), live("c")];
    render(<RestoreSessionsDialog />);
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(["a", "b", "c"]));

    act(() => result.current.reorder("c", "a"));
    const presets = getLayoutPresets(3);
    act(() => result.current.applyPreset(presets[presets.length - 1]!));
    const order = result.current.sessions.map((s) => s.id);
    const tiles = result.current.tiles;

    restorable = [live("a"), live("b"), live("c")];
    afterRestore = [live("a"), live("b"), live("c")];
    liveSessions = [];
    await publishReconnect();
    await screen.findByRole("dialog");

    // The POST restores everything, but the refresh GET after it fails.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    sessionsFailures = 1;
    fireEvent.click(screen.getByTestId("restore-sessions-restore"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await settle();
    warn.mockRestore();
    expect(result.current.sessions).toEqual([]);
    expect(isRestorePending()).toBe(true);
    expect(readPreference(preferences.terminalOrder, "pavilio")).toEqual(order);
    expect(readPreference(preferences.terminalGrid, "pavilio")).toEqual(tiles);

    // The next good list holds them: reconciled into the arrangement they left.
    act(() => {
      for (const listener of [...realtime.listeners]) listener({ type: "terminal-sessions" });
    });
    await waitFor(() => expect(isRestorePending()).toBe(false));
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(order));
    await settle();
    expect(result.current.tiles).toEqual(tiles);
    expect(readPreference(preferences.terminalOrder, "pavilio")).toEqual(order);
  });

  it("restored sessions that never show up release the layout after a few lists", async () => {
    liveSessions = [live("a"), live("b")];
    render(<RestoreSessionsDialog />);
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(["a", "b"]));

    restorable = [live("a"), live("b")];
    afterRestore = [live("a"), live("b")];
    liveSessions = [];
    await publishReconnect();
    await screen.findByRole("dialog");

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    sessionsFailures = 1;
    fireEvent.click(screen.getByTestId("restore-sessions-restore"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await settle();
    warn.mockRestore();
    expect(isRestorePending()).toBe(true);

    // The server lost "b" again: lists that lack it hold the layout a bounded number of times.
    liveSessions = [live("a")];
    for (let i = 0; i < 3; i++) {
      act(() => {
        for (const listener of [...realtime.listeners]) listener({ type: "terminal-sessions" });
      });
      await settle();
    }
    await waitFor(() => expect(isRestorePending()).toBe(false));
    await waitFor(() => expect(readPreference(preferences.terminalOrder, "pavilio")).toEqual(["a"]));
  });

  it("a list frame during the restore keeps the layout until the refresh lands", async () => {
    liveSessions = [live("a"), live("b"), live("c")];
    render(<RestoreSessionsDialog />);
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(["a", "b", "c"]));

    act(() => result.current.reorder("c", "a"));
    const presets = getLayoutPresets(3);
    act(() => result.current.applyPreset(presets[presets.length - 1]!));
    const order = result.current.sessions.map((s) => s.id);
    const tiles = result.current.tiles;
    expect(order).not.toEqual(["a", "b", "c"]);

    restorable = [live("a"), live("b"), live("c")];
    afterRestore = [live("a"), live("b"), live("c")];
    liveSessions = [];
    await publishReconnect();
    await screen.findByRole("dialog");

    // The POST is held; meanwhile the server has respawned one session and pushes the list.
    let answerRestore!: () => void;
    restoreGate = new Promise<void>((r) => {
      answerRestore = r;
    });
    fireEvent.click(screen.getByTestId("restore-sessions-restore"));
    await waitFor(() => expect(calls("/api/terminal/restore")).toHaveLength(1));
    liveSessions = [live("a")];
    act(() => {
      for (const listener of [...realtime.listeners]) listener({ type: "terminal-sessions" });
    });
    // The partial list ends the offer, but the restore is still running.
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(["a"]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await settle();
    expect(isRestorePending()).toBe(true);
    expect(readPreference(preferences.terminalOrder, "pavilio")).toEqual(order);
    expect(readPreference(preferences.terminalGrid, "pavilio")).toEqual(tiles);

    await act(async () => answerRestore());
    await waitFor(() => expect(isRestorePending()).toBe(false));
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(order));
    await settle();

    expect(result.current.sessions.map((s) => s.id)).toEqual(order);
    expect(result.current.tiles).toEqual(tiles);
    expect(readPreference(preferences.terminalOrder, "pavilio")).toEqual(order);
  });

  it("a partial restore whose sessions are listed before the POST answers holds nothing after a failed refresh", async () => {
    liveSessions = [live("a"), live("b"), live("c")];
    render(<RestoreSessionsDialog />);
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(["a", "b", "c"]));

    act(() => result.current.reorder("c", "a"));
    const order = result.current.sessions.map((s) => s.id);
    expect(order).not.toEqual(["a", "b", "c"]);

    restorable = [live("a"), live("b"), live("c")];
    afterRestore = [live("a"), live("b")];
    liveSessions = [];
    await publishReconnect();
    await screen.findByRole("dialog");
    // Only "a" and "b" are restored: "c" is unticked.
    fireEvent.click(screen.getAllByRole("checkbox")[2]!);

    // The POST is held; the server broadcasts while it runs and the realtime GET lists every
    // restored session before the POST answers.
    let answerRestore!: () => void;
    restoreGate = new Promise<void>((r) => {
      answerRestore = r;
    });
    fireEvent.click(screen.getByTestId("restore-sessions-restore"));
    await waitFor(() => expect(calls("/api/terminal/restore")).toHaveLength(1));
    liveSessions = [live("a"), live("b")];
    act(() => {
      for (const listener of [...realtime.listeners]) listener({ type: "terminal-sessions" });
    });
    await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(["a", "b"]));
    expect(isRestorePending()).toBe(true);

    // Then the explicit refresh after the POST fails: nothing is left to wait for.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    sessionsFailures = 1;
    await act(async () => answerRestore());
    await settle();
    warn.mockRestore();
    expect(sessionsFailures).toBe(0);
    await waitFor(() => expect(isRestorePending()).toBe(false));
    const kept = order.filter((id) => id !== "c");
    await waitFor(() => expect(readPreference(preferences.terminalOrder, "pavilio")).toEqual(kept));
    expect(result.current.sessions.map((s) => s.id)).toEqual(kept);
  });
});
