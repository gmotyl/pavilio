import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** One thing the enlarged view can show: any renderable content and its caption. */
export interface EnlargedItem {
  key: string;
  caption: ReactNode;
  /**
   * Rendered as given. A picture or a diagram that is to be scaled to the view
   * is passed as the top-level element (an `<img>` or an inline `<svg>`);
   * anything else — a picture inside a wrapper included — is shown at its own
   * size and scrolls when it does not fit.
   */
  content: ReactNode;
}

export interface EnlargedViewProps {
  items: EnlargedItem[];
  /** The item shown first. Read when the view opens; a later change is ignored. */
  startIndex: number;
  onClose: () => void;
}

/** What the browser's Tab stops at without a `tabindex` of its own. */
const NATIVE_STOP =
  'a[href], area[href], button, input:not([type="hidden"]), select, textarea, iframe, summary, ' +
  'audio[controls], video[controls], [contenteditable]:not([contenteditable="false"])';

const TAB_STOP_CANDIDATE = `${NATIVE_STOP}, [tabindex]`;

const BTN =
  "min-h-9 shrink-0 cursor-pointer rounded-md border border-(--border-default) bg-(--bg-elevated) px-3 " +
  "text-[13px] text-(--text-primary) hover:bg-(--bg-hover) focus-visible:outline-2 " +
  "focus-visible:outline-(--accent) focus-visible:outline-offset-2";

/** Another open modal dialog; while the focus is in one, the keys belong to it. */
const MODAL_SELECTOR = '[aria-modal="true"], [role="alertdialog"]';

// The item's own picture — an `<img>` or an inline `<svg>` that is the direct
// child of the stage — is scaled down to fit: an `<img>` keeps its ratio
// through `object-contain`, an inline `<svg>` through its `viewBox`. Only the
// direct child: an icon or a logo deeper in the content keeps its size.
// Nothing else is sized here, so anything else that is larger than the stage
// is scrolled within it. The centring is the "safe" kind: content that
// overflows starts at the stage's edge, where the scroll can reach all of it.
const STAGE =
  "flex min-h-0 flex-1 items-center-safe justify-center-safe overflow-auto rounded-md bg-white " +
  "[&>img]:block [&>img]:h-auto [&>img]:max-h-[76vh] [&>img]:w-auto [&>img]:max-w-full [&>img]:object-contain " +
  "[&>svg]:block [&>svg]:h-auto [&>svg]:max-h-[76vh] [&>svg]:w-full [&>svg]:max-w-full";

/** The nearest valid index to `index` in a list of `count` (which is at least 1). */
function clampIndex(index: number, count: number): number {
  if (!Number.isFinite(index)) return 0;
  return Math.min(Math.max(Math.trunc(index), 0), count - 1);
}

/** Whether the key was typed into a field, where the arrows move the caret. */
function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.matches("input, textarea, select");
}

/** The `tabindex` written on `el`, or null when there is none (or not a number). */
function writtenTabIndex(el: HTMLElement): number | null {
  const value = Number.parseInt(el.getAttribute("tabindex") ?? "", 10);
  return Number.isNaN(value) ? null : value;
}

/**
 * Whether `radio` is the one its group is entered at: the checked radio of the
 * group, or the first one when none is checked. A group is the enabled radios
 * of one name under one form owner; a radio without a name is its own group.
 */
function standsForItsGroup(radio: HTMLInputElement, dialog: HTMLElement): boolean {
  if (!radio.name) return true;
  const group = Array.from(dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]')).filter(
    (other) => other.name === radio.name && other.form === radio.form && !other.matches(":disabled"),
  );
  return (group.find((other) => other.checked) ?? group[0]) === radio;
}

/**
 * Whether Tab can land on `el`, as near to the browser's own order as a list
 * can be without a layout: natively a stop or given a `tabindex`, not taken
 * out of the order (negative tabindex, `:disabled` — its own or a fieldset's —
 * a `[hidden]` or `[inert]` ancestor, a closed `<details>`) and rendered — no
 * `display: none` up to the dialog, and not `visibility: hidden` (inherited,
 * so the element's own computed value says it). Of a radio group only one
 * radio counts, of a `<details>` only its first `<summary>`. `aria-hidden`
 * does not count: it hides from assistive technology, not from the keyboard.
 * Computed styles and attributes only — no layout boxes and no `tabIndex`
 * property — so it holds in jsdom too.
 */
