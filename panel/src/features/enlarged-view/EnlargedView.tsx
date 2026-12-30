import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** One thing the enlarged view can show: any renderable content and its caption. */
export interface EnlargedItem {
  key: string;
  caption: ReactNode;
  content: ReactNode;
}

export interface EnlargedViewProps {
  items: EnlargedItem[];
  /** The item shown first. Read when the view opens; a later change is ignored. */
  startIndex: number;
  onClose: () => void;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const BTN =
  "min-h-9 shrink-0 cursor-pointer rounded-md border border-(--border-default) bg-(--bg-elevated) px-3 " +
  "text-[13px] text-(--text-primary) hover:bg-(--bg-hover) focus-visible:outline-2 " +
  "focus-visible:outline-(--accent) focus-visible:outline-offset-2";

/** Another open modal dialog; while the focus is in one, the keys belong to it. */
const MODAL_SELECTOR = '[aria-modal="true"], [role="alertdialog"]';

// Pictures and inline SVG are scaled down to fit, at any depth in the content:
// an `<img>` keeps its ratio through `object-contain`, an inline `<svg>`
// through its `viewBox`. Nothing else is sized here, so anything else that is
// larger than the stage is scrolled within it. The centring is the "safe"
// kind: content that overflows starts at the stage's edge, where the scroll
// can reach all of it.
const STAGE =
  "flex min-h-0 flex-1 items-center-safe justify-center-safe overflow-auto rounded-md bg-white " +
  "[&_img]:block [&_img]:h-auto [&_img]:max-h-[76vh] [&_img]:w-auto [&_img]:max-w-full [&_img]:object-contain " +
  "[&_svg]:block [&_svg]:h-auto [&_svg]:max-h-[76vh] [&_svg]:w-full [&_svg]:max-w-full";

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

/**
 * Whether Tab can land on `el`: not taken out of the order (negative
 * tabindex, disabled, a `[hidden]`, `[inert]` or `aria-hidden` ancestor) and
 * rendered — no `display: none` up to the dialog, and not `visibility: hidden`
 * (inherited, so the element's own computed value says it). Computed styles
 * only, no layout boxes, so it holds in jsdom too.
 */
function isTabStop(el: HTMLElement, dialog: HTMLElement): boolean {
  if (el.tabIndex < 0) return false;
  if ((el as HTMLButtonElement).disabled) return false;
  if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  const visibility = getComputedStyle(el).visibility;
  if (visibility === "hidden" || visibility === "collapse") return false;
  for (let node: HTMLElement | null = el; node && node !== dialog; node = node.parentElement) {
    if (getComputedStyle(node).display === "none") return false;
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
 * It is drawn in a portal on `document.body`, in the modal tier (`z-[100]`),
 * so it covers the whole window above a fullscreen terminal layer (`z-[90]`)
 * and that layer's menus, and stays below alerts.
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
  // The remembered position follows the item while it is there, so the
  // fallback is the item's last position, not the one it was opened at.
  if (byKey >= 0 && byKey !== shown.index) setShown({ index: byKey, key: shown.key });
  const item = items[index]!;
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
      const stops = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) =>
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
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80"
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
