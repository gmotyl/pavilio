import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import { renderWithQuery } from "../../../test-support/queryWrapper";
import { EntriesList } from "../EntriesList";

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("EntriesList", () => {
  it("renders empty state when no entries", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ entries: [], totals: { busyMinutes: 0, manualMinutes: 0 } }),
    }) as unknown as typeof fetch;
    renderWithQuery(<EntriesList project="northwind" />);
    await waitFor(() => expect(screen.getByText("No entries yet.")).toBeInTheDocument());
  });

  it("shows only manual entries in the list (busy_blocks/resets are filtered out)", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        entries: [
          { id: "a", type: "manual", date: "2026-05-25", minutes: 90, note: "PR review" },
          { id: "b", type: "busy_block", date: "2026-05-25", start: "2026-05-25T14:00:00Z", end: "2026-05-25T14:30:00Z", minutes: 30 },
          { id: "c", type: "reset", date: "2026-05-25", ts: "2026-05-25T12:00:00Z" },
        ],
        totals: { busyMinutes: 30, manualMinutes: 90 },
      }),
    }) as unknown as typeof fetch;
    renderWithQuery(<EntriesList project="northwind" />);
    await waitFor(() => expect(screen.getByText("PR review")).toBeInTheDocument());
    // No more inline totals header — that lives in the page hero now
    expect(screen.queryByText(/Manual:/)).toBeNull();
    expect(screen.queryByText(/Auto-tracked:/)).toBeNull();
    // [manual]/[auto] tags are gone
    expect(screen.queryByText("[manual]")).toBeNull();
    expect(screen.queryByText("[auto]")).toBeNull();
    // busy_block entry should NOT render as a list row (time-range absent)
    expect(screen.queryByText(/14:00.*14:30/)).toBeNull();
    // reset entries shouldn't appear visually
    expect(screen.queryByText(/reset/i)).toBeNull();
  });

  it("re-fetches when the project's time reads are invalidated", async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ entries: [], totals: { busyMinutes: 0, manualMinutes: 0 } }),
    }) as unknown as typeof fetch;
    globalThis.fetch = fetchSpy;
    const { client } = renderWithQuery(<EntriesList project="northwind" />);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    await act(() => client.invalidateQueries({ queryKey: ["time", "northwind"] }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
  });
});
