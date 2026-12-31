/**
 * The **answer alert**: an in-page info card raised for every answer that
 * ARRIVES, in any cell, whatever its speech mode — so an answer landing in a
 * cell (or a project) the user is not looking at is noticed without listening
 * for it.
 *
 * Two things keep it from being noise:
 *
 * - The cell the user is already looking at raises nothing: the focused cell,
 *   while its project's terminals are on screen and the tab is visible. A
 *   hidden tab is not looking at anything, so there even that cell raises one.
 * - Only a LIVE arrival counts. Answers recovered from `/api/speech/latest` —
 *   the mount hydration and a reconnect's catch-up (ADR 0017) — are shown in
 *   their cells, never announced: they are the past, not news.
 *
 * One card per cell (`answer-<sessionId>`): a second answer while the first's
 * card is up refreshes it in place rather than stacking. Clicking the card
 * arrives at the cell as a press on the player's label does (`arriveAtCell`):
 * a system notification's tap, except that it may lead to another tab than
 * iTerm, or to none.
 *
 * The decision is pure; the raise is a thin call into the alerts store. The
 * provider supplies everything this cannot know itself (the session list,
 * what is on screen, the router's navigate) — see `SpeechHostProvider`.
 */
import { alerts } from "../alerts/store";
import {
  arriveFromNotification,
  NOTIFICATION_CLICK_MESSAGE_TYPE,
} from "../notifications/notificationClickTarget";
import { answerPreview, terminalLabel } from "../notifications/notificationText";
import { matchProjectFromPath } from "../projects/matchProjectFromPath";

/**
 * The "looked at" predicate: the cell is the one on screen
 * (`focusedVisibleSessionId`) and the tab is visible. A hidden tab looks at
 * nothing.
 */
export function isLookedAt(
  sessionId: string,
  focusedVisibleSessionId: string | null,
  documentVisible: boolean,
): boolean {
  return documentVisible && focusedVisibleSessionId === sessionId;
}

export function shouldRaiseAnswerAlert(input: {
  sessionId: string;
  recovered: boolean;
  focusedVisibleSessionId: string | null;
  documentVisible: boolean;
}): boolean {
  const { sessionId, recovered, focusedVisibleSessionId, documentVisible } = input;
  if (recovered) return false;
  return !isLookedAt(sessionId, focusedVisibleSessionId, documentVisible);
}

export function raiseAnswerAlert(input: {
  sessionId: string;
  project: string;
  terminalLabel: string;
  markdown: string;
  arrive: () => void;
}): void {
  const { sessionId, project, terminalLabel: label, markdown, arrive } = input;
  const detail = answerPreview(markdown);
  alerts.info(`${project} · ${label}`, {
    id: `answer-${sessionId}`,
    project,
    detail: detail || undefined,
    onClick: arrive,
  });
}

/** What the alert needs from the panel around the speech host. */
export interface AnswerAlertDeps {
  /** The session's project and names, or undefined for a session the panel does not know. */
  sessionOf: (sessionId: string) => { project: string; name: string; title?: string } | undefined;
  /** The focused cell, when its project's terminals are on screen; else null. */
  focusedVisibleSessionId: () => string | null;
  documentVisible: () => boolean;
  /** The router's navigate, for the click. */
  navigate: (path: string) => void;
  /**
   * Whether the terminal drawer is on screen over one of the project's pages
   * (see `drawerShowsProject`). The click then switches the drawer's cell and
   * stays on the page: it leads neither to `returnPath` nor to the iTerm tab.
   */
  drawerShows?: (project: string) => boolean;
  /**
   * Where the click leads instead of the project's iTerm tab (see
   * `returnPathFor`); null, or no reader at all, is the iTerm tab.
   */
  returnPath?: (project: string) => string | null;
}

/**
 * Decides and raises for one answer the channel took up. `recovered` is the
 * channel's own word for it: true for anything read off `/latest`.
 *
 * An answer for a session the panel does not list raises nothing: there is no
 * project to name or to arrive at.
 */
