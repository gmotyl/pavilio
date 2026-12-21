import { statSync } from "node:fs";
import { platform, userInfo } from "node:os";
import {
  agentBindingBody,
  CONVERSATION_ID_MAX,
  CONVERSATION_ID_RE,
  type AgentBinding,
  type RestoreIssue,
} from "../../shared/api/terminal.js";
import { isDirectoryOnThisMachine } from "./discovery";
import { listOsUsers } from "./os-users";
import { readSnapshot, type SnapshotSession } from "./session-snapshot";
import {
  createSession,
  getSession,
  listSessions,
  setSessionAgent,
  type TerminalSessionMeta,
} from "./terminal-manager";

/**
 * Session restore: recreates sessions from the session snapshot with their
 * saved ids and, for a session with an agent binding, types that agent's
 * resume command into the new shell once it is up.
 */

/** How long a silent shell gets before the resume command is typed anyway. */
export const RESUME_FALLBACK_MS = { owner: 2000, runAs: 5000 } as const;

/** How long a shell's output must stay quiet before the resume command is typed. */
export const RESUME_QUIET_MS = 300;

const ABSOLUTE_PATH_RE = /^(\/|[A-Za-z]:[\\/])/;
// C0 controls and DEL: a newline or CR would end the typed line early.
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

/** POSIX single-quoting: `'` becomes `'\''`. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * PowerShell single-quoting: inside '…' a quote is doubled. PowerShell also
 * treats the typographic single quotes as quote characters, so those double too.
 */
function powershellQuote(value: string): string {
  return `'${value.replace(/['\u2018\u2019\u201a\u201b]/g, (q) => q + q)}'`;
}

/**
 * The command that resumes an agent conversation, or `null` when the binding
 * is not safe to type. Re-validated here even though the bind route already
 * checked it: the snapshot is a file on disk, read back after a restart.
 */
export function resumeCommand(
  agent: AgentBinding,
  host: NodeJS.Platform = platform(),
): string | null {
  const { kind, conversationId, cwd } = agent ?? ({} as AgentBinding);
  if (
    typeof conversationId !== "string" ||
    conversationId.length > CONVERSATION_ID_MAX ||
    !CONVERSATION_ID_RE.test(conversationId)
  ) {
    return null;
  }
  if (typeof cwd !== "string" || !ABSOLUTE_PATH_RE.test(cwd) || CONTROL_CHAR_RE.test(cwd)) {
    return null;
  }
  let agentCommand: string;
  switch (kind) {
    case "claude":
      agentCommand = `claude --resume ${conversationId}`;
      break;
    case "codex":
      agentCommand = `codex resume --no-daemon ${conversationId}`;
      break;
    case "opencode":
      agentCommand = `opencode -s ${conversationId}`;
      break;
    default:
      return null;
  }
  // win32 sessions run powershell.exe (terminal-manager's defaultShell):
  // Windows PowerShell 5.1 has no `&&`, so the agent runs only if `$?` says
  // the Set-Location succeeded.
  if (host === "win32") {
    return `Set-Location -LiteralPath ${powershellQuote(cwd)}; if ($?) { ${agentCommand} }`;
  }
  return `cd ${shellQuote(cwd)} && ${agentCommand}`;
}

/**
 * Types `command` + Enter into a session exactly once: when its PTY output,
 * once started, has been quiet for `RESUME_QUIET_MS` (the shell printed its
 * banner and prompt and now waits for input), or `fallbackMs` after spawn,
 * whichever comes first. First output alone is not readiness: a login banner
 * or a run-as wrapper prints before the interactive shell reads its input.
 * Nothing is typed into a session that closed meanwhile.
 */
function typeWhenReady(id: string, command: string, fallbackMs: number): void {
  const session = getSession(id);
  if (!session) return;
  let done = false;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  const fire = () => {
    if (done) return;
    done = true;
    clearTimeout(fallback);
    if (quiet) clearTimeout(quiet);
    subscription.dispose();
    if (getSession(id) !== session) return;
    session.pty.write(`${command}\r`);
  };
  // Every chunk restarts the quiet window.
  const subscription = session.pty.onData(() => {
    if (done) return;
    if (quiet) clearTimeout(quiet);
    quiet = setTimeout(fire, RESUME_QUIET_MS);
    quiet.unref?.();
  });
  const fallback = setTimeout(fire, fallbackMs);
  // A pending resume must never keep the process (or a test run) alive.
  fallback.unref?.();
}

