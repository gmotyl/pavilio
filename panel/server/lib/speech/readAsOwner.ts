import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { constants, promises as fs } from "node:fs";
import { userInfo } from "node:os";
import type { TerminalOwner } from "../terminal-manager";

/** The same ceiling as a pasted image. */
const MAX_BYTES = 20 * 1024 * 1024;
/** Long enough for a slow disk, short enough that a pipe or device cannot hold a request. */
const TIMEOUT_MS = 5000;
/** Absolute, so no `PATH` lookup decides which program runs as the owner. */
const CAT = "/bin/cat";
/**
 * Switches to the owner before `cat` runs (util-linux). Absolute for the same
 * reason; where it is missing the read is refused, never done as the panel.
 */
const SETPRIV = "/usr/bin/setpriv";
/** Tells an account's uid and groups by its name (coreutils). Absolute as well. */
const ID = "/usr/bin/id";
/** For one account lookup; it also never outlasts the limit of the whole read. */
const LOOKUP_TIMEOUT_MS = 2000;
/** Far more than the group list of any account. */
const LOOKUP_MAX_BYTES = 64 * 1024;
/**
 * A plain account name. It cannot start with `-` or a digit, so the lookup
 * can take it neither for an option nor for a uid.
 */
const ACCOUNT_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}\$?$/;
/** What `id -u` and `id -G` print: decimal numbers with single spaces between. */
const ID_NUMBERS = /^\d{1,10}(?: \d{1,10})*\n?$/;
/** The child gets no supplementary group at all. */
const NO_GROUPS = "--clear-groups";
const DIRECT_CHUNK_BYTES = 64 * 1024;

export type ReadRefusalReason =
  /** More than the size limit; reading stopped there. */
  | "too-large"
  /** Not finished within the time limit, e.g. a named pipe nobody writes to. */
  | "timeout"
  /** Missing, or the reading user has no right to it. */
  | "unreadable"
  /** A directory, pipe, socket or device (only told apart when the panel reads it itself). */
  | "not-a-file"
  /** The child could not be started, e.g. the helper that switches user is missing. */
  | "spawn-failed"
  /** No owner was given on a host with POSIX uids: an unknown or ended session. */
  | "no-owner";

export type ReadAsOwnerResult =
  | { ok: true; bytes: Buffer }
  /** `detail` is for the server log only: it may name an errno or an exit code. */
  | { ok: false; reason: ReadRefusalReason; detail?: string };

export interface ReadAsOwnerOptions {
  /** Size limit in bytes; content of exactly this size is still served. Default 20 MB. */
  maxBytes?: number;
  /** Time limit for the whole read. Default 5 seconds. */
  timeoutMs?: number;
  /** Starts the reading child; `child_process.spawn` by default. */
  spawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  /** The panel process's own identity; `os.userInfo()` by default (`uid` -1 without POSIX uids). */
  panel?: TerminalOwner;
}

const refuse = (reason: ReadRefusalReason, detail?: string): ReadAsOwnerResult => ({
  ok: false,
  reason,
  ...(detail ? { detail } : {}),
});

const errorDetail = (err: unknown): string =>
  (err as NodeJS.ErrnoException)?.code ?? (err instanceof Error ? err.message : String(err));

/**
 * Reads a file with the rights of the user a session runs as.
 *
 * When that user is not the panel's own, a child does the reading and the
 * panel process never opens the file. The child runs with the owner's uid,
 * its gid and the supplementary groups of the account the session was
 * started as — the same as that account's own terminal — and with none of
 * the panel's groups. The kernel then decides access — for the file, its
 * parent folders and any symlink on the way — and nothing can be swapped
 * between a check and the read. A workspace the owner reaches only through a
 * supplementary group is therefore readable.
 *
 * The groups are looked up by the account's name (`owner.username`), never
 * by the uid: accounts can share a uid and differ in groups. When no name is
 * known, it is not a plain account name, the lookup fails, or the name no
 * longer stands for the owner's uid and gid, the child gets no supplementary
 * group at all — the least rights, not a guess.
 *
 * If the panel may not switch users, or the helper that switches is missing,
 * the read is refused: the panel never falls back to reading the file itself.
 *
 * When the owner is the panel's own user, or the host has no POSIX uids
 * (the panel's own `uid` is below zero), the panel reads the file itself.
 * Both ways stop at the size and time limit.
 *
 * An `undefined` owner is what `getSessionOwner` gives for an unknown or
 * ended session, and on a host without POSIX uids for every session. With
 * POSIX uids each live session has an owner — the panel's own identity when
 * it runs as the panel user — so `undefined` there means there is no session
 * whose rights could be used: the read is refused as `no-owner` and nothing
 * is opened. Without POSIX uids `undefined` is the normal case and is read
 * as the panel process; there the caller has to check the session is live.
 *
 * The path is used as given; the caller resolves it to an absolute one.
 */
