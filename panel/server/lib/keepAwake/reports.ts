import type { BackgroundWork } from "../../../shared/api/terminal.js";

/**
 * The latest background work each session's Stop hook reported. Kept in memory only and apart
 * from the session itself: a task command can hold a secret, and everything on a session is
 * written to the snapshot on disk and sent to browsers.
 */
const reports = new Map<string, BackgroundWork>();

/** Replaces the session's report; `undefined` clears it. */
export function setReport(sessionId: string, work: BackgroundWork | undefined): void {
  if (work) reports.set(sessionId, work);
  else reports.delete(sessionId);
}

export function getReport(sessionId: string): BackgroundWork | undefined {
  return reports.get(sessionId);
}

export function removeReport(sessionId: string): void {
  reports.delete(sessionId);
}
