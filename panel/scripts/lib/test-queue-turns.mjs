/**
 * Whose turn it is in the machine-wide test queue.
 *
 * The queue is a directory shared by every account on the machine. A call puts a
 * ticket there, and a marker while it runs its tests:
 *
 *   <time>-<pid>.ticket   { user, cwd, pid, start, pidNamespace }
 *   <time>-<pid>.run      the same, plus { group, startedAt, limitMs }
 *
 * There is no lock file and no service. A call creates its marker first and lists
 * the others afterwards, so of two calls starting at once at least one sees the
 * other and withdraws. Files of dead processes are skipped rather than repaired,
 * so a killed call blocks nobody.
 *
 * Plain Node without dependencies: it has to work before `pnpm install`.
 */

import { spawnSync } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const CHECK_INTERVAL_MS = 1000;
/** How long an unreadable file counts, and how far past its limit a marker does. */
const GRACE_MS = 60_000;
const SHARED_MODE = 0o1777;
/** Far more than a queue file needs. A longer one is invalid. */
const MAX_FILE_BYTES = 64 * 1024;
/** `.tmp` is a file still being written; it never counts, but a crash can leave one behind. */
const FILE_NAME = /^(\d+)-(\d+)\.(ticket|run|tmp)$/;

/**
 * The queue directory. `v1` is the file format: clones on different commits share it.
 *
 * `lockRoot` has to be writable for everyone, not just for the caller. Where only
 * root may write to it, root would otherwise queue there and everyone else in /tmp.
 */
export function queueDir(env, lockRoot = "/run/lock") {
  if (env.PAVILIO_TEST_QUEUE_DIR) return env.PAVILIO_TEST_QUEUE_DIR;
  let shared = false;
  try {
    accessSync(lockRoot, constants.W_OK); // also refuses a read-only file system
    shared = (statSync(lockRoot).mode & 0o002) !== 0;
  } catch {
    // missing (macOS) or not writable
  }
  return join(shared ? lockRoot : "/tmp", "pavilio-test-queue/v1");
}

/**
 * Create one level of the queue directory for every account. With `repair`, one
 * that exists gets the right mode too, if this account owns it.
 *
 * Another account may have put a link there, and root would open up whatever
 * directory it points to. So links are refused, and the mode is changed through a
 * descriptor, which stays with the directory that was checked.
 */
function shareDirectory(path, { repair }) {
  let created = true;
  // With the umask out of the way mkdir sets the final mode at once. A chmod
  // afterwards would leave a moment in which another account is locked out.
  const umask = process.umask(0);
  try {
    mkdirSync(path, { mode: SHARED_MODE });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    created = false;
  } finally {
    process.umask(umask);
  }
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch (error) {
    if (error.code !== "ENOTDIR" && error.code !== "ELOOP") throw error;
    throw new Error(`${path} is not a real directory`);
  }
  try {
    const { mode, uid } = fstatSync(fd);
    // Also after creating it: macOS ignores the sticky bit in mkdir.
    const wrong = (mode & 0o7777) !== SHARED_MODE && uid === process.geteuid();
    if (wrong && (created || repair)) fchmodSync(fd, SHARED_MODE);
  } finally {
    closeSync(fd);
  }
}

function prepareDirectory(dir) {
  const parent = dirname(dir);
  mkdirSync(dirname(parent), { recursive: true });
  // Under PAVILIO_TEST_QUEUE_DIR an existing parent can be any directory of the caller's.
  shareDirectory(parent, { repair: false });
  shareDirectory(dir, { repair: true });
}

