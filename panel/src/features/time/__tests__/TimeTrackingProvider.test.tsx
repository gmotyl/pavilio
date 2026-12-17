import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "@testing-library/react";
import { renderWithQuery } from "../../../test-support/queryWrapper";

vi.mock("../../terminal/useAllTerminalSessions", () => ({
  useAllTerminalSessions: vi.fn(),
}));

vi.mock("../../terminal/useTerminalActivityChannel", () => ({
  useAggregateActivityState: vi.fn(),
}));

import { useAllTerminalSessions } from "../../terminal/useAllTerminalSessions";
import { useAggregateActivityState } from "../../terminal/useTerminalActivityChannel";
import {
  TimeTrackingProvider,
  useProjectTodayMinutes,
} from "../TimeTrackingProvider";

const NOW = new Date(2026, 4, 26, 10, 0);

const useAllTerminalSessionsMock =
  useAllTerminalSessions as unknown as ReturnType<typeof vi.fn>;
const useAggregateActivityStateMock =
  useAggregateActivityState as unknown as ReturnType<typeof vi.fn>;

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
  // Default: per-project busy state lookup returns idle.
  useAggregateActivityStateMock.mockReturnValue({
    state: "idle",
    attentionSinceAt: null,
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

function Probe({ project, onValue }: { project: string; onValue: (m: number) => void }) {
  const { todayMinutes } = useProjectTodayMinutes(project);
  onValue(todayMinutes);
  return null;
}

describe("TimeTrackingProvider", () => {
  it("mounts a tracker for every project with an active session", () => {
    setSessions([
      { id: "s1", project: "northwind" },
      { id: "s2", project: "ch" },
    ]);

    const northwindSeen: number[] = [];
    const chSeen: number[] = [];

    renderWithQuery(
      <TimeTrackingProvider>
        <Probe project="northwind" onValue={(m) => northwindSeen.push(m)} />
        <Probe project="ch" onValue={(m) => chSeen.push(m)} />
      </TimeTrackingProvider>,
    );

    // Both projects' slots mounted → both report initial 0m.
    expect(northwindSeen.at(-1)).toBe(0);
    expect(chSeen.at(-1)).toBe(0);
  });

  it("picks up projects from localStorage even when no live session exists", () => {
    localStorage.setItem(
      "pavilio.time.ch",
      JSON.stringify({
        date: "2026-05-26",
        closedMinutes: 30,
        open: null,
      }),
    );
    setSessions([]);

    const seen: number[] = [];

    renderWithQuery(
      <TimeTrackingProvider>
        <Probe project="ch" onValue={(m) => seen.push(m)} />
      </TimeTrackingProvider>,
    );

    expect(seen.at(-1)).toBe(30);
  });

  /**
   * The scan discovers projects by the accumulator's own `pavilio.time.`
   * prefix, and two migrated preferences used to be written under it. The
   * migration deliberately ORPHANS old raw keys rather than deleting them, so
   * both still sit in every browser that ran an earlier build — an unskipped
   * one is scanned as a project, and the slot that mounts for it writes
   * accumulator JSON straight over the key. That is not hypothetical: it is
   * how the real storage dump came to hold an accumulator object under
   * `…resetAutoOnSave`, a boolean flag.
   */
  it("discovers real accumulator projects and no phantoms, leaving orphaned preference keys intact", () => {
    localStorage.setItem(
      "pavilio.time.ch",
      JSON.stringify({ date: "2026-05-26", closedMinutes: 30, open: null }),
    );
    localStorage.setItem(
      "pavilio.time.report.ch",
      JSON.stringify({ period: "last-week" }),
    );
    localStorage.setItem("pavilio.time.form.ch.resetAutoOnSave", "true");
    setSessions([]);

    const seen: number[] = [];

    renderWithQuery(
      <TimeTrackingProvider>
        <Probe project="ch" onValue={(m) => seen.push(m)} />
      </TimeTrackingProvider>,
    );

    // The real accumulator project is still found.
    expect(seen.at(-1)).toBe(30);
    // And neither orphan was adopted as a project and overwritten.
    expect(localStorage.getItem("pavilio.time.form.ch.resetAutoOnSave")).toBe(
      "true",
    );
    expect(
      JSON.parse(localStorage.getItem("pavilio.time.report.ch") as string),
    ).toEqual({ period: "last-week" });
  });

  it("ignores pavilio.time.report.* pref blobs when scanning", () => {
    localStorage.setItem(
      "pavilio.time.report.ch",
      JSON.stringify({ format: "detailed-text" }),
    );
    setSessions([]);

    const seen: number[] = [];

    renderWithQuery(
      <TimeTrackingProvider>
        <Probe project="ch" onValue={(m) => seen.push(m)} />
      </TimeTrackingProvider>,
    );

    // No accumulator entry for "ch" → consumer reads 0.
    expect(seen.at(-1)).toBe(0);
  });

  it("clears a project's entry when its slot unmounts", () => {
    // Seed LS so the slot reports a non-zero minute count while mounted.
    localStorage.setItem(
      "pavilio.time.ch",
      JSON.stringify({ date: "2026-05-26", closedMinutes: 30, open: null }),
    );
    setSessions([{ id: "s1", project: "ch" }]);

    const seen: number[] = [];

    const { rerender } = renderWithQuery(
      <TimeTrackingProvider>
        <Probe project="ch" onValue={(m) => seen.push(m)} />
      </TimeTrackingProvider>,
    );

    expect(seen.at(-1)).toBe(30);

    // Drop both the session and the LS entry — trackedProjects recomputes
    // to [] → slot unmounts → cleanup deletes ch from minutesByProject.
    localStorage.removeItem("pavilio.time.ch");
    setSessions([]);
    rerender(
      <TimeTrackingProvider>
        <Probe project="ch" onValue={(m) => seen.push(m)} />
      </TimeTrackingProvider>,
    );

    expect(seen.at(-1)).toBe(0);
  });

  it("returns 0 + noop reset when used outside the provider", async () => {
    const seen: number[] = [];

    function ResetProbe() {
      const { todayMinutes, resetToday } = useProjectTodayMinutes("northwind");
      seen.push(todayMinutes);
      // Should not throw when called.
      void resetToday();
      return null;
    }

    renderWithQuery(<ResetProbe />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(seen.at(-1)).toBe(0);
  });
});
