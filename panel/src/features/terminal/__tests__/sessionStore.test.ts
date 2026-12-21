import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REALTIME_RECONNECT_FRAME } from "../../realtime/channel";
import type { SessionMeta } from "../useTerminalSessions";
import { TERMINAL_SESSIONS_KEY } from "../../../lib/query/keys";
import { queryClient } from "../../../lib/query/queryClient";
import {
  __resetSessionStoreForTests,
  getSessions,
  refreshSessions,
  sessionSubscriberCount,
  subscribeSessions,
} from "../sessionStore";

// The store's realtime dependency, stubbed so a test can hand it a frame
// without opening a socket.
const realtime = vi.hoisted(() => {
  const listeners = new Set<(frame: { type: string; path?: string }) => void>();
  return {
    listeners,
    subscribeRealtime(listener: (frame: { type: string; path?: string }) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
});

vi.mock("../../realtime/channel", async () => {
  const actual =
    await vi.importActual<typeof import("../../realtime/channel")>(
      "../../realtime/channel",
    );
  return {
    // The real frame, not a copy of its shape: the store filters on this type,
    // so a stub would keep the filter green after a rename of the wire value.
    REALTIME_RECONNECT_FRAME: actual.REALTIME_RECONNECT_FRAME,
    subscribeRealtime: realtime.subscribeRealtime,
  };
});

/** The broadcast the server sends whenever the session list changes. */
function emitFrame(): void {
  for (const listener of [...realtime.listeners]) {
    listener({ type: "terminal-sessions" });
  }
}

/**
 * What one reconnect actually puts on the channel: the neutral frame, then the
 * file-change one — each published to every listener in turn, as `connect`
 * does it.
 */
function emitReconnect(): void {
  for (const listener of [...realtime.listeners]) {
    listener({ ...REALTIME_RECONNECT_FRAME });
  }
  for (const listener of [...realtime.listeners]) {
    listener({ type: "file-change", path: "" });
  }
}

const session = (id: string, name = id): SessionMeta => ({
  id,
  name,
  project: "pavilio",
  cwd: "/srv/git/pavilio",
  pid: 4242,
  createdAt: "2026-01-01T00:00:00.000Z",
});

let body: SessionMeta[] = [];
let status = 200;
let failure: Error | null = null;

/** Whatever the next fetch should return. A fresh array every time, on purpose. */
function respond(next: SessionMeta[]): void {
  body = next;
  status = 200;
  failure = null;
}

const fetchMock = vi.fn((_url?: string, _init?: RequestInit): Promise<Response> => {
  if (failure) return Promise.reject(failure);
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response);
});

/**
 * The next GET hangs until its signal aborts, then rejects with an AbortError as
 * a real fetch does. Returns a reader for the signal it was handed.
 */
function hangingGet(): { signal: () => AbortSignal } {
  let handed: AbortSignal | undefined;
  fetchMock.mockImplementationOnce(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        handed = init?.signal ?? undefined;
        handed?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")));
      }),
  );
  return {
    signal: () => {
      if (!handed) throw new Error("the hanging GET was never issued, or got no signal");
      return handed;
    },
  };
}

/** Let the in-flight fetch settle without moving the clock. */
const flush = () => vi.advanceTimersByTimeAsync(0);

/** The safety refetch; every real change arrives as a frame. */
const POLL_MS = 60_000;

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  respond([]);
});

