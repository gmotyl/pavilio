import * as pty from "node-pty";
import { randomUUID } from "crypto";
import { platform, homedir, userInfo } from "os";
import { removeReport } from "./keepAwake/reports";
import { recordOutput, removeSession } from "./terminalActivity";
import { forgetSessionUtterances } from "./speech/recentUtterances";
import {
  createModeState,
  modePreamble,
  scanModeState,
  type ModeState,
} from "./terminal-mode-state";
import {
  createReplay,
  feedReplay,
  resizeReplay,
  destroyReplay,
} from "./terminalReplay";
import { nextSessionName, removeName, writeName } from "./terminal-identity";
import { createTitleState, scanTitle, type TitleState } from "./terminal-title";
import { listOsUsers, hasGitBindMount } from "./os-users";
import { translateCwd, buildRunAsSpawnCommand } from "./terminal-run-as";
import type { AgentBinding, TodoLink } from "../../shared/api/terminal.js";

export type { AgentBinding, AgentKind } from "../../shared/api/terminal.js";
import { descendants, readProcessTable, type ProcessTable } from "./session-tree";
import {
  freezeSnapshot,
  registerSnapshotSource,
  scheduleSnapshot,
  type SnapshotSession,
} from "./session-snapshot";
import { broadcast } from "../watcher.js";

export interface TerminalSession {
  id: string;
  name: string;
  project: string;
  cwd: string;
  pid: number;
  createdAt: string;
  pty: pty.IPty;
  modeState: ModeState;
  /** Volatile display state from the PTY's OSC title. Never an identifier. */
  title?: string;
  /**
   * The title scanner's carry buffer for a sequence split across two chunks.
   * Server-private: `toMeta` strips it, so it never reaches a client.
   */
  titleState: TitleState;
  /**
   * Home directory this session's identity file lives under — the target
   * user's home for a `runAsUser` session, the panel-owner's own home
   * otherwise. Threaded into `writeName`/`removeName` at every call site so
   * the identity file always lands next to the account that's actually
   * running the PTY (see `terminal-identity.ts`'s header comment).
   */
  identityHomeDir: string;
  /**
   * Numeric POSIX identity the PTY actually runs as — the `runAsUser`
   * target's for a wrapped session, the panel process's own otherwise.
   * Server-private: `toMeta` strips it, so it never reaches a client. It
   * exists so a file the server writes on a session's behalf (a pasted
   * image, say) can be chown'd to the account that has to read it.
   * `undefined` where the host has no POSIX uids at all (win32).
   */
  owner?: TerminalOwner;
  /**
   * The todo this session is a task terminal for — set at create, never
   * changed, gone with the session. Absent (no key at all) for a plain one.
   */
  todo?: TodoLink;
  /**
   * The account this session was spawned as when that is not the panel
   * owner (a wrapped run-as session). Absent (no key) for the owner's own
   * sessions, including an unknown or self-referencing `runAsUser`.
   */
  runAsUser?: string;
  /**
   * The agent conversation running in this session, as last reported by its
   * Stop hook. Replaced on every report; absent until the first one.
   */
  agent?: AgentBinding;
  _suppressRecordUntil?: number;
}

export interface TerminalOwner {
  uid: number;
  gid: number;
  /**
   * The account name a `runAsUser` session was started as. Accounts can
   * share a uid and differ in supplementary groups, so those are looked up
   * by this name. Absent for the panel's own sessions.
   */
  username?: string;
}

export type TerminalSessionMeta = Omit<
  TerminalSession,
  "pty" | "owner" | "titleState"
>;

const sessions = new Map<string, TerminalSession>();

/**
 * Every name ever handed to a session of a project — default-allocated or
 * explicitly supplied — for the lifetime of this process. `createSession`
 * feeds this record, not the live `sessions` map, to `nextSessionName`: the
 * live map only reflects sessions that happen to still be open, so scanning
 * it lets a destroyed session's number come back the moment nothing else is
 * holding it — exactly the collision `nextSessionName`'s own contract rules
 * out ("a closed session's number is never reused"). Entries are appended
 * on create and never pruned on destroy or rename, on purpose: forgetting an
 * assigned name is the bug this record exists to prevent.
 *
 * Memory note: this map is per-process and grows without bound, but every
 * entry is a short name string, so even a very long-lived server holds only
 * a negligible amount of data here.
 */
