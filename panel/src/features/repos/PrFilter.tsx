import type { KeyboardEvent, RefObject } from "react";
import type { PrFilter as PrFilterValue, PrFilterPreset } from "../../preferences/declarations";
import type { PreferenceSetter } from "../../preferences/usePreference";
import type { RepoEntry } from "../projects/useProjects";
import type { PresetCounts } from "./prSearch";
import "./Prs.css";

/** The search field's text and keys; the surface owns the text, which is never remembered. */
interface PrFilterSearch {
  text: string;
  setText: (text: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  /** Enter with text in the field: open the first row, if there is one. */
  onEnter: () => void;
  /** Arrow down: move focus to the first row. */
  onArrowDown: () => void;
}

interface Props {
  project: string;
  /** Known viewers across the PRs; their author entry reads "you". */
  viewers: string[];
  filter: PrFilterValue;
  setFilter: PreferenceSetter<PrFilterValue>;
  counts: PresetCounts;
  authors: string[];
  /** No PR has a known viewer: the personal presets can't be counted, only All works. */
  identityUnknown?: boolean;
  /** The project's linked repos; the repo select offers those present on this machine. */
  repos: RepoEntry[];
  search: PrFilterSearch;
}

const PRESETS: { preset: PrFilterPreset; label: string }[] = [
  { preset: "mine", label: "Mine" },
  { preset: "review", label: "Review requested" },
  { preset: "all", label: "All" },
];

// The narrow sizes key off the bar's own width, below the 560px switcher popover's: on a phone the
// field is a 40px target. Its 16px text keeps iOS from zooming in on focus, so any touch layout gets
// it: a tablet's or a sideways phone's bar is wider than that.
const INPUT =
  "block h-[34px] w-full rounded-lg border border-(--border-strong) bg-(--bg-base) pr-9 pl-8 text-[13.5px] " +
  "text-(--text-primary) placeholder:text-(--text-secondary) focus-visible:outline-2 focus-visible:outline-(--accent) " +
  "@max-[480px]:h-10 @max-[480px]:text-[16px] pointer-coarse:text-[16px]";

function SearchField({ text, setText, inputRef, onEnter, onArrowDown }: PrFilterSearch) {
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // The input method's own key. Safari ends the composition first, so there only keyCode 229 tells.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && text.trim()) {
      e.preventDefault();
      onEnter();
    } else if (e.key === "Escape" && text) {
      // Spent on clearing: a popover around the bar closes on the next press only.
      e.stopPropagation();
      setText("");
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      onArrowDown();
    }
  };
  return (
    <div className="relative mb-0.5 shrink-0 basis-full">
      <svg
        className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-(--text-secondary)"
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        aria-hidden="true"
      >
        <circle cx="7" cy="7" r="4.5" />
        <path d="M10.5 10.5L14 14" />
      </svg>
      <input
        ref={inputRef}
        type="text"
        className={INPUT}
        aria-label="Search pull requests"
        placeholder="Number, title or branch"
        data-testid="pr-filter-search"
        autoComplete="off"
        spellCheck={false}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
      />
      {text && (
        <button
          type="button"
          className="absolute top-1/2 right-[5px] size-[26px] -translate-y-1/2 rounded-md text-(--text-secondary) hover:bg-(--bg-hover)"
          aria-label="Clear search"
          data-testid="pr-filter-clear"
          onClick={() => {
            setText("");
            inputRef.current?.focus();
          }}
        >
          ✕
        </button>
      )}
    </div>
  );
}

/** Search field, preset chips, repo and author selects; all but the search text is the project's remembered `repos.prFilter`. */
export default function PrFilter({
  project,
  viewers,
  filter,
  setFilter,
  counts,
  authors,
  identityUnknown = false,
  repos,
  search,
}: Props) {
  const present = repos.filter((r) => r.present).map((r) => r.name);
  return (
    <div className="prf @container" role="group" aria-label="Filter pull requests">
      <SearchField {...search} />
      {PRESETS.map(({ preset, label }) => {
        const personal = preset !== "all";
        const off = identityUnknown && personal;
        return (
          <button
            key={preset}
            type="button"
            className="prf-chip"
            data-testid={`pr-filter-${preset}`}
            aria-pressed={identityUnknown ? !personal : filter.preset === preset}
            disabled={off}
            title={off ? "Couldn't tell who you are" : undefined}
            onClick={() => setFilter((prev) => ({ ...prev, preset }))}
          >
            {label}
            <span className="prf-n">{off ? "?" : counts[preset]}</span>
          </button>
        );
      })}
      {(present.length > 1 || filter.repo) && (
        <select
          className={`max-w-[170px] rounded-md border bg-(--bg-base) px-1.5 py-[3px] text-[12.5px] text-(--text-primary) ${filter.repo ? "border-(--accent)" : "border-(--border-subtle)"}`}
          aria-label="Repository"
          data-testid="pr-filter-repo"
          value={filter.repo ?? ""}
          onChange={(e) => {
            const repo = e.target.value || null;
            setFilter((prev) => ({ ...prev, repo }));
          }}
        >
          <option value="">Any repo</option>
          {/* A remembered repo that is gone stays selectable, else the select would lie. */}
          {(filter.repo && !present.includes(filter.repo) ? [...present, filter.repo] : present).map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
      )}
      <select
        className="prf-author max-w-[170px]"
        aria-label="Author"
        data-testid="pr-filter-author"
        value={filter.author ?? ""}
        onChange={(e) => {
          const author = e.target.value || null;
          setFilter((prev) => ({ ...prev, author }));
        }}
      >
        <option value="">Any author</option>
        {/* A remembered author with no open PRs stays selectable, else the select would lie. */}
        {(filter.author && !authors.includes(filter.author) ? [...authors, filter.author] : authors).map((a) => (
          <option key={a} value={a}>
            {viewers.includes(a) ? `you (${a})` : a}
          </option>
        ))}
      </select>
      <span className="prf-remember" title="Saved for this project">
        Remembered for {project}
      </span>
    </div>
  );
}