function isTabStop(el: HTMLElement, dialog: HTMLElement): boolean {
  const written = writtenTabIndex(el);
  if (written === null ? !el.matches(NATIVE_STOP) : written < 0) return false;
  // A hidden input takes no focus, whatever tabindex is written on it.
  if (el instanceof HTMLInputElement && el.type === "hidden") return false;
  if (el.matches(":disabled")) return false;
  if (el.closest("[hidden], [inert]")) return false;
  if (el instanceof HTMLInputElement && el.type === "radio" && !standsForItsGroup(el, dialog)) return false;
  const summaryOf = el.localName === "summary" ? el.parentElement : null;
  const isTheSummary = summaryOf?.localName === "details" && summaryOf.querySelector(":scope > summary") === el;
  // A summary that is not the summary of a details is plain text.
  if (el.localName === "summary" && !isTheSummary && written === null) return false;
  const visibility = getComputedStyle(el).visibility;
  if (visibility === "hidden" || visibility === "collapse") return false;
  for (let node: HTMLElement | null = el; node && node !== dialog; node = node.parentElement) {
    if (getComputedStyle(node).display === "none") return false;
    // A closed details renders its summary and nothing else.
    const parent: HTMLElement | null = node.parentElement;
    if (parent instanceof HTMLDetailsElement && !parent.open && parent.querySelector(":scope > summary") !== node) {
      return false;
    }
  }
  return true;
}

/** Whether `el` sits outside the view, inside another open modal dialog. */
function inAnotherModal(el: EventTarget | null, dialog: HTMLElement | null): boolean {
  if (!(el instanceof Element) || dialog?.contains(el)) return false;
  return !!el.closest(MODAL_SELECTOR);
}

/**
 * The enlarged view: the panel's one overlay that shows a picture or a diagram
 * large, with its caption and the way to its neighbours. It knows nothing
 * about what an item holds — `content` is rendered as given.
 *
 * It is drawn in a portal on `document.body`, in a tier of its own (`z-[98]`):
 * above a fullscreen layer (`z-[90]`), the player raised over one (`z-[91]`)
 * and the menus a fullscreen cell opens (`z-[95]`, `z-[96]`), so it covers the
 * whole window; and below the dialogs (`z-[100]`) and the alerts. Not in the
 * dialogs' tier: coming later in the DOM, the view would paint over a dialog
 * opened after it — the very dialog it leaves the keys and the focus to.
 *
 * ## Why the keys are taken on `window`, in the capture phase
 *
 * A portal moves the DOM, not the React tree: a key pressed in the view still
 * bubbles, as a synthetic event, to every React ancestor of the component that
 * mounted it. In the answer pane one of those ancestors writes Escape to the
 * terminal, which interrupts the agent. A React `onKeyDown` here could stop
 * that one, but not the native `keydown` listeners on `document` and `window`,
 * and it would not run at all once the focus has slipped out of the view.
 *
 * A capture listener on `window` is the first stop of every key press wherever
 * the focus is, before React's own listeners on the root and on the portal
 * container. Stopping the event there keeps it from all of them; stopping it
 * "immediately" also keeps it from capture listeners on `window` that were
 * added after the view opened. What is guaranteed is exactly that: nothing
 * that runs after this listener receives a key the view took. A `window`
 * capture listener that was added before the view opened runs first, sees the
 * key not yet cancelled, and is not held back by anything here.
 *
 * ## A dialog opened above the view
 *
 * Another modal dialog can open while the view is mounted (the quick finder by
 * its shortcut, an alert). While the key's target or the focus is inside one,
 * the view does nothing with the key — it is neither cancelled nor stopped,
 * and the focus is not pulled back — and when the view closes under such a
 * dialog it leaves the focus where it is.
 *
 * With no items there is nothing to show, and nothing is rendered.
 */
export function EnlargedView({ items, startIndex, onClose }: EnlargedViewProps) {
  if (items.length === 0) return null;
  return <OpenView items={items} startIndex={startIndex} onClose={onClose} />;
}

