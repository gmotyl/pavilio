import type { RefObject } from "react";
import type { PrFilter } from "../../preferences/declarations";
import type { PreferenceSetter } from "../../preferences/usePreference";

interface Props {
  /** The list has no rows to show. Otherwise only the silent status region is left. */
  shown: boolean;
  /** How many PRs the project has open, whatever the filter and text. */
  open: number;
  text: string;
  setText: (text: string) => void;
  /** `searchPrs().outside`: PRs matching the text that the filter hides. */
  outside: number;
  setFilter: PreferenceSetter<PrFilter>;
  /** The search field; it takes the focus of a pressed action, which unmounts with this message. */
  inputRef: RefObject<HTMLInputElement | null>;
  testIdPrefix?: string;
}

/**
 * Why the PR list has no rows, and the one action that brings some back; shared by the PRs view and the
 * switcher. Both keep it mounted, rows or not: a screen reader announces the sentence only when it
 * changes inside a status region that was already there.
 */
export default function PrsEmpty({
  shown,
  open,
  text,
  setText,
  outside,
  setFilter,
  inputRef,
  testIdPrefix = "prs",
}: Props) {
  const searching = text.trim() !== "";
  const none = !searching && open === 0;
  const sentence = none
    ? "No open pull requests."
    : `No open pull requests match.${outside > 0 ? ` ${outside} outside this filter.` : ""}`;

  // The text stays: it is what the user is looking for.
  const showAll = () => setFilter({ preset: "all", author: null, repo: null });
  const [action, label, run] = !searching
    ? ["show-all", "Show all", showAll]
    : outside > 0
      ? ["show-outside", outside === 1 ? "Show it" : "Show them", showAll]
      : ["clear-search", "Clear search", () => setText("")];
  return (
    <p className={shown ? "prs-empty" : undefined} data-testid={shown ? `${testIdPrefix}-empty` : undefined}>
      <span role="status">{shown && sentence}</span>
      {shown && !none && (
        <>
          {" "}
          <button
            type="button"
            data-testid={`${testIdPrefix}-${action}`}
            onClick={() => {
              run();
              inputRef.current?.focus();
            }}
          >
            {label}
          </button>
        </>
      )}
    </p>
  );
}
