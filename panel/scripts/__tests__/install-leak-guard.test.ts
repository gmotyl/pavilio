import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * install-leak-guard.mjs registers panel/hooks/leak-guard.mjs as a Claude Code
 * `PreToolUse` hook matched on `Bash`. Every run gets HOME inside a temp dir:
 * the installer resolves ~/.claude/settings.json from HOME, so the developer's
 * real settings are never read or written.
 */
const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const PANEL = resolve(TEST_DIR, "..", "..");
const REPO = resolve(PANEL, "..");
const SCRIPT = join(PANEL, "scripts", "install-leak-guard.mjs");

const MARKER = "panel/hooks/leak-guard.mjs";
// Resolved the way the installer resolves it: from its own location.
const HOOK_PATH = join(PANEL, "hooks", "leak-guard.mjs");
const HOOK_COMMAND = `node ${shellQuote(HOOK_PATH)}`;

/** POSIX single-quoting: the only character needing care inside '…' is ' itself. */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

interface HookCommand {
  type?: string;
  command?: string;
}
interface HookEntry {
  matcher?: string;
  hooks?: HookCommand[];
}
interface Settings {
  hooks?: Record<string, HookEntry[]>;
  [key: string]: unknown;
}

// What install:speech leaves behind — the entries this installer must not touch.
const SPEECH_STOP: HookEntry = {
  hooks: [{ type: "command", command: 'node "/somewhere/panel/hooks/speak-response.mjs"' }],
};
const SPEECH_QUESTION: HookEntry = {
  matcher: "AskUserQuestion",
  hooks: [{ type: "command", command: 'node "/somewhere/panel/hooks/speak-question.mjs"' }],
};

let sandbox: string;
let home: string;
let settingsPath: string;

function sandboxEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, ...extra };
  // A hook-run suite inherits git's absolute GIT_DIR; nothing here may follow it.
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  return env;
}

function run() {
  const res = spawnSync(process.execPath, [SCRIPT], { env: sandboxEnv(), encoding: "utf8" });
  return { status: res.status, output: `${res.stdout}${res.stderr}` };
}

function readSettings(): Settings {
  return JSON.parse(readFileSync(settingsPath, "utf8")) as Settings;
}

function writeSettings(settings: Settings) {
  mkdirSync(dirname(settingsPath), { recursive: true });
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
}

/** Every PreToolUse command that references the leak-guard hook. */
function leakGuardCommands(settings: Settings): string[] {
  return (settings.hooks?.PreToolUse ?? []).flatMap((entry) =>
    (entry.hooks ?? [])
      .map((hook) => hook.command ?? "")
      .filter((command) => command.includes(MARKER)),
  );
}

beforeEach(() => {
  // Real path: the installer resolves its own (symlink-free) location, and
  // macOS tmpdir() sits behind the /var -> /private/var link.
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), "install-leak-guard-")));
  home = join(sandbox, "home");
  mkdirSync(home, { recursive: true });
  settingsPath = join(home, ".claude", "settings.json");
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