const assignedNames = new Map<string, string[]>();

function recordAssignedName(project: string, name: string): void {
  const names = assignedNames.get(project);
  if (names) names.push(name);
  else assignedNames.set(project, [name]);
}

/**
 * Test-only: clears the per-project assigned-name record so a test can
 * assert a fresh `<project>-1` allocation without leaking state from
 * earlier tests in the same process. Never called from production code.
 */
export function _resetAssignedNamesForTests(): void {
  assignedNames.clear();
}

function defaultShell(): string {
  if (platform() === "win32") return "powershell.exe";
  return process.env.SHELL || "/bin/zsh";
}

function toMeta(session: TerminalSession): TerminalSessionMeta {
  const { pty: _pty, owner: _owner, titleState: _titleState, ...meta } = session;
  return meta;
}

/** The persistable part of a session, as kept in the session snapshot. */
function toSnapshotSession(session: TerminalSession): SnapshotSession {
  const { id, name, project, cwd, createdAt, title, todo, runAsUser, agent } = session;
  return {
    id,
    name,
    project,
    cwd,
    createdAt,
    ...(title !== undefined ? { title } : {}),
    ...(todo ? { todo: { project: todo.project, taskId: todo.taskId } } : {}),
    ...(runAsUser !== undefined ? { runAsUser } : {}),
    ...(agent ? { agent: { ...agent } } : {}),
  };
}

registerSnapshotSource(() => Array.from(sessions.values()).map(toSnapshotSession));

/**
 * The POSIX identity a session's PTY runs as, for server-side use only —
 * never routed through `toMeta`. `undefined` for an unknown session id, and
 * on a host without POSIX uids.
 */
export function getSessionOwner(id: string): TerminalOwner | undefined {
  return sessions.get(id)?.owner;
}

/**
 * The home directory a session's shell has — the target account's for a
 * `runAsUser` session, the panel's own otherwise. Taken from the session
 * and not looked up by uid: two accounts can share a uid and still have
 * different homes. `undefined` for an unknown session id.
 */
export function getSessionHome(id: string): string | undefined {
  return sessions.get(id)?.identityHomeDir;
}

/** The panel process's own identity; `uid` is -1 on win32, where there is none. */
function panelOwner(): TerminalOwner | undefined {
  const { uid, gid } = userInfo();
  return uid < 0 ? undefined : { uid, gid };
}

/** Set once shutdown starts: no session may be created after the final sweep. */
let closingForShutdown = false;

const listListeners = new Set<() => void>();

/**
 * Every change to the session list goes through here: the snapshot is
 * rewritten (debounced) and open tabs are told to refetch the list. The
 * shutdown sweep sends no frames — its closes are not list changes a tab
 * should react to, and the snapshot is frozen for the same reason.
 */
function sessionsChanged(): void {
  scheduleSnapshot();
  if (closingForShutdown) return;
  broadcast({ type: "terminal-sessions" });
  for (const fn of listListeners) {
    try {
      fn();
    } catch (err) {
      console.error("[terminal] session list listener error", err);
    }
  }
}

/** `fn` runs whenever open tabs are told to refetch the session list. Returns the unsubscribe. */
export function onSessionsChanged(fn: () => void): () => void {
  listListeners.add(fn);
  return () => {
    listListeners.delete(fn);
  };
}

/** Thrown by `createSession` while the panel is shutting down. */
export class PanelShuttingDownError extends Error {
  readonly code = "PANEL_SHUTTING_DOWN";
  constructor() {
    super("Panel is shutting down");
  }
}

