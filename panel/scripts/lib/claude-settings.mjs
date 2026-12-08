/**
 * Shared helpers for installers that register hooks in the Claude Code
 * settings file (~/.claude/settings.json). Moved out of install-speech-hook.mjs
 * unchanged so a second installer can own its own registrations with the same
 * read / prune / atomic-write semantics.
 *
 * The settings path is a parameter rather than a module constant: each
 * installer resolves HOME itself (tests point it at a temp dir).
 */
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * A target failure that the walk reports and survives. Thrown instead of
 * exiting: exiting here would take the remaining agents down with it.
 */
export class InstallError extends Error {}

export function fail(message) {
  throw new InstallError(message);
}

// What a config file this installer had to invent gets. These files accumulate
// credentials — codex keeps MCP server definitions with plaintext tokens in
// them — and nothing but the owner's own agent ever reads one, so the group and
// world bits buy nothing and cost a disclosure. An existing file's mode always
// wins over this; it is only the no-information case.
const NEW_CONFIG_MODE = 0o600;

/**
 * The file a write to `targetPath` must actually replace. A symlinked config
 * (dotfiles setups) resolves to its target, so the rename lands there and the
 * link survives; renaming onto the link itself would swap it for a regular file.
 * A dangling link resolves to where it points, which the write then creates.
 */
function resolveWriteTarget(targetPath) {
  try {
    if (!lstatSync(targetPath).isSymbolicLink()) return targetPath;
  } catch {
    return targetPath;
  }
  try {
    return realpathSync(targetPath);
  } catch {
    // A relative target is resolved by the OS from the link's real directory,
    // so a symlinked parent (~/.claude -> dotfiles/claude) must be followed
    // first; the lexical parent would put `..` somewhere else.
    return resolve(realpathSync(dirname(targetPath)), readlinkSync(targetPath));
  }
}

/**
 * Temp file + rename, so an interrupted run cannot truncate a real config.
 *
 * The rename lands a *new* inode, which is why the mode has to be carried over
 * explicitly: without this the user's 0600 config comes back 0644 and every
 * account on the machine can read their API tokens. The mode is stamped on the
 * temp file before the rename rather than on the target after it, so the
 * permissive window never exists at the real path.
 *
 * `tmpSuffix` names the temp file beside the target. Each installer passes its
 * own, so two installers writing the same settings file never share (and so
 * never clobber) one temp file. It sits beside the *real* file, so the rename
 * stays on one filesystem even when a symlink points across mounts.
 */
export function writeFileAtomically(targetPath, text, { tmpSuffix = ".install.tmp" } = {}) {
  mkdirSync(dirname(targetPath), { recursive: true });
  const realPath = resolveWriteTarget(targetPath);
  // statSync, not existsSync-then-stat: one syscall, and a file that vanishes
  // between the two would otherwise throw where it should fall back.
  let mode = NEW_CONFIG_MODE;
  try {
    mode = statSync(realPath).mode & 0o777;
  } catch {
    // No existing file to inherit from; the conservative default stands.
  }
  const tmpPath = `${realPath}${tmpSuffix}`;
  try {
    // `mode` on the write covers creation (umask still applies to it), chmod
    // then pins the exact bits — including on a stale temp file we reused.
    // The real file's directory may differ from the link's (dangling link).
    mkdirSync(dirname(realPath), { recursive: true });
    writeFileSync(tmpPath, text, { encoding: "utf8", mode });
    chmodSync(tmpPath, mode);
    renameSync(tmpPath, realPath);
  } catch (err) {
    if (existsSync(tmpPath)) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // Nothing useful to do; the real error is reported below.
      }
    }
    fail(`could not write ${targetPath} (${err.message}).`);
  }
}

export function readSettings(settingsPath) {
  if (!existsSync(settingsPath)) return {};
  const raw = readFileSync(settingsPath, "utf8");
  if (raw.trim() === "") return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    fail(
      `${settingsPath} is not valid JSON (${err.message}). Nothing was written — fix the file and run again.`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    fail(
      `${settingsPath} does not hold a JSON object. Nothing was written — fix the file and run again.`,
    );
  }
  return parsed;
}

export function isOurs(hook, marker) {
  return (
    hook !== null &&
    typeof hook === "object" &&
    typeof hook.command === "string" &&
    hook.command.includes(marker)
  );
}

/**
 * Prunes one registration out of `hooks`, in place. Every entry under that
 * event except ours survives, with our command taken out of any entry we share
 * with somebody else. The event key itself disappears only if we emptied it.
 */
export function pruneRegistration(hooks, { event, marker }) {
  const entries = Array.isArray(hooks[event]) ? hooks[event] : [];
  const kept = [];
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object" || !Array.isArray(entry.hooks)) {
      kept.push(entry);
      continue;
    }
    const remaining = entry.hooks.filter((hook) => !isOurs(hook, marker));
    if (remaining.length === entry.hooks.length) kept.push(entry);
    else if (remaining.length > 0) kept.push({ ...entry, hooks: remaining });
    // An entry left with no commands was the wrapper we added; drop it.
  }

  if (kept.length > 0) hooks[event] = kept;
  else if (event in hooks) delete hooks[event];
}

export function writeSettings(settingsPath, settings, options) {
  writeFileAtomically(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, options);
}
