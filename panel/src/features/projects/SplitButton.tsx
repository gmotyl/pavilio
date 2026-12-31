import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Pencil } from "lucide-react";

export interface SplitItem {
  key: string;
  label: ReactNode;
  /** A second, quieter line under the label. */
  hint?: string;
  /** The agent the item starts, on a line under the label; the item's `own` one is accented. */
  agent?: { text: string; own: boolean };
  /** Set on a choice among options (a radio item); absent on a plain action. */
  checked?: boolean;
  /** Why the item cannot start now. It keeps focus, so its pencil stays in reach. */
  blocked?: string;
  onSelect: () => void;
  /**
   * A pencil beside the item, named `label`. The menu closes and the caret gets focus before
   * `run`, so a window opened by it must be rendered outside the menu, and may take focus.
   */
  onEdit?: { label: string; run: () => void };
}

interface Props {
  /** The main part's content. */
  main: ReactNode;
  /** The main part's click; absent, or returning `false`, → the main part opens the menu too. */
  onMain?: () => void | boolean;
  /** The main part's test id; the caret is `<testId>-caret`, a menu item
   *  `<testId>-item-<key>` and its pencil `<testId>-edit-<key>`. */
  testId: string;
  /** The caret's accessible name (it shows only `▾`). */
  caretLabel: string;
  /** The menu's accessible name. */
  menuLabel: string;
  items: SplitItem[];
  disabled?: boolean;
  /** Why the main part alone is disabled; the caret still opens the menu. */
  mainBlocked?: string;
  /** Shown on both parts, e.g. why they are disabled. */
  title?: string;
  /** The classes of both parts, padding and corners aside: each part adds its own. */
  partClass: string;
}

const MAIN = "rounded-r-none px-2.5";
const CARET = "rounded-l-none border-l-0 px-1.5";
/** What an item and its pencil share. */
const ITEM =
  "rounded-[5px] cursor-pointer not-aria-disabled:hover:bg-(--bg-hover) focus-visible:bg-(--bg-hover) focus-visible:outline-none";

/** The space kept between a shifted menu and the edge of its page. */
const EDGE = 8;

/** The horizontal bounds an absolutely placed child of `el` is cut off or scrolled at. */
function pageBounds(el: HTMLElement): { left: number; right: number } {
  let box = el.parentElement;
  while (box && !/auto|scroll|hidden|clip/.test(getComputedStyle(box).overflowX)) box = box.parentElement;
  const page = box ?? document.documentElement;
  // The client box, so a vertical scrollbar is not counted as room.
  const left = page.getBoundingClientRect().left + page.clientLeft;
  return { left, right: left + page.clientWidth };
}

/**
 * A split button: a main part and a `▾` caret whose menu offers the alternatives. Same
 * open/close shape as the PR list's story-language half (`StoryLanguageMenu`): an invisible
 * backdrop closes it on click, Escape on the keyboard, up and down move between the items, right
 * and left between an item and its pencil, and opening focuses the checked item (else the first).
 * The menu hangs from the main part's left edge; one with pencils is wide, so it shifts left as far
 * as it needs to stay inside its page.
 *
 * The wrapper is a Tailwind `group`, so a part can tint while either half is hovered or has
 * keyboard focus (`group-hover:` / `group-has-[:focus-visible]:`).
 */