/** Test-only: re-open session creation after a `closeAllSessions` call. */
export function __resetShuttingDownForTests(): void {
  closingForShutdown = false;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createSession(opts: {
  /** A restored session's saved id; must be a UUID no live session holds. */
  id?: string;
  cwd: string;
  cols: number;
  rows: number;
  project: string;
  name?: string;
  runAsUser?: string;
  todo?: TodoLink;
}): TerminalSessionMeta {
  if (closingForShutdown) throw new PanelShuttingDownError();
  // Validated before anything spawns: the id becomes an env var, a file name
  // under the identity dir and a map key, so a malformed or live one is fatal.
  if (opts.id !== undefined) {
    if (!UUID_RE.test(opts.id)) throw new Error(`invalid session id: ${opts.id}`);
    if (sessions.has(opts.id)) throw new Error(`session id already live: ${opts.id}`);
    // Its PTY exited but the close is still ending survivors: a session reusing
    // the id now would have its own close join that old, unrelated promise.
    if (pendingCloses.has(opts.id)) throw new Error(`session id still closing: ${opts.id}`);
  }
  const id = opts.id ?? randomUUID();
  const shell = defaultShell();

  // A `runAsUser` that doesn't match a discovered account falls back to the
  // direct-spawn path below, identical to `runAsUser` being omitted — an
  // account removed after being set as a default must surface as a spawn
  // failure later, never a silent no-op here.
  const matchedUser = opts.runAsUser
    ? listOsUsers().find((user) => user.username === opts.runAsUser)
    : undefined;

  // The owner is a normal discovered account too, so the toolbar dropdown
  // can perfectly well list — and the caller pick — the panel-owner's own
  // username as `runAsUser`. That's not a "run as someone else" request, so
  // it must not route through the su/wsl.exe wrapper. Detected by identity
  // (uid/username via `userInfo()`), not by comparing `homeDir` strings:
  // `homedir()` prefers `$HOME` over the passwd-recorded home directory, so
  // a diverged `$HOME` could make a genuine owner match look like a
  // different account under a path comparison.
  const targetUser =
    matchedUser && matchedUser.username !== userInfo().username
      ? matchedUser
      : undefined;

  const identityHomeDir = targetUser?.homeDir ?? homedir();

  let spawnFile = shell;
  let spawnArgs: string[] = [];
  let spawnCwd = opts.cwd;

  if (targetUser) {
    const translated = translateCwd(opts.cwd, homedir(), targetUser.homeDir);
    // translateCwd assumes every account reaches the shared tree through its
    // own `~/git` (a symlink to the bind mount, per workspace-setup's own
    // design) — true for accounts provisioned that way, false for e.g. a
    // pre-existing account whose `~/git` is its own unrelated directory. Only
    // relevant when translation actually fired: an untranslated cwd (no
    // known owner-git prefix) was never going to land under the target's
    // `~/git` in the first place, so an absent link there says nothing about
    // it.
    const translationApplied = translated !== opts.cwd;
    const fallBackToHome = translationApplied && !hasGitBindMount(targetUser.homeDir);
    spawnCwd = fallBackToHome ? targetUser.homeDir : translated;

    const runAsCommand = buildRunAsSpawnCommand({
      user: targetUser,
      cwd: spawnCwd,
      sessionId: id,
      // `su -` resets the environment, so the `{ ...process.env }` below
      // reaches every other terminal but not this one. `startPanel` puts the
      // resolved panel URL here; the token is deliberately NOT carried this
      // way (a `su -c` command line is world-readable in `ps aux`).
      panelUrl: process.env.PAVILIO_PANEL_URL,
      notice: fallBackToHome
        ? `pavilio: ${targetUser.username} has no ~/git link yet, opening $HOME instead of the project directory (expected until that account is set up with the shared tree)`
        : undefined,
    });
    spawnFile = runAsCommand.file;
    spawnArgs = runAsCommand.args;
  }

  const ptyProcess = pty.spawn(spawnFile, spawnArgs, {
    name: "xterm-256color",
    cols: opts.cols,
    rows: opts.rows,
    cwd: spawnCwd,
    env: { ...process.env, TERM: "xterm-256color", PAVILIO_TERMINAL_ID: id },
  });

  const priorNames = assignedNames.get(opts.project) ?? [];
  const providedName = opts.name === undefined || opts.name === "" ? undefined : opts.name;

  const session: TerminalSession = {
    id,
    name: providedName ?? nextSessionName(opts.project, priorNames),
    project: opts.project,
    cwd: opts.cwd,
    pid: ptyProcess.pid,
    createdAt: new Date().toISOString(),
    pty: ptyProcess,
    modeState: createModeState(),
    titleState: createTitleState(),
    identityHomeDir,
    // A wrapped session runs as the target account; every other path (no
    // runAsUser, an unknown one, or the owner's own username) spawns
    // directly and therefore runs as the panel process itself.
    owner: targetUser
      ? { uid: targetUser.uid, gid: targetUser.gid, username: targetUser.username }
      : panelOwner(),
    // Copied, so a caller mutating its object later cannot change the link.
    ...(opts.todo ? { todo: { project: opts.todo.project, taskId: opts.todo.taskId } } : {}),
    ...(targetUser ? { runAsUser: targetUser.username } : {}),
  };

  sessions.set(id, session);
  recordAssignedName(opts.project, session.name);
  writeName(id, session.name, identityHomeDir);
  sessionsChanged();

  // Mirror every PTY output chunk into a headless replay buffer so a client
  // reconnecting later can be sent a serialized snapshot instead of a blank
  // screen. Kept as a separate onData subscription from the mode-scan hook so
  // the two concerns stay isolated.
  createReplay(id, opts.cols, opts.rows);
  ptyProcess.onData((data) => feedReplay(id, data));

  // Scan every PTY output chunk for DEC private mode set/reset sequences
  // so a newly-reconnecting client can receive a preamble that restores
  // the TUI's current mode state (alt screen, mouse tracking, bracketed
  // paste) — those bytes are emitted once at TUI startup and never again.
  ptyProcess.onData((data) => scanModeState(data, session.modeState));

  // Throttle activity-tracker updates: high-volume output (e.g. `cat`ing a
  // large file) would otherwise churn the idle timer thousands of times per
  // second. Missing the final chunk by up to RECORD_THROTTLE_MS is harmless
  // because the 1 s idle-debounce fires afterward anyway.
  const RECORD_THROTTLE_MS = 100;
  let lastRecordedAt = 0;
  ptyProcess.onData(() => {
    if (shouldSuppressRecord(session._suppressRecordUntil, Date.now())) return;
    const now = Date.now();
    if (now - lastRecordedAt >= RECORD_THROTTLE_MS) {
      lastRecordedAt = now;
      recordOutput(id);
    }
  });

  // Read the window title the processes inside the PTY publish (OSC 0/1/2).
  // Display state only: it never becomes the session's name and never touches
  // the identity file — that file is the contract for a process reading its
  // own name from inside the PTY, and a title is not a name.
  //
  // Isolated the same way `sessionStore.notify` isolates a subscriber: this
  // stream also feeds replay and mode state, so a throw in here must not take
  // those down with it.
  ptyProcess.onData((data) => {
    try {
      const title = scanTitle(data, session.titleState);
      // `null` means the chunk said nothing about the title; `""` is a clear.
      if (title === null) return;
      if (title === "") {
        if (session.title === undefined) return;
        delete session.title;
        sessionsChanged();
        return;
      }
      // An unchanged value is not reassigned: an agent's animating prefix
      // republishes the same prose every 960 ms, and it normalises away.
      if (title === session.title) return;
      session.title = title;
      sessionsChanged();
    } catch (err) {
      console.warn("[terminal] title scan threw:", err);
    }
  });

  // The only place a session leaves the map. `closeSession` signals the
  // processes and waits for this event; it never tears anything down itself.
  ptyProcess.onExit(() => {
    destroyReplay(id);
    removeSession(id);
    removeReport(id);
    forgetSessionUtterances(id);
    removeName(id, session.identityHomeDir);
    sessions.delete(id);
    // Frozen during the shutdown sweep, so a panel stop keeps the snapshot.
    sessionsChanged();
    const waiters = exitWaiters.get(id);
    exitWaiters.delete(id);
    for (const wake of waiters ?? []) wake();
  });

  return toMeta(session);
}

export function getSession(id: string): TerminalSession | undefined {
  return sessions.get(id);
}

export function listSessions(): TerminalSessionMeta[] {
  return Array.from(sessions.values()).map(toMeta);
}

/**
 * Binds (or re-binds) the agent conversation running in a session. A later
 * call replaces the earlier binding. `false` for an unknown session id.
 * Every agent turn re-reports its binding; an unchanged one is no list
 * change (no snapshot rewrite, no frame).
 */
export function setSessionAgent(id: string, agent: AgentBinding): boolean {
  const session = sessions.get(id);
  if (!session) return false;
  const current = session.agent;
  if (
    current &&
    current.kind === agent.kind &&
    current.conversationId === agent.conversationId &&
    current.cwd === agent.cwd
  ) {
    return true;
  }
  // Copied, so a caller mutating its object later cannot change the binding.
  session.agent = { kind: agent.kind, conversationId: agent.conversationId, cwd: agent.cwd };
  sessionsChanged();
  return true;
}

export type CloseOutcome = "exited" | "not-found" | "still-alive";

export interface CloseSchedule {
  /** Wait after SIGHUP before SIGTERM; `null` skips SIGTERM entirely. */
  hupToTermMs: number | null;
  /** Wait after SIGTERM (or after SIGHUP when TERM is skipped) before SIGKILL. */
  termToKillMs: number;
  /** Wait after SIGKILL for the PTY to report its exit. */
  afterKillMs: number;
}

export const CLOSE_SCHEDULE: CloseSchedule = {
  hupToTermMs: 2000,
  termToKillMs: 2000,
  afterKillMs: 1000,
};

export const SHUTDOWN_SCHEDULE: CloseSchedule = {
  hupToTermMs: null,
  termToKillMs: 500,
  afterKillMs: 0,
};

interface CloseDeps {
  kill: (pid: number, signal: NodeJS.Signals) => void;
  readTable: () => ProcessTable;
  /** True while `pid` still exists (EPERM counts: it exists, we just may not signal it). */
  isAlive: (pid: number) => boolean;
}

const defaultCloseDeps: CloseDeps = {
  kill: (pid, signal) => {
    try {
      process.kill(pid, signal);
    } catch (err) {
      // ESRCH: the process is already gone, which is what we wanted.
      if ((err as NodeJS.ErrnoException).code === "ESRCH") return;
      console.warn(`[terminal] kill ${signal} ${pid} failed:`, err);
    }
  },
  readTable: readProcessTable,
  isAlive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code !== "ESRCH";
    }
  },
};

