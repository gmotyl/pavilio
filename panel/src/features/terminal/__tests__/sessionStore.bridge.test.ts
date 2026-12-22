import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../../../lib/query/queryClient";
import { startRealtimeBridge } from "../../../lib/query/realtimeBridge";
import { REALTIME_RECONNECT_FRAME } from "../../realtime/channel";
import { __resetSessionStoreForTests, subscribeSessions } from "../sessionStore";

// The store and the realtime bridge both listen to the channel in the real app.
// This stub stands in for the channel so both can be mounted side by side.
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

/** One frame to every listener in turn, as the channel's `publish` does. */
function publish(frame: { type: string; [key: string]: unknown }): void {
  for (const listener of [...realtime.listeners]) listener(frame);
}

/** Exactly what the channel publishes on reopen: the neutral frame, then the synthetic file-change. */
function publishReconnect(): void {
  publish({ ...REALTIME_RECONNECT_FRAME });
  publish({ type: "file-change", path: "" });
}

const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
  Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) } as unknown as Response),
);

const settle = () => vi.advanceTimersByTimeAsync(0);

let stopBridge: (() => void) | null = null;

beforeEach(async () => {
  vi.useFakeTimers();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  stopBridge = startRealtimeBridge(queryClient, realtime.subscribeRealtime);
  subscribeSessions(vi.fn());
  await settle();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fetchMock.mockClear();
});

afterEach(() => {
  stopBridge?.();
  stopBridge = null;
  __resetSessionStoreForTests();
  realtime.listeners.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("terminal session store with the realtime bridge mounted", () => {
  it("a reconnect costs exactly one session-list GET", async () => {
    publishReconnect();
    await settle();
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a file-change for a real path costs no session-list GET", async () => {
    publish({ type: "file-change", path: "pavilio/PROJECT.md" });
    await settle();
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a terminal-sessions frame costs exactly one session-list GET", async () => {
    publish({ type: "terminal-sessions" });
    await settle();
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