function OpenView({ items, startIndex, onClose }: EnlargedViewProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const captionId = useId();

  // The shown item is remembered by key as well as by position: when `items`
  // changes while the view is open it follows its item to the new position,
  // and falls back to the nearest position when the item is gone.
  const [shown, setShown] = useState(() => {
    const index = clampIndex(startIndex, items.length);
    return { index, key: items[index]!.key };
  });
  const byKey = items.findIndex((item) => item.key === shown.key);
  const index = byKey >= 0 ? byKey : clampIndex(shown.index, items.length);
  const item = items[index]!;
  // What is remembered follows what is shown. While the item is there, its
  // position: the fallback is its last position, not the one it was opened
  // at. Once it is gone, the fallback item itself: that one is followed from
  // then on, and the old key coming back does not take the view back.
  if (index !== shown.index || item.key !== shown.key) setShown({ index, key: item.key });
  const several = items.length > 1;

  // `onClose` runs once however many ways the view is closed before the caller
  // unmounts it (a held Escape, a double click).
  const closedRef = useRef(false);
  // The window listener is added once; it reads what it needs through a ref.
  const liveRef = useRef({ close: () => {}, step: (_by: number) => {}, several });
  useEffect(() => {
    liveRef.current = {
      close: () => {
        if (closedRef.current) return;
        closedRef.current = true;
        onClose();
      },
      step: (by) => {
        const next = (index + by + items.length) % items.length;
        setShown({ index: next, key: items[next]!.key });
      },
      several,
    };
  });

  // Take the focus on open and give it back, on close, to whatever held it —
  // unless the focus is by then in a dialog opened above the view, which keeps it.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    dialog?.focus();
    return () => {
      if (inAnotherModal(document.activeElement, dialog)) return;
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    const consume = (e: KeyboardEvent): void => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const onKey = (e: KeyboardEvent): void => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      // A dialog opened above the view owns the keys pressed in it.
      if (inAnotherModal(e.target, dialog) || inAnotherModal(document.activeElement, dialog)) return;
      if (e.key === "Escape") {
        consume(e);
        liveRef.current.close();
        return;
      }
      const chord = e.altKey || e.ctrlKey || e.metaKey || e.shiftKey;
      if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && !chord) {
        if (!liveRef.current.several || isEditable(e.target)) return;
        consume(e);
        liveRef.current.step(e.key === "ArrowRight" ? 1 : -1);
        return;
      }
      if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;
      // aria-modal: Tab and Shift+Tab cycle inside the view, and bring the
      // focus back when it got out.
      const stops = Array.from(dialog.querySelectorAll<HTMLElement>(TAB_STOP_CANDIDATE)).filter((el) =>
        isTabStop(el, dialog),
      );
      const first = stops[0];
      const last = stops[stops.length - 1];
      const active = document.activeElement;
      const inside = active !== dialog && dialog.contains(active);
      if (!first || !last) {
        e.preventDefault();
        dialog.focus();
      } else if (e.shiftKey ? !inside || active === first : !inside || active === last) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  return createPortal(
    <div
      data-testid="enlarged-view-backdrop"
      // Clicks bubble through the React tree like keys do; none of them is
      // meant for the element that opened the view.
      onClick={(e) => {
        e.stopPropagation();
        liveRef.current.close();
      }}
      className="fixed inset-0 z-[98] flex items-center justify-center bg-black/80"
    >
      <div
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-label="Enlarged view"
        aria-describedby={captionId}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[94vh] w-[min(1200px,96vw)] flex-col gap-2.5 rounded-[10px] border border-(--border-default) bg-(--bg-surface) p-3.5 text-(--text-primary) outline-none"
      >
        <div data-enlarged-content="" className={STAGE}>
          {item.content}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <div id={captionId} aria-live="polite" className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            {item.caption}
          </div>
          {several && (
            <>
              <span className="shrink-0 text-[13px] text-(--text-secondary) tabular-nums">
                {index + 1} / {items.length}
              </span>
              <button
                type="button"
                data-testid="enlarged-view-previous"
                className={BTN}
                onClick={() => liveRef.current.step(-1)}
              >
                Previous
              </button>
              <button
                type="button"
                data-testid="enlarged-view-next"
                className={BTN}
                onClick={() => liveRef.current.step(1)}
              >
                Next
              </button>
            </>
          )}
          <button
            type="button"
            data-testid="enlarged-view-close"
            className={BTN}
            onClick={() => liveRef.current.close()}
          >
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
