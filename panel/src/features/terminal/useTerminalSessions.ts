import { useState, useEffect, useCallback, useRef } from "react";
import { preferences } from "../../preferences/declarations";
import { clearPreference, readPreference, writePreference } from "../../preferences/store";
import { isPreferenceScope } from "../../preferences/types";
import { destroyTerminal } from "./terminalInstances";
import { useTerminalOrdering } from "./useTerminalOrdering";
import { queryClient } from "../../lib/query/queryClient";
import { loadSessionList, subscribeSessions, TERMINAL_SESSIONS_KEY } from "./sessionStore";
import type { TodoLink } from "../../../shared/api/terminal";

export const TERMINAL_FOCUS_EVENT = "panel-terminal-focus";

/**
 * The project's remembered focused session, and the one way to change it.
 *
 * `terminal.focus` is `portable: false` on purpose: the value is a LIVE SESSION
 * ID, which means nothing on another machine and must never reach a file that
 * gets committed and carried to one. It stays in `localStorage`, exactly where
 * it was — only the key and the codec moved.
 *
 * Both helpers live here, and every writer of the focused session imports
 * them: this hook, `createTerminalSession`, `TerminalsSurface`, and
 * `LeftSidebar`. That is not tidiness — `LeftSidebar`
 * READS this key and drops a focus broadcast whose project does not match, so a
 * reader on a different key from its writers highlights nothing. One pair of
 * functions is what keeps them from drifting apart again.
 *
 * A blank project is not a scope: `storageKey` throws on one rather than
 * letting every project share a single key, so an unresolved project reads the
 * declared default and writes nothing.
 */
export function readTerminalFocus(project: string | null | undefined): string | null {
  if (!isPreferenceScope(project)) return preferences.terminalFocus.default;
  return readPreference(preferences.terminalFocus, project);
}

export function writeTerminalFocus(project: string, sessionId: string | null): void {
  if (!isPreferenceScope(project)) return;
  // Unfocusing CLEARS rather than storing `null`, mirroring the `removeItem`
  // this replaces: "nothing focused" is the absence of a value, not a value.
  if (sessionId) writePreference(preferences.terminalFocus, sessionId, project);
  else clearPreference(preferences.terminalFocus, project);
}

export interface TerminalFocusEventDetail {
  project: string;
  sessionId: string;
}

export function dispatchTerminalFocus(
  project: string,
  sessionId: string,
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<TerminalFocusEventDetail>(TERMINAL_FOCUS_EVENT, {
      detail: { project, sessionId },
    }),
  );
}

export interface SessionMeta {
  id: string;
  name: string;
  project: string;
  cwd: string;
  pid: number;
  createdAt: string;
  /**
   * Volatile display state the process inside the PTY publishes about itself
   * through an OSC title sequence. NEVER an identifier: nothing is looked up,
   * stored or renamed by it, and it rides the session-list poll like any other
   * field. Absent until something in the terminal sets one.
   */
  title?: string;
  /** The todo this is a task terminal for; absent for a plain session. Never changes. */
  todo?: TodoLink;
}

export interface CreateSessionOpts {
  project?: string;
  cwd?: string;
  name?: string;
  runAsUser?: string;
  /** Links the new session to a todo, making it a task terminal. */
  todo?: TodoLink;
}

/**
 * A project name is a directory name, so `.` and `+` are legal in one. Every
 * regex built around a project has to match it literally — `nextProjectName`
 * and `isAutoName` share this so the counter and the label can never disagree
 * about which names are the generated shape.
 */
function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function nextProjectName(
  project: string,
  existing: SessionMeta[],
): string {
  // Collect numeric suffixes already in use for "{project}-N"
  const used = new Set<number>();
  const rx = new RegExp(`^${escapeForRegExp(project)}-(\\d+)$`);
  for (const s of existing) {
    if (s.project !== project) continue;
    const m = rx.exec(s.name);
    if (m) used.add(Number(m[1]));
  }
  let n = 1;
  while (used.has(n)) n++;
  return `${project}-${n}`;
}

