import { describe, it, expect, vi } from "vitest";

const exec = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("node:child_process", () => ({ execFileSync: exec.fn }));

import { parsePsTable, descendants, readProcesses, readProcessTable } from "../session-tree.js";

describe("session-tree", () => {
  

  it("parsePsTable reads padded rows and skips blank lines", () => {
    const table = parsePsTable("  10     1\n\n  11    10\n   12   10\n\n");
    expect(table.get(1)).toEqual([10]);
    expect(table.get(10)).toEqual([11, 12]);
    expect(table.size).toBe(2);
  });

  it("descendants returns the root and every transitive child only", () => {
    const table = parsePsTable("2 1\n3 2\n4 3\n9 8\n");
    expect(descendants(1, table)).toEqual(new Set([1, 2, 3, 4]));
  });

  it("descendants of an unknown root is the root alone", () => {
    expect(descendants(99, parsePsTable("2 1\n"))).toEqual(new Set([99]));
  });

  it("descendants survives a parent cycle", () => {
    const table = parsePsTable("2 1\n1 2\n");
    expect(descendants(1, table)).toEqual(new Set([1, 2]));
  });

  it("readProcessTable lifts the default 1 MiB output cap", () => {
    exec.fn.mockReset();
    exec.fn.mockReturnValue("2 1\n");
    readProcessTable();
    const opts = exec.fn.mock.calls[0][2] as { maxBuffer?: number };
    expect(opts.maxBuffer).toBeGreaterThanOrEqual(64 * 1024 * 1024);
  });

  it("readProcessTable returns an empty table when ps fails", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    exec.fn.mockImplementation(() => {
      throw new Error("no ps");
    });
    const first = readProcessTable();
    const second = readProcessTable();
    expect(first.size).toBe(0);
    expect(second.size).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("readProcesses reads each process name and whole command line", () => {
    exec.fn.mockReset();
    exec.fn.mockReturnValue(
      "   10     1 zsh             -zsh\n   11    10 claude          claude --resume  x\n   12     2 kthreadd        \n\n",
    );
    expect(readProcesses()).toEqual([
      { pid: 10, ppid: 1, name: "zsh", args: "-zsh" },
      { pid: 11, ppid: 10, name: "claude", args: "claude --resume  x" },
      { pid: 12, ppid: 2, name: "kthreadd", args: "" },
    ]);
    // Without -ww a long command line may be cut to the terminal width.
    expect(exec.fn.mock.calls[0][1]).toContain("-ww");
  });

  it("readProcesses returns an empty list when ps fails", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    exec.fn.mockImplementation(() => {
      throw new Error("no ps");
    });
    expect(readProcesses()).toEqual([]);
    warn.mockRestore();
  });

  it("only readProcesses gives ps a time limit", () => {
    exec.fn.mockReset();
    exec.fn.mockReturnValue("");
    readProcesses();
    readProcessTable();
    const limits = exec.fn.mock.calls.map((call) => {
      const { timeout, killSignal } = call[2] as { timeout?: number; killSignal?: string };
      return [timeout, killSignal];
    });
    expect(limits).toEqual([[5_000, "SIGKILL"], [undefined, undefined]]);
  });
});
