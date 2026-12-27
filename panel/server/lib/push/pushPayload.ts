import type { PushIcon, PushPayload } from "../../../shared/api/push";
import { notificationText } from "../../../src/features/notifications/notificationText";
import { resolveProjectMark } from "./projectMark";

/**
 * The most JSON one push can carry: push services take a body of 4096 bytes, and the encryption
 * adds 103 of them (header, padding mark and tag). A longer one is refused, losing the notification.
 */
const MAX_PAYLOAD_BYTES = 4096 - 103;

/**
 * For a session name, which nothing else bounds, and for a project label too long to send whole.
 * With both cut to this, the words always fit: titles and summaries arrive already bounded.
 */
const MAX_NAME_CHARS = 200;

const fits = (payload: PushPayload) => Buffer.byteLength(JSON.stringify(payload)) <= MAX_PAYLOAD_BYTES;

function iconFor(project: string): PushIcon | undefined {
  const resolved = resolveProjectMark(project);
  if (!resolved) return undefined;
  const { mark, color } = resolved;
  if (mark.startsWith("emoji:")) return { emoji: mark.slice("emoji:".length), color };
  return { url: `/api/push/icon/${encodeURIComponent(project)}` };
}

/**
 * What a push carries: the words of the page's own notification, plus the project's mark. When
 * that is too much for one push, the icon goes first, then the end of the project's label.
 */
export function buildPushPayload(input: Parameters<typeof notificationText>[0]): PushPayload {
  const { session, latestUtterance } = input;
  const words = notificationText({
    session: { ...session, name: session.name.slice(0, MAX_NAME_CHARS) },
    latestUtterance,
  });
  const icon = iconFor(session.project);
  const whole = icon ? { ...words, icon } : words;
  if (fits(whole)) return whole;
  if (fits(words)) return words;
  // No folder has a name this long, so there is no project page to open: a tap opens the panel.
  return {
    ...words,
    title: words.title.slice(0, MAX_NAME_CHARS),
    data: { ...words.data, project: "" },
  };
}