afterEach(() => {
  __resetSessionStoreForTests();
  realtime.listeners.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("terminal session store", () => {
  it("fetches once and starts the safety refetch on the first subscriber", async () => {
    expect(fetchMock).not.toHaveBeenCalled();

    subscribeSessions(vi.fn());
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/terminal/sessions", { signal: expect.any(AbortSignal) });

    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("hands fetch the query's signal, which aborts when the GET is cancelled", async () => {
    const hung = hangingGet();
    subscribeSessions(vi.fn());
    await flush();

    const signal = hung.signal();
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);

    await queryClient.cancelQueries({ queryKey: TERMINAL_SESSIONS_KEY, exact: true });
    expect(signal.aborted).toBe(true);
  });

  it("a frame that supersedes a hanging GET aborts it quietly and keeps the last good list", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    respond([session("a"), session("b")]);
    const listener = vi.fn();
    subscribeSessions(listener);
    await flush();
    const loaded = getSessions();
    expect(loaded).toHaveLength(2);

    // The first frame's GET never answers on its own.
    const hung = hangingGet();
    emitFrame();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(hung.signal().aborted).toBe(false);

    // The next frame's refetch cancels it: the cancelled GET rejects with an
    // AbortError, as a real fetch does, and that is no failure to report.
    respond([session("a"), session("b")]);
    emitFrame();
    await flush();
    expect(hung.signal().aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(warn).not.toHaveBeenCalled();
    expect(getSessions()).toBe(loaded);
    expect(listener).toHaveBeenCalledTimes(2); // the empty start, then the list

    warn.mockRestore();
  });

  it("a later subscriber gets the current list without a second fetch", async () => {
    respond([session("a"), session("b")]);
    subscribeSessions(vi.fn());
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const late = vi.fn();
    subscribeSessions(late);

    expect(late).toHaveBeenCalledTimes(1);
    expect(late).toHaveBeenCalledWith(getSessions());
    expect(getSessions()).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // One safety refetch for the tab, not one per subscriber.
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("one refetch per realtime frame regardless of subscriber count", async () => {
    subscribeSessions(vi.fn());
    subscribeSessions(vi.fn());
    subscribeSessions(vi.fn());
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    emitFrame();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    emitFrame();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("one refetch per reconnect, not one per reconnect frame", async () => {
    // A reconnect publishes two frames. Both reach the store's listener; only
    // the neutral one refetches. The realtime bridge, not mounted here, also
    // sees both: `sessionStore.bridge.test.ts` pins that it stays out of it.
    subscribeSessions(vi.fn());
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    emitReconnect();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("one refetch per safety tick", async () => {
    subscribeSessions(vi.fn());
    subscribeSessions(vi.fn());
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("republishes the same array reference when the id sequence is unchanged", async () => {
    respond([session("a"), session("b")]);
    const listener = vi.fn();
    subscribeSessions(listener);
    await flush();

    const loaded = getSessions();
    expect(loaded).toHaveLength(2);
    expect(listener).toHaveBeenCalledTimes(2); // the empty start, then the list

    // A brand-new payload equal in value to the one already held.
    respond([session("a"), session("b")]);
    await refreshSessions();

    expect(getSessions()).toBe(loaded);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("republishes the same array reference when a todo-linked session is unchanged", async () => {
    // A fresh `todo` object arrives with every payload, equal in value only.
    const linked = (id: string, taskId = "6j9g"): SessionMeta => ({
      ...session(id),
      todo: { project: "pavilio", taskId },
    });
    respond([linked("a"), session("b")]);
    const listener = vi.fn();
    subscribeSessions(listener);
    await flush();

    const loaded = getSessions();
    expect(listener).toHaveBeenCalledTimes(2);

    respond([linked("a"), session("b")]);
    await refreshSessions();

    expect(getSessions()).toBe(loaded);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("publishes a new list when a session's todo link changes", async () => {
    const linked = (id: string, taskId: string): SessionMeta => ({
      ...session(id),
      todo: { project: "pavilio", taskId },
    });
    respond([linked("a", "6j9g"), session("b")]);
    const listener = vi.fn();
    subscribeSessions(listener);
    await flush();
    const loaded = getSessions();

    respond([linked("a", "7k0h"), session("b")]);
    await refreshSessions();

    expect(getSessions()).not.toBe(loaded);
    expect(getSessions()[0].todo).toEqual({ project: "pavilio", taskId: "7k0h" });
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("publishes a new list when a session is added, removed or reordered", async () => {
    respond([session("a"), session("b")]);
    const listener = vi.fn();
    subscribeSessions(listener);
    await flush();
    expect(listener).toHaveBeenCalledTimes(2);

    respond([session("a"), session("b"), session("c")]); // added
    await refreshSessions();
    expect(listener).toHaveBeenCalledTimes(3);
    expect(getSessions().map((s) => s.id)).toEqual(["a", "b", "c"]);

    respond([session("a"), session("c")]); // removed
    await refreshSessions();
    expect(listener).toHaveBeenCalledTimes(4);
    expect(getSessions().map((s) => s.id)).toEqual(["a", "c"]);

    respond([session("c"), session("a")]); // reordered
    await refreshSessions();
    expect(listener).toHaveBeenCalledTimes(5);
    expect(getSessions().map((s) => s.id)).toEqual(["c", "a"]);
  });

  it("publishes a new list when a session is renamed", async () => {
    respond([session("a", "pavilio-1"), session("b", "pavilio-2")]);
    const listener = vi.fn();
    subscribeSessions(listener);
    await flush();
    const loaded = getSessions();
    expect(listener).toHaveBeenCalledTimes(2);

    // Same ids, same order, one changed field.
    respond([session("a", "release"), session("b", "pavilio-2")]);
    await refreshSessions();

    expect(listener).toHaveBeenCalledTimes(3);
    expect(getSessions()).not.toBe(loaded);
    expect(getSessions()[0].name).toBe("release");
    expect(listener).toHaveBeenLastCalledWith(getSessions());
  });

  it("keeps the previous list when the server returns a non-array", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    respond([session("a")]);
    const listener = vi.fn();
    subscribeSessions(listener);
    await flush();
    const loaded = getSessions();
    expect(listener).toHaveBeenCalledTimes(2);

    // A 200 carrying an error object rather than a list. This does not throw on
    // the way in, so without the guard the object is cached and published and
    // every consumer's `sessions.map(...)` breaks during render.
    body = { error: "boom" } as unknown as SessionMeta[];
    await refreshSessions();

    expect(getSessions()).toBe(loaded);
    expect(Array.isArray(getSessions())).toBe(true);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);

    // And it recovers on the next good response rather than staying wedged.
    respond([session("a"), session("b")]);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(getSessions()).toHaveLength(2);
    expect(listener).toHaveBeenCalledTimes(3);

    warn.mockRestore();
  });

  it("keeps the previous list when the fetch fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    respond([session("a")]);
    const listener = vi.fn();
    subscribeSessions(listener);
    await flush();
    const loaded = getSessions();
    expect(listener).toHaveBeenCalledTimes(2);

    status = 500; // the server answered, badly
    await refreshSessions();
    expect(getSessions()).toBe(loaded);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);

    failure = new Error("network down"); // and then did not answer at all
    await refreshSessions();
    expect(getSessions()).toBe(loaded);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(2);

    // The safety refetch survives a failed fetch and recovers on the next one.
    respond([session("a"), session("b")]);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(getSessions()).toHaveLength(2);
    expect(listener).toHaveBeenCalledTimes(3);

    warn.mockRestore();
  });

  it("keeps delivering to the other subscribers when one throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const throws = vi.fn(() => {
      throw new Error("subscriber boom");
    });
    const good = vi.fn();

    // The thrower goes first on purpose: `subscribeSessions` notifies before it
    // starts, so a throw escaping that immediate call would leave the store
    // never fetching and never refetching — deaf for the whole tab.
    expect(() => subscribeSessions(throws)).not.toThrow();
    subscribeSessions(good);

    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    respond([session("a"), session("b")]);
    await refreshSessions();

    expect(throws).toHaveBeenCalledTimes(2); // the empty start, then the list
    expect(good).toHaveBeenLastCalledWith(getSessions());
    expect(getSessions()).toHaveLength(2);
    expect(warn).toHaveBeenCalled();

    // The store survives the failure: the safety refetch still runs and delivers.
    respond([session("a")]);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(good).toHaveBeenLastCalledWith(getSessions());
    expect(getSessions()).toHaveLength(1);

    warn.mockRestore();
  });

  it("ignores a superseded fetch that lands after a newer one", async () => {
    // Two loads in flight at once is routine — a refresh lands on top of the
    // first load or a frame's refetch — so the store must honour the last request
    // *issued*, not the last one to resolve.
    const pending: ((list: SessionMeta[]) => void)[] = [];
    const deferred = () =>
      new Promise<Response>((resolve) => {
        pending.push((list) =>
          resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve(list),
          } as unknown as Response),
        );
      });
    fetchMock.mockImplementationOnce(deferred).mockImplementationOnce(deferred);

    subscribeSessions(vi.fn()); // the initial load
    const refreshed = refreshSessions(); // issued on top of it
    expect(pending).toHaveLength(2);

    pending[1]([session("a"), session("b")]); // the newer request answers first
    await flush();
    expect(getSessions().map((s) => s.id)).toEqual(["a", "b"]);

    pending[0]([session("a")]); // and the older one, now stale, second
    await refreshed;
    await flush();

    expect(getSessions().map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("the test reset fences a load already in flight", async () => {
    let land!: (list: SessionMeta[]) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          land = (list) =>
            resolve({
              ok: true,
              status: 200,
              json: () => Promise.resolve(list),
            } as unknown as Response);
        }),
    );

    const listener = vi.fn();
    subscribeSessions(listener);
    listener.mockClear(); // the immediate call with the empty starting list

    __resetSessionStoreForTests();

    // The response the reset was supposed to have fenced off.
    land([session("a")]);
    await flush();

    expect(getSessions()).toEqual([]);
    expect(listener).not.toHaveBeenCalled();
  });

  it("keeps refetching after the last subscriber leaves", async () => {
    respond([session("a")]);
    const unsubscribe = subscribeSessions(vi.fn());
    await flush();
    expect(sessionSubscriberCount()).toBe(1);

    unsubscribe();

    // The unsubscribe drops the listener; it does not merely stop it being useful.
    expect(sessionSubscriberCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getSessions()).toHaveLength(1);

    // And a fresh subscriber joins the still-running store, no second refetch timer.
    const late = vi.fn();
    subscribeSessions(late);
    expect(late).toHaveBeenCalledWith(getSessions());
    expect(sessionSubscriberCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("refreshSessions resolves after subscribers are updated", async () => {
    respond([session("a")]);
    const seen: SessionMeta[][] = [];
    subscribeSessions((list) => {
      seen.push(list);
    });
    await flush();
    expect(seen).toHaveLength(2);

    respond([session("a"), session("b")]);
    await refreshSessions();

    // Already delivered by the time the promise resolves — not a tick later.
    expect(seen).toHaveLength(3);
    expect(seen[2]).toBe(getSessions());
    expect(seen[2]).toHaveLength(2);
  });

  it("the test reset clears the list, subscribers and safety refetch", async () => {
    respond([session("a")]);
    const listener = vi.fn();
    subscribeSessions(listener);
    await flush();
    expect(getSessions()).toHaveLength(1);

    __resetSessionStoreForTests();

    expect(getSessions()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(realtime.listeners.size).toBe(0);

    listener.mockClear();
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(fetchMock).not.toHaveBeenCalled();

    // The cleared subscriber does not come back with the next store.
    respond([session("b")]);
    subscribeSessions(vi.fn());
    await flush();
    expect(listener).not.toHaveBeenCalled();
  });
});
