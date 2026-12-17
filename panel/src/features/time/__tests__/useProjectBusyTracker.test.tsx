import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "@testing-library/react";
import { renderHookWithQuery } from "../../../test-support/queryWrapper";

vi.mock("../../terminal/useAllTerminalSessions", () => ({
  useAllTerminalSessions: vi.fn(),
}));

vi.mock("../../terminal/useTerminalActivityChannel", () => ({
  useAggregateActivityState: vi.fn(),
}));

import { useAllTerminalSessions } from "../../terminal/useAllTerminalSessions";
import { useAggregateActivityState } from "../../terminal/useTerminalActivityChannel";
import { useProjectBusyTracker } from "../useProjectBusyTracker";
import { localISODate } from "../dateLocal";

// Local-time constructor for the fake clock — keeps the test deterministic
// regardless of host timezone.
const NOW = new Date(2026, 4, 25, 12, 0);

const useAllTerminalSessionsMock = useAllTerminalSessions as unknown as ReturnType<
  typeof vi.fn
>;
const useAggregateActivityStateMock = useAggregateActivityState as unknown as ReturnType<
  typeof vi.fn
>;

interface FakeSession {
  id: string;
  project: string;
}

function setSessions(sessions: FakeSession[]): void {
  useAllTerminalSessionsMock.mockReturnValue({
    sessions,
    refresh: vi.fn(),
    reorder: vi.fn(),
    swapOrder: vi.fn(),
  });
}

function setAggregateState(state: "idle" | "busy" | "attention"): void {
  useAggregateActivityStateMock.mockReturnValue({
    state,
    attentionSinceAt: null,
  });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ entry: {} }),
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  setSessions([]);
  setAggregateState("idle");
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("useProjectBusyTracker", () => {
  it("idle baseline — no sessions busy → 0 minutes, no POST", () => {
    setSessions([{ id: "s1", project: "northwind" }]);
    setAggregateState("idle");
    const { result } = renderHookWithQuery(() => useProjectBusyTracker("northwind"));
    expect(result.current.todayMinutes).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("busy starts accumulation → todayMinutes = 15 after debounce", () => {
    setSessions([{ id: "s1", project: "northwind" }]);
    setAggregateState("idle");
    const { result, rerender } = renderHookWithQuery(() =>
      useProjectBusyTracker("northwind"),
    );
    expect(result.current.todayMinutes).toBe(0);
    setAggregateState("busy");
    act(() => {
      rerender();
    });
    // 10s debounce — block does not open until busy persists past the window
    expect(result.current.todayMinutes).toBe(0);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(result.current.todayMinutes).toBe(15);
  });

  it("block close fires POST /api/time/append with busy_block payload", async () => {
    setSessions([{ id: "s1", project: "northwind" }]);
    setAggregateState("idle");
    const { rerender } = renderHookWithQuery(() => useProjectBusyTracker("northwind"));
    // flip to busy → debounce arms; advance 10s so the block actually opens
    setAggregateState("busy");
    act(() => {
      rerender();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    // flip back to idle so no new busy events extend the lock
    setAggregateState("idle");
    act(() => {
      rerender();
    });
    // Advance past the 15-minute lock window; periodic tick (every 60s) will close the block.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16 * 60_000);
    });
    expect(fetchMock).toHaveBeenCalled();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/time/append");
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body as string);
    expect(body.project).toBe("northwind");
    expect(body.entry.type).toBe("busy_block");
    expect(body.entry.minutes).toBe(15);
    expect(body.entry.minutes % 15).toBe(0);
    expect(typeof body.entry.start).toBe("string");
    expect(typeof body.entry.end).toBe("string");
    // Date is the local calendar day the block started — derived from the
    // helper so the assertion can't drift away from production behaviour.
    expect(body.entry.date).toBe(localISODate(new Date(body.entry.start)));
    expect(() => new Date(body.entry.start).toISOString()).not.toThrow();
    expect(() => new Date(body.entry.end).toISOString()).not.toThrow();
  });

  it("busy tracker append invalidates time reads", async () => {
    setSessions([{ id: "s1", project: "northwind" }]);
    setAggregateState("idle");
    const { client, rerender } = renderHookWithQuery(() => useProjectBusyTracker("northwind"));
    const invalidate = vi.spyOn(client, "invalidateQueries");
    setAggregateState("busy");
    act(() => {
      rerender();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    setAggregateState("idle");
    act(() => {
      rerender();
    });
    expect(invalidate).not.toHaveBeenCalled();
    // Past the 15-minute lock the block closes and its busy_block is appended.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16 * 60_000);
    });
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/time/append")).toBe(true);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["time", "northwind"] });
  });

  it("a failed busy_block append does not invalidate time reads", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    setSessions([{ id: "s1", project: "northwind" }]);
    setAggregateState("idle");
    const { client, rerender } = renderHookWithQuery(() => useProjectBusyTracker("northwind"));
    const invalidate = vi.spyOn(client, "invalidateQueries");
    setAggregateState("busy");
    act(() => {
      rerender();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    setAggregateState("idle");
    act(() => {
      rerender();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16 * 60_000);
    });
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/time/append")).toBe(true);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("a failed reset append does not invalidate time reads", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    const { client, result } = renderHookWithQuery(() => useProjectBusyTracker("northwind"));
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await act(async () => {
      await result.current.resetToday();
    });
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/time/append")).toBe(true);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("resetToday clears local minutes and POSTs an audit row", async () => {
    setSessions([{ id: "s1", project: "northwind" }]);
    setAggregateState("idle");
    const { result, rerender } = renderHookWithQuery(() =>
      useProjectBusyTracker("northwind"),
    );
    // accumulate some minutes — flip busy then wait out the 10s debounce
    setAggregateState("busy");
    act(() => {
      rerender();
    });
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(result.current.todayMinutes).toBe(15);
    // flip back to idle so reset isn't immediately re-opened by an active block
    setAggregateState("idle");
    act(() => {
      rerender();
    });
    fetchMock.mockClear();
    await act(async () => {
      await result.current.resetToday();
    });
    expect(result.current.todayMinutes).toBe(0);
    const auditCall = fetchMock.mock.calls.find(
      ([url]) => url === "/api/time/append",
    );
    expect(auditCall).toBeDefined();
    const [, init] = auditCall!;
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body as string);
    expect(body.project).toBe("northwind");
    expect(body.entry.type).toBe("reset");
    // reset.date is the local day the reset was issued — derive from helper.
    expect(body.entry.date).toBe(localISODate(new Date(body.entry.ts)));
    expect(typeof body.entry.ts).toBe("string");
    expect(() => new Date(body.entry.ts).toISOString()).not.toThrow();
  });

  it("a busy session in another project does not advance this project's minutes", () => {
    // sessions belong to project "other"; only its sessions are busy
    setSessions([
      { id: "s-other", project: "other" },
      { id: "s-northwind", project: "northwind" },
    ]);
    // useAggregateActivityState is called with northwind's session IDs only.
    // The mock returns whatever we set, but production code passes ONLY northwind session ids
    // → so a busy "other" session does not affect this hook.
    // We assert this by having the mock return based on the ids it received:
    useAggregateActivityStateMock.mockImplementation((ids: readonly string[]) => {
      // "busy" only when the caller passed an "other" session id
      const hasOther = ids.includes("s-other");
      return {
        state: hasOther ? "busy" : "idle",
        attentionSinceAt: null,
      };
    });
    const { result } = renderHookWithQuery(() => useProjectBusyTracker("northwind"));
    expect(result.current.todayMinutes).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
