import {
  ARRIVAL_DISMISS_WAIT_MS,
  arriveFromNotification,
  NOTIFICATION_CLICK_MESSAGE_TYPE,
  projectTerminalsPath,
} from "../notifications/notificationClickTarget";
import { setAnswerPaneOpen } from "../terminal/answerPaneState";
import {
  readTerminalFocus,
  TERMINAL_FOCUS_EVENT,
  type TerminalFocusEventDetail,
} from "../terminal/useTerminalSessions";
import type { ProjectTile } from "./projectTileModel";

/**
 * Cancels what the latest tap still waits for: to dismiss attention, or to learn which session's
 * pane to open. Module state, because Home unmounts on the tap and the wait has to outlive it.
 */
let cancelArrival = () => {};

/** Opens the pane of the session the project's next focus event names. Returns the cancel. */
function openPaneOnNextFocus(project: string): () => void {
  const onFocus = (e: Event) => {
    const { detail } = e as CustomEvent<TerminalFocusEventDetail>;
    if (detail.project !== project) return;
    stop();
    setAnswerPaneOpen(detail.sessionId, true);
  };
  const timer = setTimeout(() => stop(), ARRIVAL_DISMISS_WAIT_MS);
  const stop = () => {
    clearTimeout(timer);
    window.removeEventListener(TERMINAL_FOCUS_EVENT, onFocus);
  };
  window.addEventListener(TERMINAL_FOCUS_EVENT, onFocus);
  return stop;
}

/**
 * Open a tile's project: on the session the tile names as waiting, which counts as arriving at it,
 * or on the project's last focused session when nobody waits. `openPane` also opens that session's
 * answer pane; like a swipe, it keeps the user's choice to hide it.
 */
export function openProjectTile(
  { project, dots, line }: ProjectTile,
  navigate: (path: string) => void,
  { openPane = false }: { openPane?: boolean } = {},
): void {
  cancelArrival();
  cancelArrival = () => {};
  if (line.kind !== "waiting") {
    if (openPane) {
      const stored = readTerminalFocus(project);
      if (stored && dots.some((dot) => dot.sessionId === stored)) setAnswerPaneOpen(stored, true);
      // Never focused, or that session is closed: the project's surface adopts one and says which.
      else cancelArrival = openPaneOnNextFocus(project);
    }
    navigate(projectTerminalsPath(project));
    return;
  }
  if (openPane) setAnswerPaneOpen(line.sessionId, true);
  cancelArrival = arriveFromNotification(
    { type: NOTIFICATION_CLICK_MESSAGE_TYPE, sessionId: line.sessionId, project },
    { projectOf: () => project, navigate },
  );
}
