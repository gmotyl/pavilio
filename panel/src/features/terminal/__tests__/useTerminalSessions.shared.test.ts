import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetSessionStoreForTests, refreshSessions } from "../sessionStore";
import { useTerminalSessions, type SessionMeta } from "../useTerminalSessions";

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
});