let closeDeps: CloseDeps = defaultCloseDeps;

/** Test seam: replace signal delivery and/or the process table reader. */
export function __setCloseDeps(deps?: Partial<CloseDeps>): void {
  closeDeps = deps ? { ...defaultCloseDeps, ...deps } : defaultCloseDeps;
}

/** Wake-ups for closes waiting on a session's PTY exit, keyed by session id. */
const exitWaiters = new Map<string, Array<() => void>>();
/** One in-flight close per session; repeat closes share it. */
const pendingCloses = new Map<string, PendingClose>();

/** A running close plus the hook that lets a later, shorter schedule speed it up. */
interface PendingClose {
  promise: Promise<CloseOutcome>;
  control: CloseControl;
}

interface CloseControl {
  /** The schedule the running close currently follows; only ever tightened. */
  schedule: CloseSchedule;
  /** Interrupts the wait in progress so it re-reads `schedule`. */
  wake?: () => void;
}

/** Field-wise tightest of two schedules; a skipped TERM stays skipped. */
function tighten(a: CloseSchedule, b: CloseSchedule): CloseSchedule {
  return {
    hupToTermMs:
      a.hupToTermMs === null || b.hupToTermMs === null
        ? null
        : Math.min(a.hupToTermMs, b.hupToTermMs),
    termToKillMs: Math.min(a.termToKillMs, b.termToKillMs),
    afterKillMs: Math.min(a.afterKillMs, b.afterKillMs),
  };
}

