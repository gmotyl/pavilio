import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { PrFilter as PrFilterValue } from "../../preferences/declarations";
import type { PreferenceSetter } from "../../preferences/usePreference";
import type { RepoEntry } from "../projects/useProjects";
import { forgeCopy } from "./forgeCopy";
import PrFilter from "./PrFilter";
import PrRow, { moveListFocus, prKey } from "./PrRow";
import PrsEmpty from "./PrsEmpty";
import { PrsNotices } from "./PrsView";
import { usePrSearch } from "./usePrSearch";
import type { PrsState, PullRequest } from "./usePrs";
import "./Review.css";

interface PopoverProps {
  project: string;
  repos: RepoEntry[];
  prs: PrsState;
  filter: PrFilterValue;
  setFilter: PreferenceSetter<PrFilterValue>;
  /** The URL's `pr=` value, shown while the list loads or when the PR is gone. */
  currentKey: string | null;
  onPick: (pr: PullRequest) => void;
}

interface Props extends PopoverProps {
  /** The open PR, when it is still in the list. */
  current: PullRequest | undefined;
}

const POP_GUTTER = 8;

/** Mounted only while open, so every opening starts with an empty search. */
function SwitcherPopover({
  project,
  repos,
  prs,
  filter,
  setFilter,
  currentKey,
  onPick,
  onClose,
}: PopoverProps & { onClose: (refocus: boolean) => void }) {
  const [focused, setFocused] = useState<string | null>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const { found, query, listRef, field } = usePrSearch(project, prs, filter, onPick);
  const { text, setText, inputRef } = field;

  // The popover hangs off the trigger mid-topbar; keep it inside the Repos tab, not the viewport.
  useLayoutEffect(() => {
    const pop = popRef.current;
    const bound = pop?.closest(".rt");
    if (pop && bound) {
      const b = bound.getBoundingClientRect();
      pop.style.maxWidth = `${Math.max(b.width - 2 * POP_GUTTER, 0)}px`;
      const r = pop.getBoundingClientRect();
      const over = r.right - (b.right - POP_GUTTER);
      if (over > 0) pop.style.left = `${-Math.min(over, Math.max(r.left - (b.left + POP_GUTTER), 0))}px`;
    }
    // Only once in place: focusing a field past the tab's edge would scroll the page sideways.
    inputRef.current?.focus();
  }, [inputRef]);

  // The field spends its own Esc on clearing; from the rest of the switcher, or with nothing focused, the
  // text goes first too. An Esc pressed elsewhere, such as in a diff comment, only closes the popover. The
  // target tells, not the focus: that element's own handler may have moved it already.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
      const { target } = e;
      const elsewhere = target instanceof Element && target !== document.body && !target.closest(".rv-sw");
      if (elsewhere) onClose(false);
      else if (text) {
        setText("");
        inputRef.current?.focus();
      } else onClose(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [text, setText, inputRef, onClose]);

  const keys = found.prs.map(prKey);
  const active = [focused, currentKey].find((k) => k && keys.includes(k)) ?? keys[0];

  let list: ReactNode = null;
  if (prs.error)
    list = (
      <p className="prs-status" role="alert">
        Couldn't load pull requests ({prs.error}).{" "}
        <button type="button" data-testid="pr-switcher-retry" onClick={prs.reload}>
          Retry
        </button>
      </p>
    );
  else if (prs.loading && !prs.loaded) list = <p className="prs-status">Loading pull requests…</p>;
  else if (found.prs.length > 0)
    list = (
      <ul ref={listRef} className="pr-list" role="listbox" aria-label="Open pull requests" onKeyDown={moveListFocus}>
        {found.prs.map((p, i) => (
          <PrRow
            key={prKey(p)}
            pr={p}
            viewer={p.viewer || null}
            selected={prKey(p) === currentKey}
            tabbable={prKey(p) === active}
            onFocus={() => setFocused(prKey(p))}
            onOpen={onPick}
            query={query}
            enterTarget={query !== null && i === 0}
          />
        ))}
      </ul>
    );

  return (
    <div ref={popRef} className="rv-sw-pop" role="dialog" aria-label="Pick a pull request">
      <PrFilter
        project={project}
        viewers={prs.viewers}
        filter={filter}
        setFilter={setFilter}
        counts={found.counts}
        authors={prs.authors}
        identityUnknown={prs.noViewer}
        repos={repos}
        search={field}
      />
      <PrsNotices prs={prs} testIdPrefix="pr-switcher" />
      <div className="rv-sw-list">
        {list}
        <PrsEmpty
          shown={list === null}
          open={prs.all.length}
          text={text}
          setText={setText}
          outside={found.outside}
          setFilter={setFilter}
          inputRef={inputRef}
          testIdPrefix="pr-switcher"
        />
      </div>
    </div>
  );
}

/** Context-slot button + popover with the same filter, search, rows, notices and keyboard model as the PRs view. */
export default function PrSwitcher({ current, onPick, ...rest }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const { revalidate } = rest.prs;

  // Keyboard closes hand focus back to the trigger; the field or row that held it unmounts.
  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    revalidate();
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open, revalidate]);

  return (
    <div className="rv-sw" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="rv-sw-btn"
        data-testid="pr-switcher"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {current ? (
          <>
            <span className="pr-repo">{current.repo}</span>
            <span className="rv-sw-tt">
              {forgeCopy(current.forge).number(current.number)} {current.title}
            </span>
          </>
        ) : (
          <span className="rv-sw-tt">{rest.currentKey ?? "Pick a pull request"}</span>
        )}
        <span className="rv-sw-car" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <SwitcherPopover
          {...rest}
          onClose={close}
          onPick={(picked) => {
            close(true);
            onPick(picked);
          }}
        />
      )}
    </div>
  );
}
