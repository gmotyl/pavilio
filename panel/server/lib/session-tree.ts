import { execFileSync } from "node:child_process";

/** ppid -> child pids. */
export type ProcessTable = Map<number, number[]>;

export interface ProcessInfo {
  pid: number;
  ppid: number;
  /** First word only, for the rare name that contains a space. */
  name: string;
  args: string;
}

/** A `ps` that hangs would block the whole panel at every keep-awake check. */
const READ_TIMEOUT_MS = 5_000;

let warned = false;

export function childrenOf(processes: Pick<ProcessInfo, "pid" | "ppid">[]): ProcessTable {
  const table: ProcessTable = new Map();
  for (const { pid, ppid } of processes) {
    const kids = table.get(ppid);
    if (kids) kids.push(pid);
    else table.set(ppid, [pid]);
  }
  return table;
}

/** Parse `ps -A -o pid=,ppid=` output into a ppid -> children table. */
export function parsePsTable(text: string): ProcessTable {
  const rows = [];
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]) });
  }
  return childrenOf(rows);
}

/** rootPid plus every transitive child; cycle-safe. */
export function descendants(rootPid: number, table: ProcessTable): Set<number> {
  const seen = new Set<number>([rootPid]);
  const stack = [rootPid];
  while (stack.length > 0) {
    const pid = stack.pop() as number;
    for (const child of table.get(pid) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      stack.push(child);
    }
  }
  return seen;
}

/** Run `ps`; empty output on failure (warns once per process). */
function runPs(args: string[], opts: { env?: NodeJS.ProcessEnv; timeout?: number; killSignal?: NodeJS.Signals } = {}): string {
  try {
    return execFileSync("ps", args, {
      encoding: "utf8",
      // The 1 MiB default throws on a big host and would yield an empty table.
      maxBuffer: 64 * 1024 * 1024,
      ...opts,
    });
  } catch (err) {
    if (!warned) {
      warned = true;
      console.warn("[session-tree] ps failed, process table unavailable:", (err as Error).message);
    }
    return "";
  }
}

/** Snapshot the host process table; empty on failure. */
export function readProcessTable(): ProcessTable {
  return parsePsTable(runPs(["-A", "-o", "pid=,ppid="]));
}

/**
 * Snapshot the host processes with name and command line; empty on failure. Command lines can
 * hold secrets: never log or store them.
 */
export function readProcesses(): ProcessInfo[] {
  // Another locale may print unprintable characters as `.`, which commands use themselves.
  const env = { ...process.env, LC_ALL: "C.UTF-8" };
  const processes: ProcessInfo[] = [];
  const out = runPs(["-A", "-ww", "-o", "pid=,ppid=,comm=,args="], {
    env,
    timeout: READ_TIMEOUT_MS,
    // ps handles SIGTERM itself, and the call returns only once ps has ended.
    killSignal: "SIGKILL",
  });
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line);
    if (m) processes.push({ pid: Number(m[1]), ppid: Number(m[2]), name: m[3], args: m[4] });
  }
  return processes;
}