/** Test-only: how many closes are currently parked waiting on this session's exit. */
export function __exitWaiterCountForTests(id: string): number {
  return exitWaiters.get(id)?.length ?? 0;
}

/** Resolves true when the session's PTY exits within `ms`, false on timeout. */
function waitForExit(id: string, ms: number, control?: CloseControl): Promise<boolean> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Every way out (exit, escalation wake, timeout) drops this waiter.
    const drop = () => {
      if (timer) clearTimeout(timer);
      if (control) control.wake = undefined;
      const current = exitWaiters.get(id);
      if (current) {
        const next = current.filter((w) => w !== wake);
        if (next.length > 0) exitWaiters.set(id, next);
        else exitWaiters.delete(id);
      }
    };
    const wake = () => {
      drop();
      resolve(true);
    };
    if (control) control.wake = wake;
    const list = exitWaiters.get(id) ?? [];
    list.push(wake);
    exitWaiters.set(id, list);
    timer = setTimeout(() => {
      drop();
      resolve(false);
    }, ms);
  });
}

async function runClose(
  session: TerminalSession,
  control: CloseControl,
): Promise<CloseOutcome> {
  const id = session.id;
  const rootPid = session.pty.pid;
  const win = platform() === "win32";
  const tree = new Set<number>([rootPid]);

  const ptyExited = () => !sessions.has(id);
  // Merge, never replace: once a shell dies its children are reparented to
  // init and no longer reachable through parent links. After the PTY exits the
  // root pid may be recycled, so stop reading the table from it.
  const snapshot = () => {
    if (win || ptyExited()) return;
    for (const pid of descendants(rootPid, closeDeps.readTable())) tree.add(pid);
  };
  // The PTY's own pid is alive until its onExit; the rest of the snapshot is
  // probed directly (the PTY is gone, so the table cannot tell us).
  const survivors = () => {
    if (win) return ptyExited() ? [] : [rootPid];
    return Array.from(tree).filter((pid) =>
      pid === rootPid ? !ptyExited() : closeDeps.isAlive(pid),
    );
  };
  const signal = (sig: NodeJS.Signals) => {
    if (win) {
      if (ptyExited()) return;
      try {
        session.pty.kill();
      } catch (err) {
        console.warn("[terminal] pty.kill failed:", err);
      }
      return;
    }
    // Once the PTY is gone only live survivors are targeted (pid reuse).
    const targets = ptyExited() ? survivors() : Array.from(tree);
    for (const pid of targets) closeDeps.kill(pid, sig);
  };
  // Done = PTY exited AND nothing in the snapshot is alive. After a PTY exit
  // with stragglers, keep polling until the window closes.
  // `phaseMs` is re-read on every wake-up so an escalation applies at once.
  const settle = async (phaseMs: () => number): Promise<boolean> => {
    // One deadline per phase: a PTY that exits early must not buy the survivor
    // poll a second full `ms`, or SIGKILL slips past the shutdown budget.
    // Date.now is mocked by fake timers, so tests agree with real time.
    const start = Date.now();
    const step = 50;
    for (;;) {
      const remaining = start + phaseMs() - Date.now();
      if (!ptyExited()) {
        if (remaining <= 0) return false;
        // Woken by exit, timeout or escalation; the loop re-evaluates all three.
        await waitForExit(id, remaining, control);
        continue;
      }
      if (survivors().length === 0) return true;
      if (remaining <= 0) return false;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          control.wake = undefined;
          resolve();
        }, Math.min(step, remaining));
        control.wake = () => {
          clearTimeout(timer);
          control.wake = undefined;
          resolve();
        };
      });
    }
  };

  snapshot();
  signal("SIGHUP");
  if (await settle(() => control.schedule.hupToTermMs ?? control.schedule.termToKillMs)) {
    return "exited";
  }

  // Read after the HUP phase so an escalation that skips TERM is honoured.
  if (control.schedule.hupToTermMs !== null) {
    snapshot();
    signal("SIGTERM");
    if (await settle(() => control.schedule.termToKillMs)) return "exited";
  }

  snapshot();
  signal("SIGKILL");
  if (await settle(() => control.schedule.afterKillMs)) return "exited";
  console.warn(`[terminal] session ${id} still alive after SIGKILL`);
  return "still-alive";
}

