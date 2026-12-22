import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../../../lib/query/queryClient";
import { __resetSessionStoreForTests, refreshSessions, TERMINAL_SESSIONS_KEY } from "../sessionStore";
import { TERMINAL_FOCUS_EVENT, useTerminalSessions, type SessionMeta } from "../useTerminalSessions";

// The store's realtime dependency, stubbed so no socket opens.
vi.mock("../../realtime/channel", async () => {
  const actual = await vi.importActual<typeof import("../../realtime/channel")>("../../realtime/channel");
  return {
    REALTIME_RECONNECT_FRAME: actual.REALTIME_RECONNECT_FRAME,
    subscribeRealtime: () => () => {},
  };
});

const session = (id: string, project = "pavilio"): SessionMeta => ({
  id,
  name: `${project}-${id}`,
  project,
  cwd: "/tmp",
  pid: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
});

let body: SessionMeta[] = [];

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, json: async () => body.map((s) => ({ ...s })) })),
  );
});

afterEach(() => {
  __resetSessionStoreForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ids = (list: SessionMeta[]) => list.map((s) => s.id);

describe("useTerminalSessions — follows the shared session list", () => {
  it("shows sessions a restore added to the shared cache without a remount", async () => {
    // The bare panel the restore dialog is offered on.
    body = [];
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(result.current.sessions).toEqual([]);

    // What Restore does after the POST: refresh the tab-wide list.
    body = [session("a"), session("b"), session("m", "motyl")];
    await act(async () => {
      await refreshSessions();
    });

    await waitFor(() => expect(ids(result.current.sessions)).toEqual(["a", "b"]));
  });

  it("another project's change leaves this project's order alone", async () => {
    body = [session("a"), session("b")];
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(ids(result.current.sessions)).toEqual(["a", "b"]));

    act(() => result.current.reorder("b", "a"));
    expect(ids(result.current.sessions)).toEqual(["b", "a"]);
    const before = result.current.sessions;

    body = [session("a"), session("b"), session("m", "motyl")];
    await act(async () => {
      await refreshSessions();
    });

    expect(ids(result.current.sessions)).toEqual(["b", "a"]);
    expect(result.current.sessions).toBe(before);

    // A new session of this project joins at the end of the custom order.
    body = [session("a"), session("b"), session("c"), session("m", "motyl")];
    await act(async () => {
      await refreshSessions();
    });
    await waitFor(() => expect(ids(result.current.sessions)).toEqual(["b", "a", "c"]));
  });

  it("a create whose list frame published first shows the new session once", async () => {
    body = [session("a")];
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(ids(result.current.sessions)).toEqual(["a"]));

    // The POST answer is held; the server's list-change frame goes out before it.
    let answerPost!: () => void;
    const getFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method !== "POST") return (getFetch as typeof fetch)(url, init);
        return new Promise((resolve) => {
          answerPost = () => resolve({ ok: true, status: 200, json: async () => session("c") });
        });
      }),
    );
    let created!: Promise<unknown>;
    act(() => {
      created = result.current.createSession();
    });

    // The frame's GET publishes the new session first.
    body = [session("a"), session("c")];
    await act(async () => {
      await refreshSessions();
    });
    await waitFor(() => expect(ids(result.current.sessions)).toEqual(["a", "c"]));

    await act(async () => {
      answerPost();
      await created;
    });
    expect(ids(result.current.sessions)).toEqual(["a", "c"]);
  });

  it("a shared-list publish does not settle a pending focus", async () => {
    body = [session("a"), session("b")];
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(ids(result.current.sessions)).toEqual(["a", "b"]));
    await waitFor(() => expect(result.current.focusedId).toBe("a"));

    // A run launched elsewhere hands focus to "c", which this list has not
    // fetched yet; the GET that would deliver it is held.
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    act(() => {
      window.dispatchEvent(
        new CustomEvent(TERMINAL_FOCUS_EVENT, { detail: { project: "pavilio", sessionId: "c" } }),
      );
    });
    expect(result.current.focusedId).toBe("c");

    // Meanwhile the shared list publishes an answer that predates the launch:
    // it changes this project's sessions but still lacks "c".
    act(() => {
      queryClient.setQueryData(TERMINAL_SESSIONS_KEY, [session("a"), session("b"), session("d")]);
    });
    await waitFor(() => expect(ids(result.current.sessions)).toEqual(["a", "b", "d"]));

    // Still pending: the adopt effect must not snap focus back to a listed session.
    expect(result.current.focusedId).toBe("c");
  });

  it("a shared-list publish that delivers the pending session settles it", async () => {
    body = [session("a"), session("b")];
    const { result } = renderHook(() => useTerminalSessions("pavilio"));
    await waitFor(() => expect(ids(result.current.sessions)).toEqual(["a", "b"]));
    await waitFor(() => expect(result.current.focusedId).toBe("a"));

    // Focus goes to "c", and the refresh it starts fails.
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(TERMINAL_FOCUS_EVENT, { detail: { project: "pavilio", sessionId: "c" } }),
      );
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(result.current.focusedId).toBe("c");

    // A later shared publish shows "c" ...
    act(() => {
      queryClient.setQueryData(TERMINAL_SESSIONS_KEY, [session("a"), session("b"), session("c")]);
    });
    await waitFor(() => expect(ids(result.current.sessions)).toEqual(["a", "b", "c"]));

    // ... and another drops it when it exits: focus falls back to a live session.
    act(() => {
      queryClient.setQueryData(TERMINAL_SESSIONS_KEY, [session("a"), session("b")]);
    });
    await waitFor(() => expect(ids(result.current.sessions)).toEqual(["a", "b"]));
    await waitFor(() => expect(result.current.focusedId).toBe("a"));
  });
});
