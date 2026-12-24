import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, fireEvent, waitFor, act } from "@testing-library/react";
import { renderWithQuery } from "../../../test-support/queryWrapper";
import { ReportBlock } from "../ReportBlock";
import { preferences } from "../../../preferences/declarations";
import { readPreference } from "../../../preferences/store";

/** The report options, as the preference store now holds them. */
const storedPrefs = (project: string) =>
  readPreference(preferences.timeReport, project);

const FIXTURE_ENTRIES = [
  { date: "2026-05-19", minutes: 75, note: "alpha" },
  { date: "2026-05-19", minutes: 60, note: "beta" },
  { date: "2026-05-20", minutes: 30, note: "gamma" },
];

const mockFetchEntries = (entries: { date: string; minutes: number; note?: string }[]) => {
  (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
    ok: true,
    json: async () => ({ entries }),
  } as Response);
};

const flushFetch = async () => {
  await waitFor(() =>
    expect((global.fetch as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(0),
  );
  // allow the .then setState to flush
  await act(async () => {
    await Promise.resolve();
  });
};

describe("ReportBlock", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    localStorage.clear();
    global.fetch = vi.fn();
    mockFetchEntries(FIXTURE_ENTRIES);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("renders three controls + Copy + Download buttons", async () => {
    renderWithQuery(<ReportBlock project="northwind" projectLabel="Northwind" />);
    await flushFetch();

    expect(screen.getByTestId("time-report-period")).toBeInTheDocument();
    expect(screen.getByTestId("time-report-format")).toBeInTheDocument();
    expect(screen.getByTestId("time-report-detail")).toBeInTheDocument();
    expect(screen.getByTestId("time-report-copy")).toBeInTheDocument();
    expect(screen.getByTestId("time-report-csv")).toBeInTheDocument();
  });

  it("format toggle updates preview from text to markdown", async () => {
    renderWithQuery(<ReportBlock project="northwind" projectLabel="Northwind" />);
    await flushFetch();

    // Default format=text shows the note inline (awaited: under load the answer lands later)
    expect(await screen.findByText(/alpha/)).toBeInTheDocument();

    const formatSelect = screen.getByTestId("time-report-format") as HTMLSelectElement;
    fireEvent.change(formatSelect, { target: { value: "markdown" } });

    // Markdown has the table header `| Date |`
    expect(screen.getByText(/\| Date \|/)).toBeInTheDocument();
  });

  it("detail toggle updates preview to daily rollup", async () => {
    renderWithQuery(<ReportBlock project="northwind" projectLabel="Northwind" />);
    await flushFetch();

    const detailSelect = screen.getByTestId("time-report-detail") as HTMLSelectElement;
    fireEvent.change(detailSelect, { target: { value: "daily" } });

    // 75 + 60 = 135 minutes -> 2:15
    expect(screen.getByText(/2:15/)).toBeInTheDocument();
  });

  it("persists prefs to the project's preferences", async () => {
    renderWithQuery(<ReportBlock project="northwind" projectLabel="Northwind" />);
    await flushFetch();

    const periodSelect = screen.getByTestId("time-report-period") as HTMLSelectElement;
    fireEvent.change(periodSelect, { target: { value: "last-week" } });

    await waitFor(() => {
      expect(storedPrefs("northwind").period).toBe("last-week");
    });
  });

  it("Copy calls clipboard.writeText with formatted text", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: { writeText },
    });
    // copyToClipboard only uses the async clipboard API in secure contexts
    Object.defineProperty(window, "isSecureContext", {
      value: true,
      configurable: true,
    });

    renderWithQuery(<ReportBlock project="northwind" projectLabel="Northwind" />);
    await flushFetch();
    // Under load the answer lands later, and Copy takes what is on screen.
    expect(await screen.findByText(/alpha/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("time-report-copy"));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const arg = writeText.mock.calls[0][0] as string;
    expect(arg).toContain("Northwind");
    expect(arg).toContain("alpha");
  });

  it("defaults to this-week when no prefs are stored", async () => {
    renderWithQuery(<ReportBlock project="northwind" projectLabel="Northwind" />);
    await flushFetch();

    const periodSelect = screen.getByTestId("time-report-period") as HTMLSelectElement;
    expect(periodSelect.value).toBe("this-week");
  });

  it("shows empty-state hint when range returns no entries", async () => {
    mockFetchEntries([]);
    renderWithQuery(<ReportBlock project="northwind" projectLabel="Northwind" />);
    await flushFetch();

    expect(screen.getByText(/No entries in/)).toBeInTheDocument();
    expect(screen.getByText(/Try a different period above/)).toBeInTheDocument();
  });

  it("Download .csv triggers a download with CSV content regardless of preview format", async () => {
    const createObjectURL = vi.fn().mockReturnValue("blob:mock");
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });

    renderWithQuery(<ReportBlock project="northwind" projectLabel="Northwind" />);
    await flushFetch();

    // Track anchor creation
    const realCreateElement = document.createElement.bind(document);
    const click = vi.fn();
    let anchor: HTMLAnchorElement | undefined;
    const spy = vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      const el = realCreateElement(tag);
      if (tag === "a") {
        anchor = el as HTMLAnchorElement;
        anchor.click = click;
      }
      return el;
    });

    fireEvent.click(screen.getByTestId("time-report-csv"));

    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(anchor).toBeDefined();
    expect(anchor!.download).toMatch(/^northwind-time-.+\.csv$/);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(blob.type).toMatch(/text\/csv/);

    spy.mockRestore();
  });

  it("renders From/To date inputs and new presets", async () => {
    renderWithQuery(<ReportBlock project="northwind" projectLabel="Northwind" />);
    await flushFetch();
    expect(screen.getByTestId("time-report-from")).toBeInTheDocument();
    expect(screen.getByTestId("time-report-to")).toBeInTheDocument();
    const select = screen.getByTestId("time-report-period") as HTMLSelectElement;
    const values = Array.from(select.options).map((o) => o.value);
    expect(values).toEqual(
      expect.arrayContaining(["yesterday", "this-year", "last-year", "custom"]),
    );
  });

  it("editing From flips period to custom and refetches with the new from date", async () => {
    renderWithQuery(<ReportBlock project="northwind" projectLabel="Northwind" />);
    await flushFetch();

    const fromInput = screen.getByTestId("time-report-from") as HTMLInputElement;
    fireEvent.change(fromInput, { target: { value: "2026-01-10" } });

    await waitFor(() => {
      const urls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
      expect(urls.some((u) => u.includes("from=2026-01-10"))).toBe(true);
    });

    const select = screen.getByTestId("time-report-period") as HTMLSelectElement;
    expect(select.value).toBe("custom");

    expect(storedPrefs("northwind").period).toEqual({
      from: "2026-01-10",
      to: expect.any(String),
    });
  });

  it("editing From past To pulls To up to keep from <= to", async () => {
    renderWithQuery(<ReportBlock project="northwind" projectLabel="Northwind" />);
    await flushFetch();

    const toInput = screen.getByTestId("time-report-to") as HTMLInputElement;
    fireEvent.change(toInput, { target: { value: "2026-02-01" } });
    const fromInput = screen.getByTestId("time-report-from") as HTMLInputElement;
    fireEvent.change(fromInput, { target: { value: "2026-05-01" } });

    await waitFor(() => {
      expect(storedPrefs("northwind").period).toEqual({
        from: "2026-05-01",
        to: "2026-05-01",
      });
    });
  });

  it("editing To before From pulls From down to keep from <= to", async () => {
    renderWithQuery(<ReportBlock project="northwind" projectLabel="Northwind" />);
    await flushFetch();

    const fromInput = screen.getByTestId("time-report-from") as HTMLInputElement;
    fireEvent.change(fromInput, { target: { value: "2026-05-01" } });
    const toInput = screen.getByTestId("time-report-to") as HTMLInputElement;
    fireEvent.change(toInput, { target: { value: "2026-02-01" } });

    await waitFor(() => {
      expect(storedPrefs("northwind").period).toEqual({
        from: "2026-02-01",
        to: "2026-02-01",
      });
    });
  });

  /** Answer the first range read with the fixture and hold every later one until released. */
  const holdLaterReads = () => {
    let release: (entries: typeof FIXTURE_ENTRIES) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      release = (entries) => resolve({ ok: true, json: async () => ({ entries }) } as Response);
    });
    (global.fetch as ReturnType<typeof vi.fn>)
      .mockReset()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ entries: FIXTURE_ENTRIES }) } as Response)
      .mockReturnValue(pending);
    return (entries: typeof FIXTURE_ENTRIES) => act(async () => release(entries));
  };

  it("changing the period keeps the previous entries visible until the new range arrives", async () => {
    const release = holdLaterReads();
    renderWithQuery(<ReportBlock project="northwind" projectLabel="Northwind" />);
    await waitFor(() => expect(screen.getByText(/alpha/)).toBeInTheDocument());

    fireEvent.change(screen.getByTestId("time-report-period"), { target: { value: "last-week" } });
    await waitFor(() => expect((global.fetch as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2));

    // The new range is still loading: the old entries stay, no empty-state flash.
    expect(screen.getByText(/alpha/)).toBeInTheDocument();
    expect(screen.queryByText(/No entries in/)).not.toBeInTheDocument();

    await release([]);
    await waitFor(() => expect(screen.getByText(/No entries in/)).toBeInTheDocument());
    expect(screen.queryByText(/alpha/)).not.toBeInTheDocument();
  });

  it("Copy and Download are disabled while the previous range stands in, enabled once the new range lands", async () => {
    const release = holdLaterReads();
    renderWithQuery(<ReportBlock project="northwind" projectLabel="Northwind" />);
    await waitFor(() => expect(screen.getByText(/alpha/)).toBeInTheDocument());
    expect(screen.getByTestId("time-report-copy")).toBeEnabled();
    expect(screen.getByTestId("time-report-csv")).toBeEnabled();

    fireEvent.change(screen.getByTestId("time-report-period"), { target: { value: "last-week" } });
    await waitFor(() => expect((global.fetch as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2));

    // The old range's rows are on screen under the new range's label: exporting them would
    // mislabel them, so neither export is offered until the new range answers.
    expect(screen.getByText(/alpha/)).toBeInTheDocument();
    expect(screen.getByTestId("time-report-copy")).toBeDisabled();
    expect(screen.getByTestId("time-report-csv")).toBeDisabled();

    await release([{ date: "2026-05-12", minutes: 15, note: "delta" }]);
    await waitFor(() => expect(screen.getByText(/delta/)).toBeInTheDocument());
    expect(screen.getByTestId("time-report-copy")).toBeEnabled();
    expect(screen.getByTestId("time-report-csv")).toBeEnabled();
  });

  it("switching project never shows the previous project's entries", async () => {
    holdLaterReads();
    const { rerender } = renderWithQuery(<ReportBlock project="northwind" projectLabel="Northwind" />);
    await waitFor(() => expect(screen.getByText(/alpha/)).toBeInTheDocument());

    rerender(<ReportBlock project="contoso" projectLabel="Contoso" />);
    await waitFor(() => expect((global.fetch as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2));

    expect(screen.queryByText(/alpha/)).not.toBeInTheDocument();
    expect(screen.getByText(/No entries in/)).toBeInTheDocument();
  });

  it("labels year presets by the year, not as a month", async () => {
    renderWithQuery(<ReportBlock project="northwind" projectLabel="Northwind" />);
    await flushFetch();

    const periodSelect = screen.getByTestId("time-report-period") as HTMLSelectElement;
    fireEvent.change(periodSelect, { target: { value: "this-year" } });
    await flushFetch();

    const year = String(new Date().getFullYear());
    // footer reads "N entries · HH:MM · <label>"
    expect(screen.getByText(new RegExp(`· ${year}$`))).toBeInTheDocument();
    expect(screen.queryByText(/Month \d{4}-\d{2}/)).not.toBeInTheDocument();
  });
});
