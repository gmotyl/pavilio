import {
  arriveFromNotification,
  NOTIFICATION_CLICK_MESSAGE_TYPE,
  projectTerminalsPath,
} from "../notifications/notificationClickTarget";
import type { ProjectTile } from "./projectTileModel";

/**
 * Cancels the latest tap's wait to dismiss attention. Module state, because Home unmounts on the
 * tap and the wait has to outlive it.
 */
let cancelArrival = () => {};

/**
 * Open a tile's project: on the session the tile names as waiting, which counts as arriving at it,
 * or on the project's last focused session when nobody waits.
 */
export function openProjectTile({ project, line }: ProjectTile, navigate: (path: string) => void): void {
  cancelArrival();
  cancelArrival = () => {};
  if (line.kind !== "waiting") {
    navigate(projectTerminalsPath(project));
    return;
  }
  cancelArrival = arriveFromNotification(
    { type: NOTIFICATION_CLICK_MESSAGE_TYPE, sessionId: line.sessionId, project },
    { projectOf: () => project, navigate },
  );
}
