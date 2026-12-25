import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// The preference flush at shutdown, with a real process, a real signal and a real
// file. Starting a tsx child on a busy machine can outlast the fast run's 5 s limit,
// so this suite lives in node-slow; CI's `node` job runs it by name.

const LIB_DIR = resolve(__dirname, "..");
const PANEL_DIR = resolve(LIB_DIR, "../..");

let dir = "";
let stopChild = async (): Promise<void> => {};
const file = () => join(dir, "preferences.json");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pavilio-prefs-shutdown-"));
});

afterEach(async () => {
  await stopChild();
  rmSync(dir, { recursive: true, force: true });
});

describe("preferences at shutdown", () => {
  it("pending writes are flushed on shutdown", async () => {
    // The child holds back the store's delayed write, so the only thing that can
    // put bytes on disk is the shutdown flush, however slow the machine is.
    const child = await runShutdownChild({ install: true });
    // 143 = 128 + SIGTERM, the code the handler exits with. Not a strong signal on
    // its own — the tsx launcher reports the same code for a child killed by
    // SIGTERM outright — but it rules out the child's own codes 8 and 9.
    expect(child.code, child.stderr).toBe(143);
    expect(existsSync(file())).toBe(true);
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({
      version: 1,
      "shell.leftSidebar.expanded": "false",
    });
  });

  it("without the shutdown handler a pending write is lost", async () => {
    // The control: SIGTERM's default action takes the process down with the write
    // still pending, which is what makes the test above meaningful. The tsx launcher
    // reports that death as 143; any other code means the child failed on its own.
    const child = await runShutdownChild({ install: false });
    expect(child.code, child.stderr).toBe(143);
    expect(existsSync(file())).toBe(false);
  });
});

/**
 * Spawn a throwaway node process that loads the preference store, optionally
 * installs the real shutdown handler, patches a preference and then sends
 * itself SIGTERM.
 *
 * Exit codes: 143 the handler flushed and exited; 8 the patch did not ask for
 * exactly one timer; 9 the process was still alive 3 s after the patch.
 */
function runShutdownChild(opts: { install: boolean }): Promise<{ code: number | null; stderr: string }> {
  const storeUrl = pathToFileURL(join(LIB_DIR, "preferences-store.ts")).href;
  const shutdownUrl = pathToFileURL(join(LIB_DIR, "shutdown.ts")).href;
  const scriptPath = join(dir, "child.mts");

  writeFileSync(
    scriptPath,
    [
      `import { loadPreferences, patchPreferences } from ${JSON.stringify(storeUrl)};`,
      `import { installPreferenceFlush } from ${JSON.stringify(shutdownUrl)};`,
      ``,
      `loadPreferences(${JSON.stringify(file())});`,
      opts.install ? `installPreferenceFlush();` : `// no handler installed`,
      // Hold the store's delayed write back: on a slow machine it could save the
      // file by itself and hide a missing flush. Only for this synchronous call,
      // because the handler and the failsafe need real timers.
      `const realSetTimeout = globalThis.setTimeout;`,
      `let timers = 0;`,
      `globalThis.setTimeout = () => { timers++; return {}; };`,
      `patchPreferences({ "shell.leftSidebar.expanded": "false" });`,
      `globalThis.setTimeout = realSetTimeout;`,
      // Any other count means the write is no longer held back, so the result
      // would depend on timing again.
      `if (timers !== 1) process.exit(8);`,
      // Failsafe for a handler that never exits, longer than the handler's own 1 s cap.
      `setTimeout(() => process.exit(9), 3000);`,
      `process.kill(process.pid, "SIGTERM");`,
      ``,
    ].join("\n"),
    "utf8",
  );

  const tsx = join(PANEL_DIR, "node_modules/.bin/tsx");
  return new Promise((resolvePromise, reject) => {
    // Its own process group, so teardown can reach the process behind the launcher too.
    const child = spawn(tsx, [scriptPath], { cwd: PANEL_DIR, stdio: ["ignore", "ignore", "pipe"], detached: true });
    let closed = false;
    const close = new Promise<void>((done) => child.on("close", () => { closed = true; done(); }));
    // A child stuck before its failsafe would outlive a test timeout.
    stopChild = async () => {
      if (closed || !child.pid) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group is already gone; only the close event is still to come.
      }
      await close;
    };
    let stderr = "";
    child.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolvePromise({ code, stderr }));
  });
}