export interface RestoreResult {
  sessions: TerminalSessionMeta[];
  /** Ids that were not recreated, each with why. */
  skipped: RestoreIssue[];
  /** Recreated sessions whose agent was not resumed, each with why. */
  notes: RestoreIssue[];
}

/**
 * True only when `path` is known not to be a directory: missing, or something
 * else. A path that cannot be inspected (EACCES under another account's home,
 * as a run-as agent's cwd may be) is not judged missing, so its resume is
 * still typed and the shell's own `cd` decides.
 */
function directoryIsMissing(path: string): boolean {
  try {
    const stat = statSync(path, { throwIfNoEntry: false });
    return !stat || !stat.isDirectory();
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOTDIR";
  }
}

/** The saved sessions a restore can offer: none while any session is live. */
export function restorableSessions(): SnapshotSession[] {
  if (listSessions().length > 0) return [];
  return readSnapshot()?.sessions ?? [];
}

/**
 * Recreates each snapshot session named in `ids` through `createSession`, so
 * naming, run-as translation and identity files behave as for a new session.
 * Ids not in the snapshot, already live, still closing, or failing to spawn
 * are skipped with a reason (createSession's own refusal carries it); the rest continue. `fallbackCwd` replaces a saved cwd that no
 * longer exists on this machine.
 */
export function restoreSessions(
  ids: string[],
  opts: { fallbackCwd: string; cols?: number; rows?: number },
): RestoreResult {
  const saved = new Map((readSnapshot()?.sessions ?? []).map((s) => [s.id, s]));
  const result: RestoreResult = { sessions: [], skipped: [], notes: [] };
  const live = new Set(listSessions().map((s) => s.id));

  for (const id of ids) {
    const entry = saved.get(id);
    if (!entry) {
      result.skipped.push({ id, reason: "not in the snapshot" });
      continue;
    }
    if (live.has(id) || getSession(id)) {
      result.skipped.push({ id, reason: "already live" });
      continue;
    }
    // createSession spawns an unknown account as the panel owner; a session
    // that ran as someone else must not come back with the owner's rights.
    const runAsUser = entry.runAsUser;
    if (
      runAsUser !== undefined &&
      runAsUser !== userInfo().username &&
      !listOsUsers().some((u) => u.username === runAsUser)
    ) {
      result.skipped.push({ id, reason: `run-as user not found: ${runAsUser}` });
      continue;
    }
    const cwd =
      typeof entry.cwd === "string" && isDirectoryOnThisMachine(entry.cwd)
        ? entry.cwd
        : opts.fallbackCwd;
    let meta: TerminalSessionMeta;
    try {
      meta = createSession({
        id: entry.id,
        cwd,
        cols: opts.cols ?? 80,
        rows: opts.rows ?? 24,
        project: entry.project,
        name: entry.name,
        ...(runAsUser !== undefined ? { runAsUser } : {}),
        ...(entry.todo ? { todo: entry.todo } : {}),
      });
    } catch (err) {
      result.skipped.push({ id, reason: err instanceof Error ? err.message : String(err) });
      continue;
    }
    // Carry the binding over, so a restart before the resumed agent's next
    // Stop hook still finds it in the snapshot.
    const binding = entry.agent ? agentBindingBody.safeParse(entry.agent) : null;
    if (binding?.success && setSessionAgent(meta.id, binding.data)) {
      meta = { ...meta, agent: { ...binding.data } };
    }
    result.sessions.push(meta);

    const command = entry.agent ? resumeCommand(entry.agent) : null;
    // The resume line's `cd` would fail and the agent would never start, while
    // the restore looked complete: say so instead of typing it.
    if (command && directoryIsMissing(entry.agent!.cwd)) {
      result.notes.push({ id: meta.id, reason: `agent working directory not found: ${entry.agent!.cwd}` });
    } else if (command) {
      const fallbackMs = meta.runAsUser ? RESUME_FALLBACK_MS.runAs : RESUME_FALLBACK_MS.owner;
      typeWhenReady(meta.id, command, fallbackMs);
    }
  }
  return result;
}
