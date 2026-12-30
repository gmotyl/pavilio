/**
 * The answers a browser can still be showing: the last few utterances of every
 * live session, findable by id. `/api/speech/latest` keeps its own
 * one-per-session map; this store is only for looking an answer up again, for
 * example to serve an image that the answer names.
 *
 * In memory only, like the latest-per-session map: the answers end with their
 * session and with a panel restart.
 */
export interface RecentUtterance {
  /** Server-assigned utterance id. */
  id: string;
  /** The session (terminal cell) the answer belongs to. */
  sessionId: string;
  /** Raw answer markdown, exactly as it was posted. */
  text: string;
}

/**
 * The most the browser's queue can hold for one session: 5 previous answers,
 * the current one and 5 pending.
 */
const ANSWERS_PER_SESSION = 11;

/** sessionId → its utterance ids, oldest first. */
const idsBySession = new Map<string, string[]>();
const byId = new Map<string, RecentUtterance>();

/** Remembers an answer; the session's oldest one goes when it has too many. */
export function rememberUtterance(utterance: RecentUtterance): void {
  const { id, sessionId, text } = utterance;
  let ids = idsBySession.get(sessionId);
  if (!ids) {
    ids = [];
    idsBySession.set(sessionId, ids);
  }
  ids.push(id);
  byId.set(id, { id, sessionId, text });
  while (ids.length > ANSWERS_PER_SESSION) byId.delete(ids.shift()!);
}

/** The remembered answer with this id, if its session still holds it. */
export function findUtterance(id: string): RecentUtterance | undefined {
  return byId.get(id);
}

/** Drops every answer of a session. Called when the session ends. */
export function forgetSessionUtterances(sessionId: string): void {
  for (const id of idsBySession.get(sessionId) ?? []) byId.delete(id);
  idsBySession.delete(sessionId);
}
