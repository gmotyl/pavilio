import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REALTIME_RECONNECT_FRAME } from "../../realtime/channel";
import { useTerminalSessions, type SessionMeta } from "../useTerminalSessions";
import {
  __resetSessionStoreForTests,
  getSessions,
  refreshSessions,
  subscribeSessions,
} from "../sessionStore";

// The store's realtime dependency, stubbed so a test can hand it a frame
// without opening a socket.
const realtime = vi.hoisted(() => {
  const listeners = new Set<(frame: { type: string }) => void>();
  return {
    listeners,
    subscribeRealtime(listener: (frame: { type: string }) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
});

vi.mock("../../realtime/channel", async () => {
  const actual =
    await vi.importActual<typeof import("../../realtime/channel")>("../../realtime/channel");
  return {
    REALTIME_RECONNECT_FRAME: actual.REALTIME_RECONNECT_FRAME,
    subscribeRealtime: realtime.subscribeRealtime,
  };
});

function emit(frame: { type: string; [key: string]: unknown }): void {
  for (const listener of [...realtime.listeners]) listener(frame);
}

const session = (id: string, project = "pavilio"): SessionMeta => ({
  id,
  name: `${project}-${id}`,
  project,
  cwd: "/srv/git/pavilio",
  pid: 4242,
  createdAt: "2026-01-01T00:00:00.000Z",
});

let body: SessionMeta[] = [];

const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
  Promise.resolve({
    ok: true,
    status: 200,
    // A fresh array every time: equality must be by value, never by reference.
    json: () => Promise.resolve(body.map((s) => ({ ...s }))),
  } as unknown as Response),
);

/** GETs of the session list, the only requests these tests count. */
const listGets = () =>
  fetchMock.mock.calls.filter(
    ([url, init]) => url === "/api/terminal/sessions" && (!init?.method || init.method === "GET"),
  ).length;

const SAFETY_MS = 60_000;

describe("terminal session list over TanStack Query", () => {
  describe("store (fake clock)", () => {
    const flush = () => vi.advanceTimersByTimeAsync(0);

    beforeEach(() => {
      vi.useFakeTimers();
      fetchMock.mockClear();
      vi.stubGlobal("fetch", fetchMock);
      body = [session("a")];
    });

    afterEach(() => {
      __resetSessionStoreForTests();
      realtime.listeners.clear();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it("refetches on terminal-sessions frame", async () => {
      subscribeSessions(vi.fn());
      await flush();
      expect(listGets()).toBe(1);

      body = [session("a"), session("b")];
      emit({ type: "terminal-sessions" });
      await flush();
      expect(listGets()).toBe(2);
      expect(getSessions().map((s) => s.id)).toEqual(["a", "b"]);

      // A reconnect may have missed a broadcast, so it refetches too — once.
      emit({ ...REALTIME_RECONNECT_FRAME });
      await flush();
      expect(listGets()).toBe(3);
    });

    it("a frame during the held first load refetches once after it settles", async () => {
      // The first GET captured its (stale) answer before the change; the frame
      // arrives while that answer is still on its way.
      let release!: () => void;
      const stale = [session("a")];
      fetchMock.mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            release = () =>
              resolve({
                ok: true,
                status: 200,
                json: () => Promise.resolve(stale.map((s) => ({ ...s }))),
              } as unknown as Response);
          }),
      );
      subscribeSessions(vi.fn());
      await flush();
      expect(listGets()).toBe(1);

      body = [session("a"), session("b")];
      emit({ type: "terminal-sessions" });
      emit({ type: "terminal-sessions" });
      await flush();
      // Still the one held request: TanStack joins a first load rather than restarting it.
      expect(listGets()).toBe(1);

      release();
      await flush();
      await flush();
      // Exactly one follow-up, however many frames arrived while it was held.
      expect(listGets()).toBe(2);
      expect(getSessions().map((s) => s.id)).toEqual(["a", "b"]);
    });

    it("ignores unrelated realtime frames", async () => {
      subscribeSessions(vi.fn());
      await flush();
      expect(listGets()).toBe(1);

      emit({ type: "file-change", path: "pavilio/STATUS.md" });
      emit({ type: "file-change", event: "reconnect", path: "" });
      emit({ type: "git-change" });
      emit({ type: "speech" });
      await flush();

      expect(listGets()).toBe(1);
    });

    it("safety refetch after 60 seconds", async () => {
      subscribeSessions(vi.fn());
      await flush();
      expect(listGets()).toBe(1);

      // No 8 s poll any more.
      await vi.advanceTimersByTimeAsync(SAFETY_MS - 1_000);
      expect(listGets()).toBe(1);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(listGets()).toBe(2);
    });

    it("unchanged list does not notify subscribers", async () => {
      body = [{ ...session("a"), todo: { project: "pavilio", taskId: "6j9g" } }, session("b")];
      const listener = vi.fn();
      subscribeSessions(listener);
      await flush();
      const loaded = getSessions();
      expect(listener).toHaveBeenCalledTimes(2); // the empty start, then the list

      emit({ type: "terminal-sessions" });
      await flush();
      await refreshSessions();
      await vi.advanceTimersByTimeAsync(SAFETY_MS);

      expect(listGets()).toBe(4);
      expect(getSessions()).toBe(loaded);
      expect(listener).toHaveBeenCalledTimes(2);
    });
  });

  describe("consumers (real clock)", () => {
    beforeEach(() => {
      fetchMock.mockClear();
      vi.stubGlobal("fetch", fetchMock);
      body = [session("a"), session("b"), session("m", "motyl"), session("t", "anytts")];
    });

    afterEach(() => {
      __resetSessionStoreForTests();
      realtime.listeners.clear();
      vi.unstubAllGlobals();
    });

    it("dedupes concurrent consumers into one request", async () => {
      const listener = vi.fn();
      subscribeSessions(listener);
      const first = renderHook(() => useTerminalSessions("pavilio"));
      const second = renderHook(() => useTerminalSessions("motyl"));
      const third = renderHook(() => useTerminalSessions("anytts"));

      await waitFor(() => expect(first.result.current.sessions).toHaveLength(2));
      await waitFor(() => expect(second.result.current.sessions.map((s) => s.id)).toEqual(["m"]));
      await waitFor(() => expect(third.result.current.sessions.map((s) => s.id)).toEqual(["t"]));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });

      expect(getSessions()).toHaveLength(4);
      expect(listGets()).toBe(1);
    });
  });
});
