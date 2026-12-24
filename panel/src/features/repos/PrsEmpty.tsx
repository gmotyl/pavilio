import type { RefObject } from "react";
import type { PrFilter } from "../../preferences/declarations";
import type { PreferenceSetter } from "../../preferences/usePreference";

interface Props {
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

/** Why the PR list has no rows, and the one action that brings some back; shared by the PRs view and the switcher. */
export default function PrsEmpty({ open, text, setText, outside, setFilter, inputRef, testIdPrefix = "prs" }: Props) {
  const searching = text.trim() !== "";
  if (!searching && open === 0)
    return (
      <p className="prs-empty" data-testid={`${testIdPrefix}-empty`}>
        No open pull requests.
      </p>
    );

  // The text stays: it is what the user is looking for.
  const showAll = () => setFilter({ preset: "all", author: null, repo: null });
  const [action, label, run] = !searching
    ? ["show-all", "Show all", showAll]
    : outside > 0
      ? ["show-outside", outside === 1 ? "Show it" : "Show them", showAll]
      : ["clear-search", "Clear search", () => setText("")];
  return (
    <p className="prs-empty" data-testid={`${testIdPrefix}-empty`}>
      No open pull requests match.{outside > 0 && ` ${outside} outside this filter.`}{" "}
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
    </p>
  );
}
