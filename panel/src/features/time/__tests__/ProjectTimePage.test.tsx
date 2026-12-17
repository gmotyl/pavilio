import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { screen, fireEvent, act, waitFor, within } from "@testing-library/react";
import { renderWithQuery } from "../../../test-support/queryWrapper";
import { MemoryRouter, Route, Routes } from "react-router-dom";

vi.mock("../../terminal/useAllTerminalSessions", () => ({
  useAllTerminalSessions: () => ({
    // The TimeTrackingProvider mounts a tracker slot per project present in
    // sessions, so the test page needs at least one "northwind" session for
    // resetToday to dispatch through the provider.
    sessions: [
      {
        id: "s1",
        project: "northwind",
        name: "t1",
        cwd: "",
        pid: 0,
        createdAt: "",
      },
    ],
    refresh: vi.fn(),
    reorder: vi.fn(),
    swapOrder: vi.fn(),
  }),
}));

vi.mock("../../terminal/useTerminalActivityChannel", () => ({
  useAggregateActivityState: () => ({ state: "idle", attentionSinceAt: null }),
}));

import { ProjectTimePage } from "../ProjectTimePage";
import { TimeTrackingProvider } from "../TimeTrackingProvider";

let fetchMock: ReturnType<typeof vi.fn>;

function renderPage() {
  return renderWithQuery(
    <TimeTrackingProvider>
      <MemoryRouter initialEntries={["/project/northwind/time"]}>
        <Routes>
          <Route path="/project/:name/time" element={<ProjectTimePage />} />
        </Routes>
      </MemoryRouter>
    </TimeTrackingProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-05-25T12:00:00Z"));
  fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ entries: [], totals: { busyMinutes: 0, manualMinutes: 0 } }),
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("ProjectTimePage", () => {
  it("renders the project name in the header", () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "northwind · Time",
    );
  });

  it("renders the today overline and the reset button", () => {
    renderPage();
    expect(screen.getByText(/Today ·/)).toBeInTheDocument();
    expect(screen.getByTestId("time-reset-today")).toBeInTheDocument();
  });

  it("clicking Reset today calls window.confirm and triggers reset on confirmation", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderPage();
    await act(async () => {
      fireEvent.click(screen.getByTestId("time-reset-today"));
    });
    expect(confirmSpy).toHaveBeenCalledWith("Reset today's time for northwind?");
    const auditCall = fetchMock.mock.calls.find(
      ([url, init]) =>
        url === "/api/time/append" && init?.method === "POST",
    );
    expect(auditCall).toBeDefined();
    const body = JSON.parse(auditCall![1].body as string);
    expect(body.project).toBe("northwind");
    expect(body.entry.type).toBe("reset");
    expect(body.entry.date).toBe("2026-05-25");
  });

  it("does not POST when the user cancels the confirm dialog", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderPage();
    await act(async () => {
      fireEvent.click(screen.getByTestId("time-reset-today"));
    });
    expect(confirmSpy).toHaveBeenCalled();
    const auditCall = fetchMock.mock.calls.find(
      ([url, init]) =>
        url === "/api/time/append" && init?.method === "POST",
    );
    expect(auditCall).toBeUndefined();
  });

  it("renders the manual entry form, reset button, and report block", async () => {
    renderPage();
    expect(screen.getByTestId("time-manual-entry-save")).toBeInTheDocument();
    expect(screen.getByTestId("time-reset-today")).toBeInTheDocument();
    expect(screen.getByTestId("time-report-period")).toBeInTheDocument();
  });

  it("time page requests today once", async () => {
    vi.useRealTimers();
    renderPage();
    await waitFor(() => expect(screen.getByText("No entries yet.")).toBeInTheDocument());
    const todayCalls = fetchMock.mock.calls.filter(
      ([url]) => typeof url === "string" && url.startsWith("/api/time/today"),
    );
    expect(todayCalls).toHaveLength(1);
  });

  it("editing an entry refreshes today and the report", async () => {
    vi.useRealTimers();
    // The server's answers follow the stored entry: 90 minutes until the PATCH lands, then 45.
    let minutes = 90;
    const entry = () => ({ id: "a1", type: "manual", date: "2026-05-25", minutes, note: "PR review" });
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith("/api/time/entry/") && init?.method === "PATCH") {
        minutes = JSON.parse(init.body as string).patch.minutes;
        return { ok: true, json: async () => ({ entry: entry() }) };
      }
      if (url.startsWith("/api/time/today"))
        return { ok: true, json: async () => ({ entries: [entry()], totals: { busyMinutes: 0, manualMinutes: minutes } }) };
      if (url.startsWith("/api/time/range"))
        return { ok: true, json: async () => ({ entries: [{ date: "2026-05-25", minutes, note: "PR review" }] }) };
      return { ok: true, json: async () => ({}) };
    });
    renderPage();
    await waitFor(() => expect(screen.getByText("1h 30m")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText(/1 entry · 1:30/)).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("time-entry-edit"));
    // The manual entry form has a duration field of the same name: take the row's.
    const row = within(screen.getByTestId("time-entry-edit-save").closest("form")!);
    fireEvent.change(row.getByLabelText("Duration (HH:MM or minutes)"), { target: { value: "0:45" } });
    fireEvent.click(screen.getByTestId("time-entry-edit-save"));

    await waitFor(() => expect(screen.getByText("45m")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText(/1 entry · 0:45/)).toBeInTheDocument());
  });

  it("refreshes EntriesList after the manual entry form saves", async () => {
    vi.useRealTimers();
    renderPage();

    await waitFor(() => {
      const calls = fetchMock.mock.calls.filter(
        ([url]) => typeof url === "string" && url.startsWith("/api/time/today"),
      );
      expect(calls.length).toBeGreaterThan(0);
    });
    const initialTodayCalls = fetchMock.mock.calls.filter(
      ([url]) => typeof url === "string" && url.startsWith("/api/time/today"),
    ).length;

    const durationInput = screen.getByLabelText(
      "Duration (HH:MM or minutes)",
    ) as HTMLInputElement;
    fireEvent.change(durationInput, { target: { value: "30" } });
    fireEvent.click(screen.getByTestId("time-manual-entry-save"));

    await waitFor(() => {
      const todayCalls = fetchMock.mock.calls.filter(
        ([url]) => typeof url === "string" && url.startsWith("/api/time/today"),
      ).length;
      expect(todayCalls).toBeGreaterThan(initialTodayCalls);
    });
  });
});