describe("install-leak-guard", () => {
  it("adds one PreToolUse Bash entry and keeps the speech hooks", () => {
    writeSettings({ model: "opus", hooks: { Stop: [SPEECH_STOP], PreToolUse: [SPEECH_QUESTION] } });

    const res = run();
    expect(res.status, res.output).toBe(0);

    const settings = readSettings();
    expect(settings.model).toBe("opus");
    expect(settings.hooks?.Stop).toEqual([SPEECH_STOP]);
    expect(settings.hooks?.PreToolUse).toEqual([
      SPEECH_QUESTION,
      { matcher: "Bash", hooks: [{ type: "command", command: HOOK_COMMAND }] },
    ]);
  });

  it("is idempotent", () => {
    writeSettings({ hooks: { PreToolUse: [SPEECH_QUESTION] } });

    expect(run().status).toBe(0);
    const first = readFileSync(settingsPath, "utf8");
    expect(run().status).toBe(0);

    expect(readFileSync(settingsPath, "utf8")).toBe(first);
    expect(leakGuardCommands(readSettings())).toEqual([HOOK_COMMAND]);
  });

  it("replaces an entry from a moved clone", () => {
    const old = { type: "command", command: 'node "/old/clone/panel/hooks/leak-guard.mjs"' };
    writeSettings({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [old] }, SPEECH_QUESTION] } });

    expect(run().status).toBe(0);

    const settings = readSettings();
    expect(leakGuardCommands(settings)).toEqual([HOOK_COMMAND]);
    expect(settings.hooks?.PreToolUse).toContainEqual(SPEECH_QUESTION);
  });

  it("replaces an old double-quoted entry from this clone", () => {
    const old = { type: "command", command: `node "${HOOK_PATH}"` };
    writeSettings({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [old] }] } });

    expect(run().status).toBe(0);

    expect(leakGuardCommands(readSettings())).toEqual([HOOK_COMMAND]);
  });

  it("shell-quotes a clone path holding shell syntax", () => {
    // A clone copy whose path carries a command substitution, a backtick, a
    // double quote and a single quote. The registered command, run the way
    // Claude Code runs it (sh -c), must reach the hook and execute nothing else.
    const clone = join(sandbox, "clone $(touch pwned) `touch pwned` \" it's");
    mkdirSync(join(clone, "panel", "scripts", "lib"), { recursive: true });
    mkdirSync(join(clone, "panel", "hooks"), { recursive: true });
    copyFileSync(SCRIPT, join(clone, "panel", "scripts", "install-leak-guard.mjs"));
    copyFileSync(
      join(PANEL, "scripts", "lib", "claude-settings.mjs"),
      join(clone, "panel", "scripts", "lib", "claude-settings.mjs"),
    );
    copyFileSync(HOOK_PATH, join(clone, "panel", "hooks", "leak-guard.mjs"));

    const install = spawnSync(
      process.execPath,
      [join(clone, "panel", "scripts", "install-leak-guard.mjs")],
      { env: sandboxEnv(), encoding: "utf8" },
    );
    expect(install.status, `${install.stdout}${install.stderr}`).toBe(0);

    const [command] = leakGuardCommands(readSettings());

    const cwd = join(sandbox, "cwd");
    mkdirSync(cwd);
    const hook = spawnSync("sh", ["-c", command], {
      cwd,
      env: sandboxEnv({ PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ""}` }),
      encoding: "utf8",
      input: "{}",
    });
    expect(existsSync(join(cwd, "pwned"))).toBe(false);
    expect(hook.status, `${hook.stdout}${hook.stderr}`).toBe(0);
    expect(command).toBe(`node ${shellQuote(join(clone, "panel", "hooks", "leak-guard.mjs"))}`);
  });

  it("keeps a symlinked settings.json a symlink", () => {
    // Dotfiles setups link settings.json into a managed repo; the write must
    // land in the link's target, not replace the link with a regular file.
    const target = join(home, "dotfiles", "claude.json");
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify({ model: "opus" }, null, 2)}\n`);
    chmodSync(target, 0o600);
    mkdirSync(dirname(settingsPath), { recursive: true });
    symlinkSync(join("..", "dotfiles", "claude.json"), settingsPath);

    expect(run().status).toBe(0);

    expect(lstatSync(settingsPath).isSymbolicLink()).toBe(true);
    const settings = JSON.parse(readFileSync(target, "utf8")) as Settings;
    expect(settings.model).toBe("opus");
    expect(leakGuardCommands(settings)).toEqual([HOOK_COMMAND]);
    expect(statSync(target).mode & 0o777).toBe(0o600);
    expect(readdirSync(dirname(settingsPath))).toEqual(["settings.json"]);
    expect(readdirSync(dirname(target))).toEqual(["claude.json"]);
  });

  it("creates the target directory of a dangling settings symlink", () => {
    // The link points into a dotfiles dir that does not exist yet: the write
    // creates it and lands there, leaving the link in place.
    const target = join(home, "dotfiles", "claude", "settings.json");
    mkdirSync(dirname(settingsPath), { recursive: true });
    symlinkSync(join("..", "dotfiles", "claude", "settings.json"), settingsPath);

    const res = run();
    expect(res.status, res.output).toBe(0);

    expect(lstatSync(settingsPath).isSymbolicLink()).toBe(true);
    const settings = JSON.parse(readFileSync(target, "utf8")) as Settings;
    expect(leakGuardCommands(settings)).toEqual([HOOK_COMMAND]);
    expect(readdirSync(dirname(target))).toEqual(["settings.json"]);
  });

  it("resolves a dangling relative link against the real parent directory", () => {
    // ~/.claude is itself a link into dotfiles, and settings.json inside it
    // points one level up from there. The OS resolves `..` from the real
    // directory (dotfiles/), not from the link's lexical parent (home/).
    const realClaudeDir = join(home, "dotfiles", "claude");
    mkdirSync(realClaudeDir, { recursive: true });
    symlinkSync(realClaudeDir, join(home, ".claude"));
    symlinkSync(join("..", "config", "settings.json"), settingsPath);
    const target = join(home, "dotfiles", "config", "settings.json");

    const res = run();
    expect(res.status, res.output).toBe(0);

    expect(lstatSync(settingsPath).isSymbolicLink()).toBe(true);
    const settings = JSON.parse(readFileSync(target, "utf8")) as Settings;
    expect(leakGuardCommands(settings)).toEqual([HOOK_COMMAND]);
    // Read through the link: the OS lands on the same file.
    expect(leakGuardCommands(readSettings())).toEqual([HOOK_COMMAND]);
    expect(existsSync(join(home, "config"))).toBe(false);
  });

  it("creates the settings file when there is none", () => {
    expect(run().status).toBe(0);
    expect(leakGuardCommands(readSettings())).toEqual([HOOK_COMMAND]);
  });

  it("refuses a settings file that is not JSON and leaves it alone", () => {
    mkdirSync(dirname(settingsPath), { recursive: true });
    writeFileSync(settingsPath, "{ not json");

    const res = run();
    expect(res.status).not.toBe(0);
    expect(readFileSync(settingsPath, "utf8")).toBe("{ not json");
  });
});

