import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// The module acts on import and may exit the process, so each case imports it
// from a one-line entry in a process of its own (hence node-slow). The marker
// that entry prints afterwards tells "returned" apart from "exited 0".
const ENTRY_ARGS = pathToFileURL(resolve(__dirname, "../entryArgs.ts")).href;
const TSX = import.meta.resolve("tsx");
const MARKER = "entry body ran\n";

let sandbox: string;

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "entry-args-"));
  writeFileSync(
    join(sandbox, "entry.mjs"),
    `import ${JSON.stringify(ENTRY_ARGS)};\nprocess.stdout.write(${JSON.stringify(MARKER)});\n`,
  );
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

function runEntry(args: string[]) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["--import", TSX, join(sandbox, "entry.mjs"), ...args],
    { encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL" },
  );
  return { status, stdout, stderr };
}

describe("server entry argument check", () => {
  it("no arguments and a bare -- pass silently", () => {
    for (const args of [[], ["--"]]) {
      expect(runEntry(args), args.join(" ")).toEqual({ status: 0, stdout: MARKER, stderr: "" });
    }
  });

  it("help prints usage and exits 0", () => {
    // Help wins over an unknown argument beside it.
    for (const args of [["--help"], ["-h"], ["--", "--help"], ["--bogus", "--help"]]) {
      const { status, stdout, stderr } = runEntry(args);
      expect(stdout, args.join(" ")).toMatch(/^Usage: /);
      expect(stdout, args.join(" ")).not.toContain(MARKER);
      expect(stderr, args.join(" ")).toBe("");
      expect(status, args.join(" ")).toBe(0);
    }
  });

  it("an unknown argument is named and exits 64", () => {
    const cases = [
      { args: ["--bogus"], named: "'--bogus'" },
      { args: ["extra"], named: "'extra'" },
      { args: ["--", "extra", "--bogus"], named: "'extra'" },
      { args: [""], named: "''" },
    ];
    for (const { args, named } of cases) {
      const { status, stdout, stderr } = runEntry(args);
      expect(stderr.split("\n")[0], args.join(" ")).toContain(named);
      expect(stderr, args.join(" ")).toMatch(/^Usage: /m);
      expect(stdout, args.join(" ")).toBe("");
      expect(status, args.join(" ")).toBe(64);
    }
  });
});