/**
 * Whether the session still carries the name the panel generated for it.
 *
 * "Manual" is DERIVED from the name's shape rather than tracked as a flag,
 * because `POST /api/terminal/sessions` cannot report one honestly:
 * `createTerminalSession` sends `opts.name || nextProjectName(...)`, so the
 * server is handed a name on every create and cannot tell a typed one from a
 * computed one. This is the same test `nextProjectName` runs to collect the
 * suffixes already in use, which is why a renamed session dropping out of the
 * auto-named set is established behaviour and not a new rule.
 *
 * The accepted edge: a session renamed by hand to exactly `pavilio-9` re-enters
 * the set, and its title starts showing again.
 */
export function isAutoName(session: Pick<SessionMeta, "name" | "project">): boolean {
  return new RegExp(`^${escapeForRegExp(session.project)}-\\d+$`).test(
    session.name,
  );
}

/**
 * What every wide surface renders: the title only while the name is still
 * generated. Once a human has chosen a name, that choice outranks anything the
 * process inside the terminal publishes — including a title that arrives after
 * the rename.
 */
export function sessionLabel(session: Pick<SessionMeta, "name" | "project" | "title">): string {
  return isAutoName(session) ? session.title ?? session.name : session.name;
}

/** Window event fired after a session moved project; per-project lists refetch. */
export const SESSION_MOVED_EVENT = "pavilio:terminal-session-moved";

