import { describe, expect, it } from "vitest";
import type { BackgroundWork } from "../../../../shared/api/terminal";
import type { ProcessInfo } from "../../session-tree";
import { hasWork, MIN_BUSY_MS, WAKEUP_WINDOW_MS, type SessionFacts } from "../work";

const NOW = 10_000_000;
const PREVIOUS = NOW - 60_000;
const MINUTE = 60_000;

const facts = (over: Partial<SessionFacts> = {}): SessionFacts => ({
  state: "idle",
  since: NOW - 5 * MINUTE,
  longBusyEndedAt: null,
  rootPid: 100,
  ...over,
});

const COMMAND = "sleep 40 && echo 'it is done'";
const wrapped = (quoted: string) => `/usr/bin/zsh -c source /tmp/snapshot.sh && eval '${quoted}' < /dev/null && pwd -P`;

const shell: ProcessInfo = { pid: 100, ppid: 1, name: "zsh", args: "-zsh" };
const claude: ProcessInfo = { pid: 101, ppid: 100, name: "claude", args: "claude" };
const task: ProcessInfo = {
  pid: 102,
  ppid: 101,
  name: "zsh",
  args: wrapped(`sleep 40 && echo '"'"'it is done'"'"'`),
};

const work = (over: Partial<BackgroundWork> = {}): BackgroundWork => ({ tasks: [], wakeups: [], ...over });
const shellTask = (command?: string) => work({ tasks: [{ type: "shell", ...(command ? { command } : {}) }] });
const check = (s: SessionFacts, processes: ProcessInfo[] = [shell, claude, task]) =>
  hasWork(s, processes, NOW, PREVIOUS);

describe("the work rule", () => {
  it("a session busy for 15 s has work, a 7 s one does not", () => {
    expect(check(facts({ state: "busy", since: NOW - MIN_BUSY_MS }))).toBe(true);
    expect(check(facts({ state: "busy", since: NOW - 7_000 }))).toBe(false);
  });

  it("14 s of busy is not work, 15 s is", () => {
    expect(check(facts({ state: "busy", since: NOW - 14_000 }))).toBe(false);
    expect(check(facts({ state: "busy", since: NOW - 15_000 }))).toBe(true);
  });

  it("a long busy spell counts until the check after it ended", () => {
    const s = facts({ longBusyEndedAt: NOW - 30_000 });
    expect(hasWork(s, [], NOW, PREVIOUS)).toBe(true);
    expect(hasWork(s, [], NOW + MINUTE, NOW)).toBe(false);
  });

  it("attention and idle without a report have no work", () => {
    expect(check(facts({ state: "attention" }))).toBe(false);
    expect(check(facts({ state: "idle" }))).toBe(false);
    expect(check(facts({ state: "attention", report: work() }))).toBe(false);
  });

  it("a live background task counts in attention and in idle", () => {
    expect(check(facts({ state: "attention", report: shellTask(COMMAND) }))).toBe(true);
    expect(check(facts({ state: "idle", report: shellTask(COMMAND) }))).toBe(true);
  });

  it("a task without a command counts while claude runs", () => {
    expect(check(facts({ report: shellTask() }), [shell, claude])).toBe(true);
    expect(check(facts({ report: shellTask() }), [shell])).toBe(false);
  });

  it("a task whose process is gone does not count", () => {
    expect(check(facts({ report: shellTask(COMMAND) }), [shell, claude])).toBe(false);
  });

  it("the same command in another session does not count", () => {
    const elsewhere = [{ ...shell, pid: 200 }, { ...task, ppid: 200 }];
    expect(check(facts({ report: shellTask(COMMAND) }), [shell, claude, ...elsewhere])).toBe(false);
  });

  it("a quoted command matches its shell wrapper", () => {
    const command = `grep "a b" file\\ name; echo 'x'`;
    const args = wrapped(`grep "a b" file\\ name; echo '"'"'x'"'"'`);
    expect(check(facts({ report: shellTask(command) }), [shell, claude, { ...task, args }])).toBe(true);
  });

  it("a command cut to its first part matches", () => {
    const report = shellTask(COMMAND.slice(0, 20));
    expect(check(facts({ report }))).toBe(true);
  });

  // ps prints a newline as a space, a tab as `?`, and non-ASCII letters as `?` in the C locale.
  it("a command that ps cannot print as it is still matches", () => {
    const command = "for i in 1 2; do\n\techo zażółć\ndone";
    for (const word of ["zażółć", "za????????"]) {
      const args = wrapped(`for i in 1 2; do ?echo ${word} done`);
      expect(check(facts({ report: shellTask(command) }), [shell, claude, { ...task, args }])).toBe(true);
    }
  });

  it("a report does not outlive the claude process", () => {
    const report = { ...shellTask(COMMAND), wakeups: [{ nextFireAt: NOW + MINUTE }] };
    const orphan = { ...task, ppid: 100 };
    const claudeElsewhere = { ...claude, ppid: 1 };
    expect(check(facts({ report }), [shell, orphan, claudeElsewhere])).toBe(false);
  });

  it("a wake-up in 59 minutes counts, one in 61 does not", () => {
    const at = (ms: number) => facts({ report: work({ wakeups: [{ nextFireAt: NOW + ms }] }) });
    expect(check(at(59 * MINUTE))).toBe(true);
    expect(check(at(WAKEUP_WINDOW_MS))).toBe(true);
    expect(check(at(61 * MINUTE))).toBe(false);
  });

  it("a wake-up in the past or without a time does not count", () => {
    const wakeups = [{ nextFireAt: NOW - 1 }, { nextFireAt: NOW }, {} as { nextFireAt: number }];
    expect(check(facts({ report: work({ wakeups }) }))).toBe(false);
  });

  it("an unreadable process table keeps background work alive", () => {
    expect(check(facts({ report: shellTask(COMMAND) }), [])).toBe(true);
    expect(check(facts({ report: work({ wakeups: [{ nextFireAt: NOW + MINUTE }] }) }), [])).toBe(true);
    expect(check(facts({ report: work() }), [])).toBe(false);
  });
});