export function alertOnAnswer(
  answer: { sessionId: string; text: string },
  recovered: boolean,
  deps: AnswerAlertDeps,
): void {
  const { sessionId, text } = answer;
  const raise = shouldRaiseAnswerAlert({
    sessionId,
    recovered,
    focusedVisibleSessionId: deps.focusedVisibleSessionId(),
    documentVisible: deps.documentVisible(),
  });
  if (!raise) return;
  const session = deps.sessionOf(sessionId);
  if (!session) return;

  raiseAnswerAlert({
    sessionId,
    project: session.project,
    terminalLabel: terminalLabel(session),
    markdown: text,
    arrive: () => arriveAtCell(sessionId, session.project, deps),
  });
}

/**
 * The arrival shared by the answer alert and the player's label: focus the cell,
 * clear its attention LED and go to its project. `arriveFromNotification` does
 * all of it, as for a tapped system notification; only where the navigation
 * leads differs. It is the project's `returnPath` when there is one, else the
 * iTerm tab, and there is none while the drawer already shows the project.
 */
export function arriveAtCell(
  sessionId: string,
  project: string,
  deps: Pick<AnswerAlertDeps, "sessionOf" | "navigate" | "drawerShows" | "returnPath">,
): void {
  // The drawer already shows this project's terminals over the page the user
  // is on: focusing the cell there is enough, any navigation would only throw
  // them off that page.
  const stay = deps.drawerShows?.(project) ?? false;
  const returnPath = deps.returnPath?.(project) ?? null;
  // The dismiss wait it returns times itself out, and a click is a one-off;
  // nothing here outlives it to cancel it.
  arriveFromNotification(
    { type: NOTIFICATION_CLICK_MESSAGE_TYPE, sessionId, project },
    {
      projectOf: (id) => deps.sessionOf(id)?.project,
      navigate: stay ? () => {} : (iterm) => deps.navigate(returnPath ?? iterm),
    },
  );
}

/**
 * Whether the terminal drawer shows `project`'s terminals over the page at
 * `pathname`: one of that project's pages other than its terminals tab (which
 * is the full-page view, not the drawer), with the drawer on screen there. Asked
 * about the current page, and by `returnPathFor` about the page to land on.
 */
export function drawerShowsProject(
  pathname: string,
  drawerVisible: boolean,
  project: string,
): boolean {
  if (!drawerVisible) return false;
  const match = matchProjectFromPath(pathname);
  return !!match && match.name === project && match.section !== "iterm";
}

/**
 * The project's last path when the drawer would show the project's terminals
 * there, else null. `drawerReady` is the drawer left open on a viewport with
 * room for it: a drawer closed there would leave the cell out of sight.
 */
export function returnPathFor(
  project: string,
  lastPath: string | null,
  drawerReady: boolean,
): string | null {
  if (lastPath === null) return null;
  const [pathname] = lastPath.split(/[?#]/, 1);
  return drawerShowsProject(pathname, drawerReady, project) ? lastPath : null;
}

/**
 * The focused cell when its project's terminals are on screen — the project's
 * terminals tab, or the terminal drawer over another of its tabs — else null.
 * In the grid every cell is visible; in Max and on a phone the focused one is
 * the one shown (`visibleSessionId`), so "focused" is the cell being looked at
 * either way. The standalone `/terminals` page has its own focus, which it
 * publishes (`readStandaloneFocus`); that cell counts as looked at there.
 */
export function focusedVisibleSessionIdFor(
  pathname: string,
  drawerVisible: boolean,
  readFocus: (project: string) => string | null,
  readStandaloneFocus: () => string | null = () => null,
): string | null {
  if (pathname.replace(/\/+$/, "") === "/terminals") return readStandaloneFocus();
  const match = matchProjectFromPath(pathname);
  if (!match) return null;
  if (match.section !== "iterm" && !drawerVisible) return null;
  return readFocus(match.name);
}
