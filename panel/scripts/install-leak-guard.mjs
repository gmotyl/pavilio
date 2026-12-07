#!/usr/bin/env node
/*
 * Idempotent installer for the leak-guard Claude Code hook.
 *
 * Registers panel/hooks/leak-guard.mjs as a `PreToolUse` hook matched on `Bash`
 * in ~/.claude/settings.json. Every other hook and setting in the file is read,
 * kept and written back untouched. The marker (the hook's repo-relative path)
 * is the identity key: any `PreToolUse` command referencing it is ours, whatever
 * the absolute prefix, so a re-run — or a run from a clone that moved — replaces
 * the old entry instead of adding a second one.
 *
 * The marker shares `PreToolUse` with the speech question hook
 * (panel/hooks/speak-question.mjs). Pruning tests every entry on the event
 * against our marker, so the two markers must stay disjoint — they are.
 *
 * Run by scripts/setup:claude-code (and so re-applied by `pnpm pull`).
 */
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  InstallError,
  pruneRegistration,
  readSettings,
  writeSettings,
} from "./lib/claude-settings.mjs";

const EVENT = "PreToolUse";
const MATCHER = "Bash";
const MARKER = "panel/hooks/leak-guard.mjs";

// The hook in the clone this installer runs from — resolved from the script's
// own location, never from cwd. Quoted so a path with spaces stays one argument.
const scriptDir = dirname(fileURLToPath(import.meta.url));
const hookPath = resolve(scriptDir, "..", "hooks", "leak-guard.mjs");
const command = `node "${hookPath}"`;

// HOME first so a test (or a scripted install into another account) can redirect
// the whole operation; homedir() is the fallback for platforms without HOME.
const home = process.env.HOME || homedir();
const settingsPath = join(home, ".claude", "settings.json");

function withLeakGuard(settings) {
  // Prune first, then append: a re-run refreshes the command in place of the
  // old one, and an entry pointing at a moved clone is replaced.
  const hooks = { ...(settings.hooks ?? {}) };
  pruneRegistration(hooks, { event: EVENT, marker: MARKER });
  const entries = Array.isArray(hooks[EVENT]) ? [...hooks[EVENT]] : [];
  entries.push({ matcher: MATCHER, hooks: [{ type: "command", command }] });
  hooks[EVENT] = entries;
  return { ...settings, hooks };
}

try {
  writeSettings(settingsPath, withLeakGuard(readSettings(settingsPath)), {
    tmpSuffix: ".install-leak-guard.tmp",
  });
  console.log(`Registered the leak-guard hook in ${settingsPath}`);
  console.log(`  ${EVENT} (${MATCHER}): ${command}`);
} catch (err) {
  if (!(err instanceof InstallError)) throw err;
  console.error(`install-leak-guard: ${err.message}`);
  process.exit(1);
}
