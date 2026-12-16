import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { TodoTask } from "./useTodoList";

interface Props {
  task: TodoTask;
  onCancel: () => void;
  onConfirm: () => void;
}

const BTN =
  "px-3 py-1.5 rounded-md border text-[13px] cursor-pointer focus-visible:outline-2 " +
  "focus-visible:outline-(--accent) focus-visible:outline-offset-2";

/**
 * Asks before a recurring todo is dropped on Other (mockup): removing its date ends the
 * recurrence. Same modal shape as `ActionModal`: portalled, Escape (capture phase) and a
 * backdrop click cancel, Tab cycles inside. On close, focus goes back to whatever held it when
 * the dialog opened, if that element is still in the document — after a mouse drop that is
 * usually the body, so nothing visible is refocused. Focus starts on Cancel, the safe choice.
 */
export function RecurrenceDialog({ task, onCancel, onConfirm }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const onCancelRef = useRef(onCancel);
  useEffect(() => {
    onCancelRef.current = onCancel;
  });

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onCancelRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // aria-modal: keep Tab / Shift+Tab cycling inside the dialog.
  const trapTab = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const items = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? []);
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === dialogRef.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const repeats = task.due?.string ? `repeats ${task.due.string}` : "repeats";

  return createPortal(
    <div
      data-testid="recurrence-backdrop"
      onClick={onCancel}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50"
    >
      <div
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby="recurrence-title"
        aria-describedby="recurrence-body"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={trapTab}
        className="w-full max-w-[min(420px,calc(100vw-32px))] rounded-[10px] border border-(--border-default) bg-(--bg-elevated) px-4 py-3.5 text-(--text-primary) outline-none"
      >
        <h2 id="recurrence-title" className="m-0 mb-1.5 text-sm font-semibold">
          Remove the recurrence?
        </h2>
        <p id="recurrence-body" className="m-0 mb-3 text-[13px] text-(--text-secondary) [overflow-wrap:anywhere]">
          <b className="text-(--text-primary)">{task.title}</b> {repeats}. Moving it to Other removes its date and
          ends the recurrence.
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            data-testid="recurrence-cancel"
            onClick={onCancel}
            className={`${BTN} border-(--border-default) bg-transparent text-(--text-secondary) hover:bg-(--bg-hover) hover:text-(--text-primary)`}
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="recurrence-confirm"
            onClick={onConfirm}
            className={`${BTN} border-(--red) bg-(--red-dim) text-(--red)`}
          >
            Remove date and recurrence
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
