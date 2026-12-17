import { useQuery } from "@tanstack/react-query";
import type { TimeEntry } from "../../../server/lib/time-store";
import { type TimeToday, timeQueries } from "../../lib/query/keys";
import { EntryRow, type ManualEntry } from "./EntryRow";

const NO_ENTRIES: ManualEntry[] = [];

const manualEntries = (today: TimeToday): ManualEntry[] =>
  today.entries?.filter((e: TimeEntry): e is ManualEntry => e.type === "manual") ?? NO_ENTRIES;

/**
 * EntriesList renders only the manual entries (busy_blocks contribute to the
 * page-level hero totals, not this list). The hero in ProjectTimePage owns
 * the "Today" totals display now, so this component intentionally renders no
 * totals header. It reads the same cached today read as the hero, so the page
 * asks the server once; a time write invalidates it.
 */
export function EntriesList({ project }: { project: string }) {
  const { data, isPending, isError } = useQuery({ ...timeQueries.today(project), select: manualEntries });
  const entries = data ?? NO_ENTRIES;
  // A failed refetch keeps the last list; only a first load that failed shows the notice.
  const error = isError && !data ? "Could not load" : null;

  if (isPending)
    return (
      <p className="text-sm" style={{ color: "var(--text-muted)" }}>
        Loading…
      </p>
    );
  if (error)
    return (
      <p
        role="alert"
        className="text-sm"
        style={{ color: "var(--text-error, #f88)" }}
      >
        {error}
      </p>
    );

  if (entries.length === 0) {
    return (
      <p
        className="text-sm italic text-center py-4"
        style={{ color: "var(--text-muted)" }}
      >
        No entries yet.
      </p>
    );
  }

  return (
    <ul className="space-y-0">
      {entries.map((e) => (
        <EntryRow key={e.id} project={project} entry={e} />
      ))}
    </ul>
  );
}