export function SplitButton({
  main,
  onMain,
  testId,
  caretLabel,
  menuLabel,
  items,
  disabled = false,
  mainBlocked,
  title,
  partClass,
}: Props) {
  const [open, setOpen] = useState(false);
  const caret = useRef<HTMLButtonElement>(null);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const pencils = useRef<(HTMLButtonElement | null)[]>([]);
  const menu = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);
  const wide = items.some((i) => i.onEdit);
  // A split that turns disabled while its menu is open shuts the menu.
  if (disabled && open) setOpen(false);

  useEffect(() => {
    if (!open) return;
    const at = items.findIndex((i) => i.checked);
    refs.current[at < 0 ? 0 : at]?.focus();
    // Focus on open only, not on every items identity change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useLayoutEffect(() => {
    const el = menu.current;
    const anchor = el?.parentElement;
    if (!open || !wide || !el || !anchor) return setShift(0);
    const { left } = anchor.getBoundingClientRect();
    const page = pageBounds(anchor);
    const over = left + el.offsetWidth - (page.right - EDGE);
    // Never past the page's left edge, where it could not be scrolled to.
    setShift(Math.max(0, Math.min(over, left - (page.left + EDGE))));
  }, [open, wide]);

  const close = () => {
    setOpen(false);
    caret.current?.focus();
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const active = document.activeElement as HTMLButtonElement;
    const at = Math.max(refs.current.indexOf(active), pencils.current.indexOf(active));
    const n = items.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      refs.current[(at + (e.key === "ArrowDown" ? 1 : -1) + n) % n]?.focus();
    } else if (e.key === "ArrowRight") pencils.current[at]?.focus();
    else if (e.key === "ArrowLeft") refs.current[at]?.focus();
    else if (e.key === "Home") refs.current[0]?.focus();
    else if (e.key === "End") refs.current[n - 1]?.focus();
    else if (e.key === "Escape") close();
    else if (e.key === "Tab") setOpen(false);
    else return;
    if (e.key !== "Tab") e.preventDefault();
  };

  const mainDisabled = disabled || mainBlocked !== undefined;
  // Room for the agent line beside the pencil, without a horizontal scroll on a phone.
  const width = wide ? "w-[min(300px,calc(100vw-80px))]" : "min-w-[170px]";

  return (
    <span className="group relative inline-flex">
      <button
        type="button"
        data-testid={testId}
        className={`${partClass} ${MAIN}`}
        disabled={mainDisabled}
        title={mainBlocked ?? title}
        onClick={() => {
          if (mainDisabled) return;
          if (!onMain || onMain() === false) setOpen((o) => !o);
        }}
      >
        {main}
      </button>
      <button
        data-testid={`${testId}-caret`}
        ref={caret}
        type="button"
        className={`${partClass} ${CARET}`}
        disabled={disabled}
        title={title}
        aria-label={caretLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => !disabled && setOpen((o) => !o)}
      >
        ▾
      </button>
      {open && (
        <>
          <span className="fixed inset-0 z-10" aria-hidden="true" onClick={close} />
          <div
            ref={menu}
            role="menu"
            style={shift ? { left: -shift } : undefined}
            aria-label={menuLabel}
            onKeyDown={onMenuKey}
            className={`absolute left-0 top-[calc(100%+4px)] z-20 ${width} p-1 rounded-lg border border-(--border-default) bg-(--bg-elevated) shadow-[0_8px_24px_rgba(0,0,0,0.4)]`}
          >
            {items.map((item, i) => (
              // Item and pencil are siblings: a button cannot hold another one.
              <div key={item.key} role="none" className="flex items-stretch">
                <button
                  data-testid={`${testId}-item-${item.key}`}
                  ref={(el) => {
                    refs.current[i] = el;
                  }}
                  type="button"
                  role={item.checked === undefined ? "menuitem" : "menuitemradio"}
                  aria-checked={item.checked}
                  // Not `disabled`, which would take the item out of the arrow keys' reach.
                  aria-disabled={item.blocked !== undefined || undefined}
                  title={item.blocked}
                  tabIndex={-1}
                  className={`${ITEM} flex-1 min-w-0 text-left px-2.5 py-1.5 text-[13px] text-(--text-primary) aria-checked:bg-(--bg-hover) aria-disabled:opacity-50 aria-disabled:cursor-default`}
                  onClick={() => {
                    if (item.blocked !== undefined) return;
                    item.onSelect();
                    close();
                  }}
                >
                  {item.label}
                  {item.hint && <small className="block text-xs text-(--text-tertiary)">{item.hint}</small>}
                  {item.agent && (
                    <small
                      className={`block text-xs [overflow-wrap:anywhere] ${item.agent.own ? "text-(--accent)" : "text-(--text-tertiary)"}`}
                    >
                      {item.agent.text}
                    </small>
                  )}
                </button>
                {item.onEdit && (
                  <button
                    data-testid={`${testId}-edit-${item.key}`}
                    ref={(el) => {
                      pencils.current[i] = el;
                    }}
                    type="button"
                    role="menuitem"
                    aria-label={item.onEdit.label}
                    aria-haspopup="dialog"
                    tabIndex={-1}
                    className={`${ITEM} flex-none w-[34px] grid place-items-center text-(--text-secondary) hover:text-(--text-primary) focus-visible:text-(--text-primary)`}
                    onClick={() => {
                      // Close first: its focus return must not take focus from the opened window.
                      close();
                      item.onEdit?.run();
                    }}
                  >
                    <Pencil size={12} aria-hidden="true" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </span>
  );
}
