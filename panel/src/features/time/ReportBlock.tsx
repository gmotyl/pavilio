import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import {
  formatReport,
  formatHHMM,
  ReportFormat,
  ReportDetail,
} from "./reportFormatters";
import { rangeForPeriod, Period, DateRange } from "./periodRange";
import { useProjectScopePreference } from "./useProjectScopePreference";
import { copyToClipboard } from "../../lib/clipboard";
import { preferences } from "../../preferences/declarations";
import { timeQueries, type TimeRangeEntry } from "../../lib/query/keys";

import type { TimeReportPrefs } from "../../preferences/declarations";

type NamedPeriod = Exclude<Period, object>;

type Prefs = TimeReportPrefs;

/** The declared default, so there is one copy of it and it is that one. */
const DEFAULT_PREFS: Prefs = preferences.timeReport.default;

/**
 * A stored blob, filled in from the declared default.
 *
 * `loadPrefs` used to do `{ ...DEFAULT_PREFS, ...parsed }`, so a blob missing
 * a field still rendered — and the workspace file is hand-seeded, which is
 * exactly where a partial blob comes from now. The `json` codec hands back
 * whatever parsed, so the fill-in has to happen here or a missing `format`
 * would flip a controlled `<select>` to uncontrolled mid-render.
 *
 * Spreading survives a stored value that is not an object at all — `null`,
 * `true`, a number — because `{ ...DEFAULT_PREFS, ...null }` is just the
 * default. A stored value the codec cannot parse never reaches here: the store
 * answers with the declared default instead.
 */
function withDefaults(stored: Prefs): Prefs {
  return { ...DEFAULT_PREFS, ...stored };
}

function periodLabel(period: Period, range: DateRange): string {
  if (typeof period === "object") return `${range.from} – ${range.to}`;
  if (period === "today" || period === "yesterday") return range.from;
  if (period === "this-week" || period === "last-week") return `Week of ${range.from}`;
  if (period === "this-year" || period === "last-year") return range.from.slice(0, 4);
  return `Month ${range.from.slice(0, 7)}`;
}

const fieldLabelClass = "text-[10px] tracking-[0.15em] uppercase mb-1 block";
const fieldLabelStyle = { color: "var(--text-tertiary)" } as const;

const underlineSelectClass =
  "border-0 border-b bg-transparent px-0 py-2 text-sm outline-none transition-colors focus:border-[color:var(--accent)] cursor-pointer";
const underlineSelectStyle = {
  borderBottomColor: "var(--border-subtle)",
  color: "var(--text-primary)",
} as const;

// `colorScheme: dark` renders the native date picker's calendar glyph legibly
// on the warm-dark surface (otherwise a dark glyph on a dark background).
const dateInputStyle = { ...underlineSelectStyle, colorScheme: "dark" } as const;

const NO_ENTRIES: TimeRangeEntry[] = [];

const textLinkClass =
  "text-sm hover:underline bg-transparent border-0 cursor-pointer p-0 disabled:opacity-40 disabled:cursor-default disabled:no-underline";