export function readAsOwner(
  owner: TerminalOwner | undefined,
  path: string,
  options: ReadAsOwnerOptions = {},
): Promise<ReadAsOwnerResult> {
  const maxBytes = options.maxBytes ?? MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const panel = options.panel ?? userInfo();
  const posix = panel.uid >= 0;
  if (!owner && posix) return Promise.resolve(refuse("no-owner"));
  const other =
    owner && posix && (owner.uid !== panel.uid || owner.gid !== panel.gid) ? owner : undefined;
  if (!other) return readDirectly(path, maxBytes, timeoutMs);
  const spawnReader = options.spawn ?? spawn;
  const name = other.username;
  if (name === undefined || !ACCOUNT_NAME.test(name)) {
    return readThroughChild(other, NO_GROUPS, path, maxBytes, timeoutMs, spawnReader);
  }
  // The lookup takes its time out of the limit of the whole read.
  const started = Date.now();
  return accountGroups(other, name, Math.min(LOOKUP_TIMEOUT_MS, timeoutMs), spawnReader).then(
    (groups) =>
      readThroughChild(
        other,
        groups,
        path,
        maxBytes,
        Math.max(0, timeoutMs - (Date.now() - started)),
        spawnReader,
      ),
  );
}

type SpawnReader = NonNullable<ReadAsOwnerOptions["spawn"]>;

/**
 * The `setpriv` option that gives the child the supplementary groups of the
 * account called `name`, or the one that gives it none when that account
 * cannot be shown to be the one `owner` runs as. Never rejects.
 */
async function accountGroups(
  owner: TerminalOwner,
  name: string,
  timeoutMs: number,
  spawnReader: SpawnReader,
): Promise<string> {
  const [uid, groups] = await Promise.all([
    askId("-u", name, timeoutMs, spawnReader),
    askId("-G", name, timeoutMs, spawnReader),
  ]);
  // The name has to stand for the very identity the session runs as: the
  // same uid, and the session's gid among its groups (an account's own
  // primary group always is).
  if (!uid || !groups || uid.length !== 1 || uid[0] !== owner.uid) return NO_GROUPS;
  if (!groups.includes(owner.gid)) return NO_GROUPS;
  // The primary group is already the child's gid.
  const supplementary = [...new Set(groups)].filter((gid) => gid !== owner.gid);
  return supplementary.length > 0 ? `--groups=${supplementary.join(",")}` : NO_GROUPS;
}

/**
 * Runs `id <flag> -- <name>` as the panel and returns the numbers it prints;
 * `undefined` when it fails, takes too long or prints anything else.
 */
function askId(
  flag: "-u" | "-G",
  name: string,
  timeoutMs: number,
  spawnReader: SpawnReader,
): Promise<number[] | undefined> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      // No shell; the name is one argument after `--`. Nothing of the panel's
      // environment is needed to look an account up.
      child = spawnReader(ID, [flag, "--", name], {
        shell: false,
        env: {},
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
    } catch {
      resolve(undefined);
      return;
    }
    let text = "";
    let settled = false;
    const settle = (numbers?: number[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(numbers);
    };
    const stop = () => {
      child.kill("SIGKILL");
      child.stdout?.destroy();
      settle();
    };
    const timer = setTimeout(stop, timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (settled) return;
      text += chunk.toString("latin1");
      if (text.length > LOOKUP_MAX_BYTES) stop();
    });
    // Stays attached after settling, as for the reading child.
    child.on("error", () => settle());
    child.on("close", (code) => {
      if (code !== 0 || !ID_NUMBERS.test(text)) return settle();
      settle(text.trim().split(" ").map(Number));
    });
  });
}

