/** A leading `YYYY-MM-DD-` date on a change id. */
const DATE_PREFIX = /^\d{4}-\d{2}-\d{2}-/;

/** The title a run of change `changeId` is named after: `title` trimmed, else the undated slug in sentence case. */
export function changeRunTitle(changeId: string, title: string | null): string {
  const trimmed = title?.trim();
  if (trimmed) return trimmed;
  const words = changeId.replace(DATE_PREFIX, "").replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