function tightenPending(pending: PendingClose, schedule: CloseSchedule): void {
  pending.control.schedule = tighten(pending.control.schedule, schedule);
  pending.control.wake?.();
}

/**
 * End a session's processes and wait for its PTY to exit. Deletes nothing
 * itself: the session leaves the map in the PTY's `onExit` handler.
 */
export function closeSession(
  id: string,
  schedule: CloseSchedule = CLOSE_SCHEDULE,
): Promise<CloseOutcome> {
  const pending = pendingCloses.get(id);
  if (pending) {
    // Same promise, but a tighter schedule (shutdown) speeds the close up.
    tightenPending(pending, schedule);
    return pending.promise;
  }
  const session = sessions.get(id);
  if (!session) return Promise.resolve("not-found");
  const control: CloseControl = { schedule };
  const promise = runClose(session, control).finally(() => {
    pendingCloses.delete(id);
  });
  pendingCloses.set(id, { promise, control });
  return promise;
}

export async function closeAllSessions(schedule: CloseSchedule): Promise<void> {
  closingForShutdown = true;
  // The sweep's closes must neither rewrite nor delete the snapshot.
  freezeSnapshot();
  // Sweep until a pass finds nothing new; each id is closed once, and
  // closeSession itself is bounded by `schedule`, so this terminates.
  const handled = new Set<string>();
  for (;;) {
    // A close can outlive its session (the PTY exited, orphans remain), so the
    // pending closes are swept too, not only the ids still in `sessions`.
    const ids = new Set([...sessions.keys(), ...pendingCloses.keys()]);
    const fresh = Array.from(ids).filter((id) => !handled.has(id));
    if (fresh.length === 0) return;
    for (const id of fresh) handled.add(id);
    await Promise.allSettled(
      fresh.map((id) => {
        const pending = pendingCloses.get(id);
        if (pending) {
          tightenPending(pending, schedule);
          return pending.promise;
        }
        return closeSession(id, schedule);
      }),
    );
  }
}

