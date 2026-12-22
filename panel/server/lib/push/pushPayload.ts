import type { PushIcon, PushPayload } from "../../../shared/api/push";
import { notificationText } from "../../../src/features/notifications/notificationText";
import { resolveProjectMark } from "./projectMark";

/**
 * Nothing else bounds a session name, and one long enough would push the
 * payload past the 4 KB a push may carry, losing the notification. Titles and
 * previews arrive already bounded.
 */
const MAX_NAME_CHARS = 200;

function iconFor(project: string): PushIcon | undefined {
  const resolved = resolveProjectMark(project);
  if (!resolved) return undefined;
  const { mark, color } = resolved;
  if (mark.startsWith("emoji:")) return { emoji: mark.slice("emoji:".length), color };
  return { url: `/api/push/icon/${encodeURIComponent(project)}` };
}

/** What a push carries: the words of the page's own notification, plus the project's mark. */
export function buildPushPayload(input: Parameters<typeof notificationText>[0]): PushPayload {
  const { session, latestUtterance } = input;
  const icon = iconFor(session.project);
  return {
    ...notificationText({
      session: { ...session, name: session.name.slice(0, MAX_NAME_CHARS) },
      latestUtterance,
    }),
    ...(icon ? { icon } : {}),
  };
}
