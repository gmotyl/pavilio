import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { TaskTodoChoice } from "./taskTerminalTodo";

/** `keep` closes only the terminal and leaves the todo as it is. */
export type CloseTaskChoice = TaskTodoChoice | "keep";

interface Props {
  /** The todo the terminal was started for, as the dialog names it. */
  title: string;
  onCancel: () => void;
  onChoose: (choice: CloseTaskChoice) => void;
}

const BTN =
  "px-3 py-1.5 rounded-md border text-[13px] cursor-pointer focus-visible:outline-2 " +
  "focus-visible:outline-(--accent) focus-visible:outline-offset-2";

/**
 * Asks, when one task terminal is closed from the panel, what happens to its todo (mockup):
 * Yes completes it, No only removes `in-progress`, Close kills the terminal and leaves the todo
 * as it is (the plain confirmation's red Close), Cancel keeps the terminal. It replaces the
 * plain kill confirmation for that terminal. Same modal shape as `RecurrenceDialog`: portalled,
 * Escape (capture phase) and a backdrop click cancel, Tab cycles inside. On close, focus goes
 * back to whatever held it when the dialog opened, if still in the document. Focus starts on
 * Cancel, the safe choice.
 */
export function CloseTaskDialog({ title, onCancel, onChoose }: Props) {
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

  return createPortal(
    <div
      data-testid="close-task-backdrop"
      onClick={onCancel}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50"
    >
      <div
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby="close-task-title"
        aria-describedby="close-task-body"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={trapTab}
        className="w-full max-w-[min(420px,calc(100vw-32px))] rounded-[10px] border border-(--border-default) bg-(--bg-elevated) px-4 py-3.5 text-(--text-primary) outline-none"
      >
        <h2 id="close-task-title" className="m-0 mb-1.5 text-sm font-semibold">
          Close the task too?
        </h2>
        <p id="close-task-body" className="m-0 mb-3 text-[13px] text-(--text-secondary) [overflow-wrap:anywhere]">
          The terminal <b className="text-(--text-primary)">{title}</b> was started for a Todoist task. Close the
          task in Todoist as well?
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            data-testid="close-task-cancel"
            onClick={onCancel}
            className={`${BTN} border-(--border-default) bg-transparent text-(--text-secondary) hover:bg-(--bg-hover) hover:text-(--text-primary)`}
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="close-task-keep"
            onClick={() => onChoose("keep")}
            className={`${BTN} font-semibold border-(--red) bg-(--red) text-white`}
          >
            Close
          </button>
          <button
            type="button"
            data-testid="close-task-no"
            onClick={() => onChoose("clear")}
            className={`${BTN} border-(--border-default) bg-transparent text-(--text-secondary) hover:bg-(--bg-hover) hover:text-(--text-primary)`}
          >
            No — clear in progress
          </button>
          <button
            type="button"
            data-testid="close-task-yes"
            onClick={() => onChoose("close")}
            className={`${BTN} border-(--accent) bg-(--accent-dim) text-(--accent)`}
          >
            Yes — close task
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