export function ReportBlock({
  project,
  projectLabel,
}: {
  project: string;
  projectLabel: string;
}) {
  const [storedPrefs, setPrefs] = useProjectScopePreference(
    preferences.timeReport,
    project,
  );
  const prefs = useMemo(() => withDefaults(storedPrefs), [storedPrefs]);
  const range = useMemo(() => rangeForPeriod(prefs.period, new Date()), [prefs.period]);
  // The range's manual entries, cached per range; a time write invalidates every range of the
  // project. Empty until the first answer, and after a first load that failed. While a new range
  // of the same project loads, the previous range's entries stay (no "No entries" flash); another
  // project's entries never stand in (`previousQuery` is the key the placeholder came from). Those
  // stand-in rows belong to the old range but would be labelled with the new one, so Copy and
  // Download stay disabled while they show (`isPlaceholderData`).
  const { data, isPlaceholderData } = useQuery({
    ...timeQueries.range(project, range.from, range.to),
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === project ? keepPreviousData(previous) : undefined,
  });
  const entries: TimeRangeEntry[] = data?.entries ?? NO_ENTRIES;

  /**
   * Change one field. The updater form, not the value form: two changes in one
   * tick must compose, and a value read out of this render's closure is the one
   * the first change already replaced. The previous value is filled in the same
   * way the render is, so editing one field of a partial blob does not persist
   * the other two as missing.
   *
   * There is no mount effect writing this back. Persisting from an effect used
   * to cost a `localStorage.setItem`; against the workspace file it is a PATCH
   * and a commit-worthy write on every page load.
   */
  const updatePrefs = useCallback(
    (patch: Partial<Prefs>) =>
      setPrefs((previous) => ({ ...withDefaults(previous), ...patch })),
    [setPrefs],
  );

  const label = periodLabel(prefs.period, range);

  const formatted = useMemo(
    () =>
      formatReport({
        entries,
        format: prefs.format,
        detail: prefs.detail,
        projectLabel,
        periodLabel: label,
      }),
    [entries, prefs.format, prefs.detail, projectLabel, label],
  );

  const totalMinutes = entries.reduce((s, e) => s + e.minutes, 0);

  const onCopy = async () => {
    if (isPlaceholderData) return;
    await copyToClipboard(formatted);
  };

  const onDownloadCSV = () => {
    if (isPlaceholderData) return;
    const csv = formatReport({
      entries,
      format: "csv",
      detail: prefs.detail,
      projectLabel,
      periodLabel: label,
    });
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${project}-time-${range.from}_${range.to}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const periodValue: string = typeof prefs.period === "string" ? prefs.period : "custom";

  return (
    <section className="space-y-4" aria-label="Time report">
      <div className="flex flex-wrap items-end gap-6">
        <div>
          <label htmlFor="report-period" className={fieldLabelClass} style={fieldLabelStyle}>
            Period
          </label>
          <select
            id="report-period"
            data-testid="time-report-period"
            value={periodValue}
            onChange={(e) => {
              const v = e.target.value;
              if (v === "custom") {
                updatePrefs({ period: { from: range.from, to: range.to } });
              } else {
                updatePrefs({ period: v as NamedPeriod });
              }
            }}
            className={underlineSelectClass}
            style={underlineSelectStyle}
          >
            <option value="today">Today</option>
            <option value="yesterday">Yesterday</option>
            <option value="this-week">This week</option>
            <option value="last-week">Last week</option>
            <option value="this-month">This month</option>
            <option value="last-month">Last month</option>
            <option value="this-year">This year</option>
            <option value="last-year">Last year</option>
            <option value="custom">Custom</option>
          </select>
        </div>
        <div>
          <label htmlFor="report-from" className={fieldLabelClass} style={fieldLabelStyle}>
            From
          </label>
          <input
            id="report-from"
            type="date"
            data-testid="time-report-from"
            value={range.from}
            onChange={(e) => {
              const from = e.target.value;
              // ISO YYYY-MM-DD compares lexicographically; keep from <= to.
              updatePrefs({
                period: { from, to: range.to < from ? from : range.to },
              });
            }}
            className={underlineSelectClass}
            style={dateInputStyle}
          />
        </div>
        <div>
          <label htmlFor="report-to" className={fieldLabelClass} style={fieldLabelStyle}>
            To
          </label>
          <input
            id="report-to"
            type="date"
            data-testid="time-report-to"
            value={range.to}
            onChange={(e) => {
              const to = e.target.value;
              // ISO YYYY-MM-DD compares lexicographically; keep from <= to.
              updatePrefs({
                period: { from: range.from > to ? to : range.from, to },
              });
            }}
            className={underlineSelectClass}
            style={dateInputStyle}
          />
        </div>
        <div>
          <label htmlFor="report-format" className={fieldLabelClass} style={fieldLabelStyle}>
            Format
          </label>
          <select
            id="report-format"
            data-testid="time-report-format"
            value={prefs.format}
            onChange={(e) =>
              updatePrefs({ format: e.target.value as ReportFormat })
            }
            className={underlineSelectClass}
            style={underlineSelectStyle}
          >
            <option value="text">Plain text</option>
            <option value="markdown">Markdown</option>
            <option value="csv">CSV</option>
          </select>
        </div>
        <div>
          <label htmlFor="report-detail" className={fieldLabelClass} style={fieldLabelStyle}>
            Detail
          </label>
          <select
            id="report-detail"
            data-testid="time-report-detail"
            value={prefs.detail}
            onChange={(e) =>
              updatePrefs({ detail: e.target.value as ReportDetail })
            }
            className={underlineSelectClass}
            style={underlineSelectStyle}
          >
            <option value="detailed">Detailed</option>
            <option value="daily">Daily summary</option>
          </select>
        </div>
        <div className="flex items-center gap-4 pb-2">
          <button
            type="button"
            data-testid="time-report-copy"
            onClick={onCopy}
            disabled={isPlaceholderData}
            className={textLinkClass}
            style={{ color: "var(--accent)" }}
          >
            Copy
          </button>
          <button
            type="button"
            data-testid="time-report-csv"
            onClick={onDownloadCSV}
            disabled={isPlaceholderData}
            className={textLinkClass}
            style={{ color: "var(--accent)" }}
          >
            Download .csv
          </button>
        </div>
      </div>

      <div
        className="text-right text-[11px]"
        style={{ color: "var(--text-tertiary)" }}
      >
        {entries.length} {entries.length === 1 ? "entry" : "entries"} ·{" "}
        {formatHHMM(totalMinutes)} · {label}
      </div>

      <pre
        className="font-mono text-[12px] leading-[1.65] p-5 overflow-auto"
        style={{
          background: "var(--bg-surface)",
          color: "var(--text-primary)",
          border: "1px solid var(--border-subtle)",
          borderRadius: "2px",
          maxHeight: "28rem",
        }}
      >
        {entries.length === 0
          ? `No entries in ${label}.\nTry a different period above (e.g. Today or This week).`
          : formatted}
      </pre>
    </section>
  );
}
