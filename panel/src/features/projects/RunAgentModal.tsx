import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { RunButton } from "../../preferences/declarations";
import { trimAgent, type RunAgent } from "../agents/agentClis";
import { RunAgentFields } from "./RunAgentFields";
import { NO_LAUNCHER_TEXT, useProjectLauncher } from "./useProjectLauncher";
import { RUN_BUTTON_NAMES, useRunAgent } from "./useRunAgent";

const BTN =
  "rounded-md border border-(--border-default) px-3 py-1 text-sm text-(--text-primary) cursor-pointer transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-(--accent)";

/**
 * The agent window: edits one run button's agent override. Nothing is stored
 * before Save, which stores the picked agent or, for Default, removes the
 * override; Cancel, Escape and a backdrop click only close.
 *
 * Opened from a menu, render it outside that menu, which closes and would take
 * the window with it.
 */
export function RunAgentModal({
  project,
  button,
  onClose,
  returnFocus,
}: {
  project: string;
  button: RunButton;
  onClose: () => void;
  /** What gets focus on close, when the element focused at open may be gone by then. */
  returnFocus?: RefObject<HTMLElement | null>;
}) {
  const { override, defaultSummary, setOverride } = useRunAgent(project, button);
  const { offered } = useProjectLauncher(project);
  // The agent being edited, taken once at open; null is Default.
  const [draft, setDraft] = useState<RunAgent | null>(override);
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  // Whether the mouse went down on the backdrop: a text selection dragged out of
  // a field ends in a click on the backdrop too, and must not lose the draft.
  const pressedBackdrop = useRef(false);
  const name = RUN_BUTTON_NAMES[button];

  // Focus the selected choice on open; hand focus back on close.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
    return () => {
      const target = returnFocus?.current ?? opener;
      if (target?.isConnected) target.focus();
    };
  }, [returnFocus]);

  // Window capture phase, so the window owns Escape before a menu or a terminal pane sees it.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  // aria-modal: keep Tab / Shift+Tab cycling inside the dialog.
  const trapTab = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const items = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>("input, select, button") ?? [],
    );
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === dialogRef.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const save = () => {
    setOverride(draft && trimAgent(draft));
    onClose();
  };

  // Portalled to <body>, like ActionModal. React still bubbles its events to the
  // pencil's parents, a card or a row with handlers of its own, so they stop here.
  return createPortal(
    <div
      data-testid="run-agent-modal-backdrop"
      onMouseDown={(e) => {
        e.stopPropagation();
        pressedBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget && pressedBackdrop.current) onClose();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      // A PR row marks itself as the list's current one on focus.
      onFocus={(e) => e.stopPropagation()}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50"
    >
      <div
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={trapTab}
        // Capped at the viewport minus a 16px gutter each side: fits at 390px, scrolls when low.
        className="w-full max-w-[min(440px,calc(100vw-32px))] max-h-[calc(100dvh-32px)] overflow-y-auto rounded-xl p-4 outline-none bg-(--bg-elevated) text-(--text-primary) border border-(--border-subtle)"
      >
        <h2 id={titleId} className="text-[17px] font-semibold">
          {name} agent
        </h2>
        <p className="text-sm mb-3 text-(--text-secondary)">For every {name} in this project.</p>
        <div className="rounded-lg p-2.5 mb-3 border border-(--border-subtle)">
          <RunAgentFields
            agent={draft}
            offered={offered}
            onChange={setDraft}
            defaultChoice={{
              summary: defaultSummary || NO_LAUNCHER_TEXT,
              onSelect: () => setDraft(null),
            }}
          />
        </div>
        <div className="flex justify-end gap-2">
          <button
            data-testid="run-agent-modal-cancel"
            type="button"
            onClick={onClose}
            className={`${BTN} hover:bg-(--bg-hover)`}
          >
            Cancel
          </button>
          <button
            data-testid="run-agent-modal-save"
            type="button"
            onClick={save}
            className={`${BTN} bg-(--bg-hover) hover:bg-(--bg-active)`}
          >
            Save
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