describe("scripts/setup:claude-code", () => {
  /**
   * The setup script works on its own repo root, so it runs as a copy inside the
   * sandbox (with the installer and its lib beside it) — the skills it links and
   * the .claude/ it writes land in the sandbox, not in this checkout. A stub
   * `claude` on PATH satisfies the "CLI installed" check.
   */
  it("installs the leak guard", () => {
    const repo = join(sandbox, "repo");
    const bin = join(sandbox, "bin");
    mkdirSync(join(repo, "scripts"), { recursive: true });
    mkdirSync(join(repo, "panel", "scripts", "lib"), { recursive: true });
    mkdirSync(bin, { recursive: true });
    copyFileSync(join(REPO, "scripts", "setup:claude-code"), join(repo, "scripts", "setup:claude-code"));
    copyFileSync(SCRIPT, join(repo, "panel", "scripts", "install-leak-guard.mjs"));
    copyFileSync(
      join(PANEL, "scripts", "lib", "claude-settings.mjs"),
      join(repo, "panel", "scripts", "lib", "claude-settings.mjs"),
    );
    writeFileSync(join(bin, "claude"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "claude"), 0o755);
    writeSettings({ hooks: { Stop: [SPEECH_STOP] } });

    const res = spawnSync("bash", [join(repo, "scripts", "setup:claude-code")], {
      env: sandboxEnv({ PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? ""}` }),
      encoding: "utf8",
      input: "",
    });
    expect(res.status, `${res.stdout}${res.stderr}`).toBe(0);

    const settings = readSettings();
    expect(settings.hooks?.Stop).toEqual([SPEECH_STOP]);
    expect(leakGuardCommands(settings)).toEqual([
      `node ${shellQuote(join(repo, "panel", "hooks", "leak-guard.mjs"))}`,
    ]);
  });
});
