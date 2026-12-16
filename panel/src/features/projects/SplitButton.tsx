import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export interface SplitItem {
  key: string;
  label: ReactNode;
  /** A second, quieter line under the label. */
  hint?: string;
  /** Set on a choice among options (a radio item); absent on a plain action. */
  checked?: boolean;
  onSelect: () => void;
}

interface Props {
  /** The main part's content. */
  main: ReactNode;
  /** The main part's click; absent, or returning `false`, → the main part opens the menu too. */
  onMain?: () => void | boolean;
  /** The main part's test id; the caret is `<testId>-caret`, a menu item `<testId>-item-<key>`. */
  testId: string;
  /** The caret's accessible name (it shows only `▾`). */
  caretLabel: string;
  /** The menu's accessible name. */
  menuLabel: string;
  items: SplitItem[];
  disabled?: boolean;
  /** Shown on both parts, e.g. why they are disabled. */
  title?: string;
  /** The classes of both parts, padding and corners aside: each part adds its own. */
  partClass: string;
}

const MAIN = "rounded-r-none px-2.5";
const CARET = "rounded-l-none border-l-0 px-1.5";

/**
 * A split button: a main part and a `▾` caret whose menu offers the alternatives. Same
 * open/close shape as the PR list's story-language half (`StoryLanguageMenu`): an invisible
 * backdrop closes it on click, Escape on the keyboard, arrow keys move between the items, and
 * opening focuses the checked item (else the first).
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
  title,
  partClass,
}: Props) {
  const [open, setOpen] = useState(false);
  const caret = useRef<HTMLButtonElement>(null);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  // A split that turns disabled while its menu is open shuts the menu.
  if (disabled && open) setOpen(false);

  useEffect(() => {
    if (!open) return;
    const at = items.findIndex((i) => i.checked);
    refs.current[at < 0 ? 0 : at]?.focus();
    // Focus on open only, not on every items identity change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const close = () => {
    setOpen(false);
    caret.current?.focus();
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const at = refs.current.indexOf(document.activeElement as HTMLButtonElement);
    const n = items.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      refs.current[(at + (e.key === "ArrowDown" ? 1 : -1) + n) % n]?.focus();
    } else if (e.key === "Home") refs.current[0]?.focus();
    else if (e.key === "End") refs.current[n - 1]?.focus();
    else if (e.key === "Escape") close();
    else if (e.key === "Tab") setOpen(false);
    else return;
    if (e.key !== "Tab") e.preventDefault();
  };

  return (
    <span className="group relative inline-flex">
      <button
        type="button"
        data-testid={testId}
        className={`${partClass} ${MAIN}`}
        disabled={disabled}
        title={title}
        onClick={() => {
          if (disabled) return;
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
            role="menu"
            aria-label={menuLabel}
            onKeyDown={onMenuKey}
            className="absolute left-0 top-[calc(100%+4px)] z-20 min-w-[170px] p-1 rounded-lg border border-(--border-default) bg-(--bg-elevated) shadow-[0_8px_24px_rgba(0,0,0,0.4)]"
          >
            {items.map((item, i) => (
              <button
                key={item.key}
                data-testid={`${testId}-item-${item.key}`}
                ref={(el) => {
                  refs.current[i] = el;
                }}
                type="button"
                role={item.checked === undefined ? "menuitem" : "menuitemradio"}
                aria-checked={item.checked}
                tabIndex={-1}
                className="block w-full text-left px-2.5 py-1.5 rounded-[5px] text-[13px] text-(--text-primary) cursor-pointer hover:bg-(--bg-hover) focus-visible:bg-(--bg-hover) focus-visible:outline-none aria-checked:bg-(--bg-hover)"
                onClick={() => {
                  item.onSelect();
                  close();
                }}
              >
                {item.label}
                {item.hint && <small className="block text-xs text-(--text-tertiary)">{item.hint}</small>}
              </button>
            ))}
          </div>
        </>
      )}
    </span>
  );
}