/**
 * A session's name is the only mutable part of its model. Colour used to live
 * here too; it identifies a *project* now and lives in the `project.color`
 * preference (see `useProjectColors`).
 *
 * Renaming does not touch `assignedNames`: the old default-assigned name
 * (e.g. `contoso-3`) stays recorded even though no live session is called
 * that any more, so the allocator still won't hand it out again.
 */
export function updateSession(
  id: string,
  updates: { name?: string; project?: string },
): boolean {
  const session = sessions.get(id);
  if (!session) return false;
  let changed = false;
  // A move reassigns the project only; process, cwd and name stay put.
  if (updates.project !== undefined && updates.project !== session.project) {
    session.project = updates.project;
    changed = true;
  }
  if (updates.name !== undefined && updates.name !== session.name) {
    session.name = updates.name;
    writeName(id, session.name, session.identityHomeDir);
    changed = true;
  }
  // A no-op PATCH is no list change: no snapshot write, no frame.
  if (changed) sessionsChanged();
  return true;
}

export function resizeSession(id: string, cols: number, rows: number): boolean {
  const session = sessions.get(id);
  if (!session) return false;
  session.pty.resize(cols, rows);
  resizeReplay(id, cols, rows);
  return true;
}

const NUDGE_SUPPRESSION_MS = 700;

export function shouldSuppressRecord(
  suppressUntil: number | undefined,
  now: number,
): boolean {
  return (suppressUntil ?? 0) > now;
}

export function getModePreamble(id: string): string {
  const session = sessions.get(id);
  if (!session) return "";
  return modePreamble(session.modeState);
}

export function nudgeSession(id: string, cols: number, rows: number): boolean {
  const session = sessions.get(id);
  if (!session) return false;
  session._suppressRecordUntil = Date.now() + NUDGE_SUPPRESSION_MS;
  session.pty.resize(Math.max(1, cols - 1), rows);
  setImmediate(() => {
    if (sessions.has(id)) session.pty.resize(cols, rows);
  });
  return true;
}