function readThroughChild(
  owner: TerminalOwner,
  groups: string,
  path: string,
  maxBytes: number,
  timeoutMs: number,
  spawnReader: SpawnReader,
): Promise<ReadAsOwnerResult> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      // The helper starts as the panel and switches on its own, then becomes
      // `cat`. Spawning it with `uid`/`gid` instead would drop every
      // supplementary group and leave it no right to set the owner's.
      // No shell, and the last `--` ends cat's options, so the path is one
      // plain file name whatever it holds — including a leading `-`.
      const switchToOwner = [`--reuid=${owner.uid}`, `--regid=${owner.gid}`, groups];
      child = spawnReader(SETPRIV, [...switchToOwner, "--", CAT, "--", path], {
        shell: false,
        // The owner can inspect its own processes: the child gets none of the
        // panel's environment, which holds the panel's secrets.
        env: {},
        // No stdin, so a lone `-` (cat's name for it) reads nothing. stderr
        // would only repeat the path.
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
    } catch (err) {
      // Some spawn failures are thrown rather than emitted.
      resolve(refuse("spawn-failed", errorDetail(err)));
      return;
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const settle = (result: ReadAsOwnerResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!result.ok) chunks.length = 0;
      resolve(result);
    };
    // Refused at a limit: the child may be blocked for good (a pipe, a
    // device), so it is killed outright and not waited for.
    const stop = (reason: ReadRefusalReason) => {
      child.kill("SIGKILL");
      child.stdout?.destroy();
      settle(refuse(reason));
    };
    const timer = setTimeout(() => stop("timeout"), timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) return stop("too-large");
      chunks.push(chunk);
    });
    // Stays attached after settling: a late error must not become an uncaught one.
    child.on("error", (err) => settle(refuse("spawn-failed", errorDetail(err))));
    // `close` comes after the exit and the end of stdout, so the bytes are complete.
    child.on("close", (code, signal) => {
      if (code === 0) settle({ ok: true, bytes: Buffer.concat(chunks, total) });
      // The helper's own refusal (no right to switch, a bad group) ends here
      // too: it exits like a `cat` that could not read.
      else settle(refuse("unreadable", `reader exited with ${code ?? signal}`));
    });
  });
}

async function readDirectly(
  path: string,
  maxBytes: number,
  timeoutMs: number,
): Promise<ReadAsOwnerResult> {
  // A read that is stuck in the kernel cannot be cancelled, so the limit is a
  // race: the reply goes out on time and the read is told to stop at its next
  // step, where it closes the file.
  const state = { expired: false };
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<ReadAsOwnerResult>((resolve) => {
    timer = setTimeout(() => {
      state.expired = true;
      resolve(refuse("timeout"));
    }, timeoutMs);
  });
  try {
    return await Promise.race([readOwnFile(path, maxBytes, state), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Never rejects, so losing the race against the time limit leaves nothing unhandled. */
async function readOwnFile(
  path: string,
  maxBytes: number,
  state: { expired: boolean },
): Promise<ReadAsOwnerResult> {
  let handle: fs.FileHandle | undefined;
  try {
    // Non-blocking, so opening a named pipe returns at once instead of holding
    // a thread until somebody writes to it. Absent on Windows, as are such pipes.
    handle = await fs.open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    // Asked of the open file, not of the path: nothing can be swapped in between.
    const stat = await handle.stat();
    if (!stat.isFile()) return refuse("not-a-file");
    if (stat.size > maxBytes) return refuse("too-large");

    // The size can be wrong (a file still growing, /proc), so the limit is
    // enforced on what actually arrives.
    const chunks: Buffer[] = [];
    let total = 0;
    while (!state.expired) {
      const buffer = Buffer.allocUnsafe(Math.min(DIRECT_CHUNK_BYTES, maxBytes + 1 - total));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) return { ok: true, bytes: Buffer.concat(chunks, total) };
      total += bytesRead;
      if (total > maxBytes) return refuse("too-large");
      chunks.push(buffer.subarray(0, bytesRead));
    }
    return refuse("timeout");
  } catch (err) {
    return refuse("unreadable", errorDetail(err));
  } finally {
    await handle?.close().catch(() => {});
  }
}
