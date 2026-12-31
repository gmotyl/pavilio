import { useCallback, useRef, useState } from "react";
import { Pencil } from "lucide-react";
import type { RunButton } from "../../preferences/declarations";
import { RunAgentModal } from "./RunAgentModal";
import { RUN_BUTTON_NAMES, useRunAgent } from "./useRunAgent";

/**
 * The pencil at a run button: opens the window that edits the button's agent.
 * It never turns disabled, so a blocked button can still be fixed from it.
 *
 * In a menu give it `onOpen` and render {@link RunAgentModal} outside the menu:
 * the menu closes, and a window of the pencil's own would close with it.
 */
export function AgentPencil({
  project,
  button,
  className = "",
  onOpen,
}: {
  project: string;
  button: RunButton;
  /** Size, border and corners, to match what the pencil is joined to. */
  className?: string;
  /** Called instead of opening the pencil's own window. */
  onOpen?: () => void;
}) {
  const { summary } = useRunAgent(project, button);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      <button
        ref={ref}
        data-testid={`agent-pencil-${button}`}
        type="button"
        title={summary || undefined}
        aria-label={`Edit ${RUN_BUTTON_NAMES[button]}'s agent`}
        aria-haspopup="dialog"
        onClick={onOpen ?? (() => setOpen(true))}
        className={`inline-grid place-items-center cursor-pointer text-(--text-secondary) hover:bg-(--bg-hover) hover:text-(--text-primary) focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--accent) ${className}`}
      >
        <Pencil size={12} aria-hidden="true" />
      </button>
      {open && (
        <RunAgentModal project={project} button={button} onClose={close} returnFocus={ref} />
      )}
    </>
  );
}