/** State and start time of a process; undefined when it is gone or hidden from this account. */
function inspect(pid) {
  if (process.platform === "linux") {
    let stat;
    try {
      stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    } catch {
      return undefined;
    }
    // The second field is the program name in parentheses and may itself contain
    // spaces and parentheses, so count from the last one: state is field 3, start 22.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return { state: fields[0], start: fields[19] };
  }
  // Every account has to read the same text, whatever its language and time zone.
  const env = { ...process.env, LC_ALL: "C", TZ: "UTC" };
  const ps = spawnSync("ps", ["-o", "state=", "-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env });
  const match = /^\s*(\S+)\s+(\S.*?)\s*$/.exec(ps.stdout ?? "");
  return match ? { state: match[1], start: match[2] } : undefined;
}

/** Tells a process from a later one with the same pid. Null when it cannot be read. */
export function processStart(pid) {
  return inspect(pid)?.start ?? null;
}

/** Which processes this one can see, where the system has a name for it (Linux). */
function pidNamespace() {
  try {
    return readlinkSync("/proc/self/ns/pid");
  } catch {
    return undefined;
  }
}

/** Whether `target` (a pid, or a negated process group id) exists. */
function exists(target) {
  try {
    process.kill(target, 0);
    return true;
  } catch (error) {
    // Another account's process refuses the signal, so it exists.
    return error.code === "EPERM";
  }
}

const sameStart = (seen, start) => start === null || seen.start === start;

function isProcessAlive({ pid, start }) {
  if (!exists(pid)) return false;
  const seen = inspect(pid);
  if (!seen) return true;
  // A killed process stays visible as a zombie until its parent collects it.
  return !/^[ZX]/.test(seen.state) && sameStart(seen, start);
}

function isGroupAlive({ pid, start }) {
  // The leader may be gone while its workers run. The system does not reuse a pid
  // that still names a group, so a different process there means the group is gone.
  const leader = inspect(pid);
  if (leader && !sameStart(leader, start)) return false;
  return exists(-pid);
}

/**
 * The text of a queue file. Another account may swap its file for a link or a FIFO
 * at any moment, so neither is followed or waited for.
 */
function readText(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${path} is not a file`);
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    const length = readSync(fd, buffer);
    if (length > MAX_FILE_BYTES) throw new Error(`${path} is too long`);
    return buffer.toString("utf8", 0, length);
  } finally {
    closeSync(fd);
  }
}

const isProcess = (value) =>
  Number.isInteger(value?.pid) && value.pid > 0 && (value.start === null || typeof value.start === "string");

/** The content of a queue file, or undefined when it is not (yet) a valid one. */
function parse(text, kind) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isProcess(data) || typeof data.user !== "string" || typeof data.cwd !== "string") return undefined;
  if (kind === "ticket") return data;
  const valid =
    Number.isFinite(data.startedAt) && Number.isFinite(data.limitMs) && (data.group === null || isProcess(data.group));
  return valid ? data : undefined;
}

const byAge = (a, b) => a.time - b.time || a.pid - b.pid;

/** Every file in the queue, oldest call first, each with whether it still counts. */
function readQueue(dir) {
  const now = Date.now();
  const files = [];
  for (const name of readdirSync(dir)) {
    const match = FILE_NAME.exec(name);
    if (!match) continue;
    const [, time, pid, kind] = match;
    const path = join(dir, name);
    let info;
    let data;
    try {
      info = lstatSync(path);
      if (!info.isFile()) continue;
      if (kind !== "tmp") data = parse(readText(path), kind);
    } catch (error) {
      if (error.code === "ENOENT") continue; // its owner has just removed it
    }
    if (!info) continue;
    const overrun = kind === "run" && data !== undefined && now > data.startedAt + data.limitMs + GRACE_MS;
    let live;
    if (!data) live = now - info.mtimeMs <= GRACE_MS;
    else live = !overrun && (isProcessAlive(data) || (kind === "run" && data.group !== null && isGroupAlive(data.group)));
    files.push({ id: `${time}-${pid}`, time: Number(time), pid: Number(pid), kind, path, uid: info.uid, data, live, overrun });
  }
  // A frozen launcher still exists, so its ticket would go on blocking the queue
  // after its marker stopped counting.
  const overrun = new Set(files.filter((file) => file.overrun).map((file) => file.id));
  for (const file of files) if (overrun.has(file.id)) file.live = false;
  return files.sort(byAge);
}

/** Written under another name and renamed, so nobody reads half a file. */
function writeQueueFile(dir, id, kind, data) {
  const temporary = join(dir, `${id}.tmp`);
  rmSync(temporary, { force: true });
  // By descriptor only: the owner of the directory could put a link in this place.
  const fd = openSync(temporary, "wx");
  try {
    writeFileSync(fd, JSON.stringify(data));
    fchmodSync(fd, 0o644); // whatever the umask: other accounts read it
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, join(dir, `${id}.${kind}`));
}

function userName() {
  try {
    return userInfo().username;
  } catch {
    return String(process.geteuid()); // an account without a passwd entry
  }
}

/**
 * Join the queue. The ticket exists when this returns; `leave()` has to run
 * however the call ends.
 *
 * `limitMs` is the run limit. A marker that is a minute past it stops counting,
 * which frees the queue from a launcher that is frozen.
 *
 * @param {string} path the queue directory
 * @param {{ cwd: string, limitMs: number }} options
 */
export function enterQueue(path, { cwd, limitMs }) {
  // One spelling for every use: the system reads `link/..` differently from `join`,
  // and a trailing slash would follow a link.
  const dir = resolve(path);
  prepareDirectory(dir);
  const namespace = pidNamespace();
  const self = {
    user: userName(),
    cwd,
    pid: process.pid,
    start: processStart(process.pid),
    pidNamespace: namespace,
  };
  let time = Date.now();
  // Two calls from one process in the same millisecond.
  while (existsSync(join(dir, `${time}-${process.pid}.ticket`))) time += 1;
  const id = `${time}-${process.pid}`;
  let left = false;

  const writeMarker = (group) =>
    writeQueueFile(dir, id, "run", { ...self, group, startedAt: Date.now(), limitMs });
  const removeOwn = (kind) => rmSync(join(dir, `${id}.${kind}`), { force: true });
  const otherMarkers = (files) => files.filter((file) => file.kind === "run" && file.live && file.id !== id);

  writeQueueFile(dir, id, "ticket", self);

  return {
    /**
     * Resolves when it is this call's turn; the marker is in place by then.
     *
     * `onWait` runs after every look at the queue (once a second) that ends in
     * waiting. `position` 1 is next in line. `holder` is null when nobody runs
     * right now or the marker cannot be read.
     *
     * @param {(waiting: { position: number, holder: { user: string, cwd: string, runningMs: number } | null }) => void} [onWait]
     */
    async waitForTurn(onWait) {
      for (;;) {
        if (left) throw new Error("left the test queue while waiting");
        const files = readQueue(dir);
        const running = otherMarkers(files);
        const older = files.filter(
          (file) => file.kind === "ticket" && file.live && byAge(file, { time, pid: process.pid }) < 0,
        );
        if (running.length === 0 && older.length === 0) {
          // Marker first, then look: the other order lets two calls miss each other.
          writeMarker(null);
          if (otherMarkers(readQueue(dir)).length === 0) return;
          removeOwn("run");
          await sleep(50 + Math.random() * 200);
          continue;
        }
        const runningIds = new Set(running.map((file) => file.id));
        const holder = running.find((file) => file.data)?.data;
        onWait?.({
          position: older.filter((file) => !runningIds.has(file.id)).length + 1,
          holder: holder ? { user: holder.user, cwd: holder.cwd, runningMs: Date.now() - holder.startedAt } : null,
        });
        await sleep(CHECK_INTERVAL_MS);
      }
    },

    /**
     * Note the test process group in the marker, so the queue stays held if this
     * launcher is killed and its tests are not. The run limit counts from here.
     *
     * @param {number} groupPid pid of the group's leader
     */
    recordRun(groupPid) {
      writeMarker({ pid: groupPid, start: processStart(groupPid) });
    },

    /** Remove this call's files and whatever dead calls of the same account left. */
    leave() {
      left = true;
      removeOwn("ticket");
      removeOwn("run");
      // Root could delete other accounts' files despite the sticky bit, so compare.
      const uid = process.geteuid();
      try {
        for (const file of readQueue(dir)) {
          // To a call in a sandbox or container, every process outside looks dead.
          // A file without content was judged by its age alone.
          const judged = !file.data || file.data.pidNamespace === namespace;
          if (!file.live && judged && file.uid === uid) rmSync(file.path, { force: true });
        }
      } catch {
        // Housekeeping only: dead files are skipped anyway, and a failure here
        // must not replace the result of the tests.
      }
    },
  };
}