export function useTerminalSessions(project: string) {
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [focusedId, setFocusedIdState] = useState<string | null>(() =>
    readTerminalFocus(project),
  );
  // A focus broadcast that named a session this list has not fetched yet (a
  // run launched while the surface is mounted): the adopt effect below must
  // not snap focus back to a listed session before the refresh lands.
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const sessionsRef = useRef<SessionMeta[]>(sessions);
  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  const setFocusedId = useCallback(
    (id: string | null) => {
      setFocusedIdState(id);
      writeTerminalFocus(project, id);
      // Broadcast so other surfaces (sidebar, mobile rail) stay in sync
      // when focus changes from the iTerm grid/spine. Persist first, then
      // dispatch — see LeftSidebar's note on why that order is load-bearing.
      if (id) dispatchTerminalFocus(project, id);
    },
    [project],
  );

  // Order + column layout for this project's scope, shared with the
  // cross-project terminals page (see useTerminalOrdering).
  const ordering = useTerminalOrdering(project, sessions);
  const { syncIds, appendId, removeId } = ordering;

  // Only the latest GET may set the list: an older one answering late (one
  // sent before a create, or for the project the hook showed before a switch)
  // would drop sessions the newer answer delivered. `listProject` is the
  // project the hook shows now, set by the reset effect below.
  const latestFetch = useRef(0);
  const listProject = useRef(project);

  // `fresh: false` serves the shared cache (joining a GET already in flight, so
  // every surface mounting together costs one request); `fresh: true` asks the
  // server again, for a session this list has not seen yet.
  const loadSessions = useCallback(async (fresh: boolean) => {
    const seq = ++latestFetch.current;
    const current = () => seq === latestFetch.current && listProject.current === project;
    let data: SessionMeta[];
    try {
      data = await loadSessionList(fresh);
    } catch {
      // Logged by the store's fetch; a superseded load lands here too.
      return;
    }
    if (!current()) return;
    const filtered = data.filter((s) => s.project === project);
    setSessions(filtered);
    syncIds(filtered.map((s) => s.id));
    // A pending focus is settled by the latest successful answer only: every
    // pending mark starts a GET, so the latest one was sent after it. If that
    // answer still lacks the session, the adopt effect may fall back. A
    // failed GET says nothing about the session, so focus stays on the
    // launched terminal until a later list settles it.
    setPendingFocusId(null);
  }, [project, syncIds]);

  const fetchSessions = useCallback(() => loadSessions(true), [loadSessions]);

  // Follow the shared list after the first answer too: a restore, a frame's
  // refetch or another surface's refresh updates the tab-wide cache, and this
  // project's grid must show it without a remount. A publish is the cache's
  // latest state, so it applies as is; it settles a pending focus only when it
  // delivers that session, because the GET behind it may predate the mark.
  useEffect(() => {
    return subscribeSessions((all) => {
      // Before the first answer the store holds its empty start, not a list:
      // syncing that would prune the stored order.
      if (queryClient.getQueryData(TERMINAL_SESSIONS_KEY) === undefined) return;
      if (listProject.current !== project) return;
      const filtered = all.filter((s) => s.project === project);
      // Another project's change: structural sharing keeps this project's
      // session objects, so nothing here changed and the order is not touched.
      const prev = sessionsRef.current;
      if (filtered.length === prev.length && filtered.every((s, i) => s === prev[i])) return;
      sessionsRef.current = filtered;
      setSessions(filtered);
      syncIds(filtered.map((s) => s.id));
      // A list that CONTAINS the pending session settles it, whenever its GET
      // was sent: the session is shown, so the adopt effect may move focus off
      // it once it is gone. One that lacks it says nothing and keeps it pending.
      setPendingFocusId((pending) =>
        pending !== null && filtered.some((s) => s.id === pending) ? null : pending,
      );
    });
  }, [project, syncIds]);

  useEffect(() => {
    void loadSessions(false);
    // A session moved to another project: this per-project list reads the
    // shared query on demand, so it asks again on the move's signal.
    const onMoved = () => void fetchSessions();
    window.addEventListener(SESSION_MOVED_EVENT, onMoved);
    return () => window.removeEventListener(SESSION_MOVED_EVENT, onMoved);
  }, [loadSessions, fetchSessions]);

  // Adopt the session the surface actually shows when the stored focus cannot
  // name it. The focus key is only written by an explicit act — a sidebar row
  // click, a create, a click in the grid — so arriving any other way (the
  // project row, a Last-open-view bookmark, a pasted URL, a browser profile
  // that has never focused this project) leaves it absent. It also goes stale
  // whenever the session it names is closed, or the panel restarts and hands
  // out new ids. A terminal still renders in every one of those cases, so
  // leaving focus unset is what left the sidebar highlighting nothing while a
  // terminal was plainly open.
  useEffect(() => {
    const open = ordering.orderedSessions;
    if (open.length === 0) return;
    if (focusedId && open.some((s) => s.id === focusedId)) return;
    // Focus was just handed to a session the refresh has not delivered yet;
    // adopting now would steal it from the terminal the user launched.
    if (focusedId && focusedId === pendingFocusId) return;
    // setFocusedId persists and broadcasts, which is how the sidebar and the
    // mobile rail find out — they never read this hook's state directly.
    // A visible session: focus on a minimised one restores it, and a fallback
    // is not the user's pick. Some session is always visible (the grid is
    // never left empty), so `open[0]` is only a defensive fallback.
    const visible = open.find((s) => !ordering.minimisedIds.includes(s.id));
    setFocusedId((visible ?? open[0]).id);
  }, [ordering.orderedSessions, ordering.minimisedIds, focusedId, pendingFocusId, setFocusedId]);

  // When the project changes (no remount — same component instance reused
  // across route navigations), reset state to the new project's stored values.
  // Order and layout reset themselves inside useTerminalOrdering, keyed on the
  // same project string.
  useEffect(() => {
    listProject.current = project;
    setSessions([]);
    setPendingFocusId(null);
    setFocusedIdState(readTerminalFocus(project));
  }, [project]);

  // Listen for "focus this session" broadcasts (e.g. left sidebar click
  // while user is already on this project's iTerm tab, so no remount
  // happens to re-read the stored focus). Also refetch sessions: when the
  // sidebar's "+" button creates a session via direct fetch, our local
  // `sessions` state is stale until we refetch — without this, the new
  // session id is set as focusedId but no terminal renders for it.
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<TerminalFocusEventDetail>).detail;
      if (!detail || detail.project !== project) return;
      // Use the bare state setter and persist directly — calling setFocusedId
      // here would re-dispatch the event and recurse infinitely.
      setFocusedIdState((current) =>
        current === detail.sessionId ? current : detail.sessionId,
      );
      writeTerminalFocus(project, detail.sessionId);
      // Only refetch if the session isn't already in our list — covers
      // sidebar "+" creates and launched runs that haven't propagated to our
      // local sessions yet. Until the latest refresh settles the focus is
      // pending, so the adopt effect leaves it alone; `fetchSessions` clears
      // the mark when that answer lands.
      if (!sessionsRef.current.some((s) => s.id === detail.sessionId)) {
        setPendingFocusId(detail.sessionId);
        void fetchSessions();
      }
    };
    window.addEventListener(TERMINAL_FOCUS_EVENT, handler);
    return () => window.removeEventListener(TERMINAL_FOCUS_EVENT, handler);
  }, [project, fetchSessions]);

  const createSession = useCallback(
    async (opts: CreateSessionOpts = {}) => {
      const targetProject = opts.project ?? project;
      const derivedName =
        opts.name || nextProjectName(targetProject, sessions);
      try {
        const res = await fetch("/api/terminal/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            cwd: opts.cwd,
            name: derivedName,
            project: targetProject,
            runAsUser: opts.runAsUser,
            todo: opts.todo,
          }),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => "");
          console.warn(
            `[terminal] POST /api/terminal/sessions failed: ${res.status} ${text}`,
          );
          return;
        }
        const created: SessionMeta = await res.json();
        if (created.project === project) {
          // Idempotent by id: the server broadcasts the list change before it
          // answers the POST, so the shared-list subscriber may have shown the
          // new session already.
          setSessions((prev) => (prev.some((s) => s.id === created.id) ? prev : [...prev, created]));
          // Reconcile the tiling the same way fetchSessions does — otherwise a
          // custom layout falls out of sync with the session order and the new
          // session is silently missing from the grid until the next poll.
          appendId(created.id);
          setFocusedId(created.id);
        }
        return created;
      } catch (err) {
        console.warn(`[terminal] create session failed:`, err);
      }
    },
    [project, sessions, setFocusedId, appendId],
  );

  const deleteSession = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/terminal/sessions/${id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        console.warn(
          `[terminal] DELETE session ${id} returned ${res.status}`,
        );
        return false;
      }
      destroyTerminal(id);
      setSessions((prev) => prev.filter((s) => s.id !== id));
      // Symmetric with createSession's appendId: drop the tile too, so the
      // survivors absorb the freed space. This surface has no poll to heal a
      // stale layout, and a closed session left in the tiling turns the next
      // terminal into a sliver of its ghost rectangle.
      removeId(id);
      setFocusedIdState((prev) => {
        const next = prev === id ? null : prev;
        writeTerminalFocus(project, next);
        return next;
      });
      return true;
    } catch (err) {
      console.warn(`[terminal] delete session ${id} failed:`, err);
      return false;
    }
    // `project` is read only inside the focus updater, which cannot go stale in a
    // way that matters here; `removeId` is a stable dispatch wrapper.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [removeId]);

  const updateSession = useCallback(
    async (id: string, patch: { name?: string }) => {
      try {
        const res = await fetch(`/api/terminal/sessions/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        if (!res.ok) {
          console.warn(
            `[terminal] PATCH session ${id} returned ${res.status}`,
          );
          return;
        }
        setSessions((prev) =>
          prev.map((s) => (s.id === id ? { ...s, ...patch } : s)),
        );
      } catch (err) {
        console.warn(`[terminal] update session ${id} failed:`, err);
      }
    },
    [],
  );

  const orderedSessions = ordering.orderedSessions;

  return {
    sessions: orderedSessions,
    focusedId,
    setFocusedId,
    createSession,
    deleteSession,
    updateSession,
    fetchSessions,
    reorder: ordering.reorder,
    tiles: ordering.tiles,
    placeTiles: ordering.placeTiles,
    applyPreset: ordering.applyPreset,
    minimisedIds: ordering.minimisedIds,
    minimise: ordering.minimise,
    restore: ordering.restore,
    filter: ordering.filter,
  };
}

/**
 * Compute a short display name (≤ 5 chars) for mobile UI. If the resulting
 * prefix collides with another session in the same list, extend it until
 * unique — never exceeding the full name.
 */
export function mobileShortName(
  session: SessionMeta,
  all: SessionMeta[],
): string {
  const full = session.name;
  if (full.length <= 5) return full;
  // Prefer the suffix after the last dash when all peers share a prefix.
  const dash = full.lastIndexOf("-");
  if (dash > 0) {
    const suffix = full.slice(dash + 1);
    const collides = all.some(
      (s) =>
        s.id !== session.id &&
        s.name.slice(s.name.lastIndexOf("-") + 1) === suffix,
    );
    if (!collides && suffix.length <= 5) return suffix;
  }
  // Fallback: expand a prefix until unique
  for (let len = 5; len <= full.length; len++) {
    const prefix = full.slice(0, len);
    const collides = all.some(
      (s) => s.id !== session.id && s.name.startsWith(prefix),
    );
    if (!collides) return prefix;
  }
  return full;
}
