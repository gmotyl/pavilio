import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { agentBindingBody, type AgentBinding } from "../../shared/api/terminal.js";

/**
 * Session snapshot: the on-disk copy of the live terminal session list this
 * panel instance keeps current. Rewritten (debounced) on every session change,
 * deleted when the user closes the last session, and left untouched by a panel
 * stop so the next start can offer to restore it.
 *
 * The live list comes from a source registered by terminal-manager, so this
 * module never imports terminal-manager (no import cycle).
 */

export interface SnapshotSession {
  id: string;
  name: string;
  project: string;
  cwd: string;
  createdAt: string;
  title?: string;
  todo?: { project: string; taskId: string };
  runAsUser?: string;
  agent?: AgentBinding;
}

export interface SessionSnapshot {
  version: 1;
  savedAt: string;
  sessions: SnapshotSession[];
}

/**
 * One saved entry as read back from disk, minus `agent` (validated on its own
 * so a bad binding costs only the resume, not the session). Unknown keys are
 * stripped.
 */
const snapshotEntry = z.object({
  id: z.string(),
  name: z.string(),
  project: z.string(),
  cwd: z.string(),
  createdAt: z.string(),
  title: z.string().optional(),
  todo: z.object({ project: z.string(), taskId: z.string() }).optional(),
  runAsUser: z.string().optional(),
});

/** A valid entry, or `null`; an invalid agent binding is dropped from an otherwise valid entry. */
function parseEntry(raw: unknown): SnapshotSession | null {
  const entry = snapshotEntry.safeParse(raw);
  if (!entry.success) return null;
  const agentRaw = (raw as { agent?: unknown }).agent;
  if (agentRaw === undefined) return entry.data;
  const agent = agentBindingBody.safeParse(agentRaw);
  return agent.success ? { ...entry.data, agent: agent.data } : entry.data;
}

const DEFAULT_PORT = 3010;
const DEBOUNCE_MS = 250;

let source: () => SnapshotSession[] = () => [];
let timer: ReturnType<typeof setTimeout> | undefined;
let frozen = false;
/**
 * The port this panel instance actually listens on, once `startPanel` resolved it;
 * `null` when the snapshot is off (an ephemeral port, see `setSnapshotPort`).
 */
let resolvedPort: number | null | undefined;

/** Called once by terminal-manager: how the writer reads the live sessions. */
export function registerSnapshotSource(fn: () => SnapshotSession[]): void {
  source = fn;
}

function stateDir(): string {
  return process.env.PANEL_AUTH_STATE_DIR ?? join(homedir(), ".panel");
}

/**
 * Called by `startPanel` with the port it bound, once listening and before
 * any connection is handled. A configured (non-`PANEL_PORT`) port may be
 * stepped past to a free one, so only the bound port tells two instances'
 * snapshots apart.
 *
 * `null` turns the snapshot off: a panel configured with port 0 binds a
 * different ephemeral port every run, so a file keyed by it could never be
 * found by the next run (and each run would leave another one behind). Such a
 * panel writes no snapshot and offers none.
 */
export function setSnapshotPort(port: number | null): void {
  resolvedPort = port;
}

function port(): number {
  if (resolvedPort !== undefined && resolvedPort !== null) return resolvedPort;
  const raw = process.env.PANEL_PORT?.trim();
  const parsed = raw ? Number(raw) : NaN;
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : DEFAULT_PORT;
}

/** Per port, so a second panel instance never offers another's sessions. */
export function snapshotPath(): string {
  return join(stateDir(), `sessions-${port()}.json`);
}

/** Debounced rewrite; a no-op once the shutdown sweep has frozen the snapshot. */
export function scheduleSnapshot(): void {
  if (frozen || timer) return;
  timer = setTimeout(() => {
    timer = undefined;
    writeNow();
  }, DEBOUNCE_MS);
  // A pending write must never keep the process (or a test run) alive.
  timer.unref?.();
}

/**
 * Stops all further writes and deletes. Called by the shutdown sweep, whose
 * session closes must not empty the snapshot. A write still pending (a change
 * inside the debounce window) is flushed first, synchronously, so a clean
 * stop keeps it; with nothing pending the file is left as it is.
 */
export function freezeSnapshot(): void {
  if (frozen) return;
  if (timer) {
    clearTimeout(timer);
    timer = undefined;
    writeNow();
  }
  frozen = true;
}

function writeNow(): void {
  if (frozen || resolvedPort === null) return;
  const path = snapshotPath();
  try {
    const sessions = source();
    if (sessions.length === 0) {
      rmSync(path, { force: true });
      return;
    }
    const snapshot: SessionSnapshot = { version: 1, savedAt: new Date().toISOString(), sessions };
    mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
    const tmp = `${path}.tmp`;
    // A leftover tmp would keep its old mode; start from a fresh file.
    rmSync(tmp, { force: true });
    // Owner-only: the file holds working directories and conversation ids.
    writeFileSync(tmp, JSON.stringify(snapshot, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    console.warn("[session-snapshot] write failed:", err);
  }
}

/**
 * The saved snapshot, or `null` when missing, unparsable or of an unknown
 * version. Malformed entries are dropped; the rest are returned.
 */
export function readSnapshot(): SessionSnapshot | null {
  if (resolvedPort === null) return null;
  let raw: string;
  try {
    raw = readFileSync(snapshotPath(), "utf8");
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<SessionSnapshot> | null;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.sessions)) return null;
    // A hand-edited or truncated file must not reach restore or the client.
    const sessions = (parsed.sessions as unknown[])
      .map(parseEntry)
      .filter((s): s is SnapshotSession => s !== null);
    return { ...parsed, sessions } as SessionSnapshot;
  } catch (err) {
    console.warn("[session-snapshot] unparsable snapshot:", err);
    return null;
  }
}

/** Test-only: unfreeze, drop any pending write and forget the resolved port. */
export function __resetSnapshotForTests(): void {
  if (timer) clearTimeout(timer);
  timer = undefined;
  frozen = false;
  resolvedPort = undefined;
}
