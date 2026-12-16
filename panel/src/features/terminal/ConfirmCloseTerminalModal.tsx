import { useContext, useEffect, useRef } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import type { TodoLink } from "../../../shared/api/terminal";
import { CloseTaskDialog } from "./CloseTaskDialog";
import { settleTaskTodo, taskTodoTitle } from "./taskTerminalTodo";

export interface BulkCloseTarget {
  /** `todo` marks a task terminal: closing it clears its todo's `in-progress`. */
  sessions: { id: string; name: string; working: boolean; todo?: TodoLink }[];
  /** true for "Close others", false for "Close all". */
  others: boolean;
}

interface Props {
  /**
   * Single-session close (unchanged copy). With a `todo` link (a task terminal) the
   * `CloseTaskDialog` question replaces the plain confirmation.
   */
  session?: { id: string; name: string; todo?: TodoLink } | null;
  /** Bulk close — takes precedence over `session` when set. */
  bulk?: BulkCloseTarget | null;
  onCancel: () => void;
  /**
   * Kills the sessions and resolves with the ids that were actually killed. A task terminal's
   * todo is settled only once its kill succeeded, so a failed kill leaves the todo as it was.
   */
  onConfirm: (ids: string[]) => Promise<readonly string[]>;
}

/**
 * The confirmation every panel close goes through. A single task terminal asks what happens to
 * its todo instead; a bulk close keeps its one confirmation and clears `in-progress` on the todo
 * of every task terminal it closes. A failed todo write alerts; the terminal closes regardless.
 * The query cache is optional (read through the context, not `useQueryClient`): without one the
 * writes still go out, only the cached todo list is not refreshed.
 */
export function ConfirmCloseTerminalModal(props: Props) {
  const client = useContext(QueryClientContext);
  const { session, bulk, onCancel, onConfirm } = props;

  if (!bulk && session?.todo) {
    const { id, name, todo } = session;
    const title = taskTodoTitle(client, todo, name);
    return (
      <CloseTaskDialog
        key={id}
        title={title}
        onCancel={onCancel}
        onChoose={(choice) => {
          void onConfirm([id]).then((killed) => {
            if (choice !== "keep" && killed.includes(id)) return settleTaskTodo(todo, title, choice, client);
          });
        }}
      />
    );
  }

  return (
    <PlainConfirm
      {...props}
      onConfirm={(ids) => {
        // Titles are read now, while the cached list still names every todo.
        const tasks = (bulk?.sessions ?? []).flatMap((s) =>
          s.todo && ids.includes(s.id) ? [{ id: s.id, todo: s.todo, title: taskTodoTitle(client, s.todo, s.name) }] : [],
        );
        const killing = onConfirm(ids);
        void killing.then((killed) => {
          for (const t of tasks) if (killed.includes(t.id)) void settleTaskTodo(t.todo, t.title, "clear", client);
        });
        return killing;
      }}
    />
  );
}

function PlainConfirm({
  session = null,
  bulk = null,
  onCancel,
  onConfirm,
}: Props) {
  const ids = bulk
    ? bulk.sessions.map((s) => s.id)
    : session
      ? [session.id]
      : [];
  const open = ids.length > 0;
  // Stable key so the focus/keydown effect only re-runs on a new target.
  const targetKey = open ? `${bulk ? "bulk" : "one"}:${ids.join(",")}` : null;
  const idsRef = useRef(ids);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  // Parents pass inline callbacks, so their identity changes every render.
  // Route them through refs so the keydown effect can depend only on
  // sessionName — otherwise we'd re-focus the Close button on every parent
  // update and steal focus away from Cancel if the user Tab'd to it.
  const onCancelRef = useRef(onCancel);
  const onConfirmRef = useRef(onConfirm);

  useEffect(() => {
    onCancelRef.current = onCancel;
    onConfirmRef.current = onConfirm;
    idsRef.current = ids;
  });

  useEffect(() => {
    if (!targetKey) return;
    closeBtnRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancelRef.current();
      } else if (e.key === "Enter") {
        // If a button is focused, let native activation handle it —
        // otherwise pressing Enter with Cancel focused would confirm.
        if (document.activeElement?.tagName === "BUTTON") return;
        e.preventDefault();
        void onConfirmRef.current(idsRef.current);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [targetKey]);

  if (!open) return null;

  const count = ids.length;
  const working = bulk ? bulk.sessions.filter((s) => s.working).length : 0;
  const title = bulk
    ? `Close ${count} ${bulk.others ? "other " : ""}terminal${count === 1 ? "" : "s"}?`
    : `Close terminal "${session?.name}"?`;

  return (
    <div
      data-testid="modal-backdrop"
      onClick={onCancel}
      className="fixed inset-0 z-[100] flex items-center justify-center"
      style={{ background: "rgba(0,0,0,0.5)" }}
    >
      <div
        role="alertdialog"
        aria-labelledby="confirm-close-title"
        onClick={(e) => e.stopPropagation()}
        className="w-[90vw] max-w-[380px] rounded-lg p-4"
        style={{
          background: "var(--bg-elevated)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
      >
        <h2
          id="confirm-close-title"
          className="text-[14px] font-semibold mb-1"
        >
          {title}
        </h2>
        {bulk && (
          <ul
            data-testid="confirm-close-terminal-list"
            className="text-[12.5px] mb-2 max-h-[160px] overflow-auto font-mono"
            style={{ color: "var(--text-primary)" }}
          >
            {bulk.sessions.map((s) => (
              <li key={s.id}>{s.name}</li>
            ))}
          </ul>
        )}
        {working > 0 && (
          <p
            data-testid="confirm-close-terminal-warning"
            className="text-[12.5px] mb-2"
            style={{ color: "var(--yellow, #e0af68)" }}
          >
            {working} have a working agent.
          </p>
        )}
        <p
          className="text-[12.5px] mb-4"
          style={{ color: "var(--text-secondary)" }}
        >
          The shell will be killed. Output is not saved.
        </p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            data-testid="confirm-close-terminal-cancel"
            onClick={onCancel}
            className="px-3 py-1.5 rounded-md text-[12.5px]"
            style={{
              background: "var(--bg-base)",
              color: "var(--text-secondary)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            Cancel
          </button>
          <button
            ref={closeBtnRef}
            autoFocus
            type="button"
            data-testid="confirm-close-terminal-confirm"
            onClick={() => void onConfirm(ids)}
            className="px-3 py-1.5 rounded-md text-[12.5px] font-semibold"
            style={{
              background: "var(--red, #f7768e)",
              color: "white",
              border: "1px solid var(--red, #f7768e)",
            }}
          >
            {bulk ? `Close ${count}` : "Close"}
          </button>
        </div>
      </div>
    </div>
  );
}
