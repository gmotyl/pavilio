#!/usr/bin/env node
/*
 * Claude Code `PreToolUse` hook, matched on `Bash`: refuse a command that would
 * publish a blocked term to the public gmotyl/pavilio repository.
 *
 * Reads the hook payload as JSON on stdin and looks at `tool_input.command`.
 * Only commands whose target is gmotyl/pavilio are checked — through `-R/--repo`
 * (or a command-local or inherited `GH_REPO`), an explicit push URL, or the
 * effective cwd's remote URL. Common wrappers (`env`, `sudo`, `command`, `nice`,
 * `nohup`, `time`, `exec`, a path to the binary) are stripped first, and
 * `bash -c`/`sh -c` strings are checked as commands of their own.
 * Every other repository passes untouched: employer repos legitimately contain
 * the blocked terms.
 *
 * - `gh pr|issue|api|release|gist …`: the whole command text, plus the content
 *   of any `--body-file`/`-F`/`--notes-file`/`--input` file (and `gh api`
 *   `-F key=@file` fields), of a `< file` stdin redirect or a piped `cat file`,
 *   and of `$(cat file)`/`$(< file)` substitutions, goes through
 *   `scripts/git-hooks/blocked-terms --text`. A match → deny. `/dev/stdin`,
 *   `/dev/fd/0` and `/proc/self/fd/0` count as `-`. A stdin body whose source
 *   cannot be determined, or a `<(…)` process substitution → deny (fail
 *   closed, see checkGh).
 * - `git push …`: `--no-verify` (or a prefix git accepts for it), or a
 *   core.hooksPath override (`-c`, `--config-env`, `GIT_CONFIG_*`) or `HUSKY=0`
 *   — on the command, exported earlier in the command line, or inherited by
 *   this hook — or a `git config core.hooksPath …` earlier in the command line
 *   → deny (the pre-push hook is the backstop those skip). Otherwise every
 *   pushed ref name (CLI refspecs, configured `remote.<name>.push`, `--mirror`)
 *   goes through the same check.
 *
 * Deny = one JSON object on stdout with `permissionDecision: "deny"`. Allow =
 * exit 0 with no stdout. The reason never quotes the term, and nothing this
 * hook writes contains the list or the matched text.
 *
 * Fail-open: an unparsable payload, an unreadable or invalid list, a missing
 * matcher script → allow, with one line on stderr. Pre-push and CI still
 * guard the publication; a crashing hook must not block every Bash call.
 */
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
// One matcher for every guard: the same script pre-push and CI run.
const MATCHER = join(HERE, "..", "..", "scripts", "git-hooks", "blocked-terms");
const TARGET = "gmotyl/pavilio";
const GH_TEXT_COMMANDS = new Set(["pr", "issue", "api", "release", "gist"]);
// Paths that read the process's own stdin, exactly as `-` does.
const STDIN_PATHS = new Set(["-", "/dev/stdin", "/dev/fd/0", "/proc/self/fd/0"]);

const REASON_TEXT =
  "leak-guard: this command would publish a blocked term to gmotyl/pavilio " +
  "(the term is not shown). Reword the text or the file it reads and retry.";
const REASON_REF =
  "leak-guard: a pushed ref name holds a blocked term (not shown). " +
  "Rename the branch or tag before pushing to gmotyl/pavilio.";
const REASON_NO_VERIFY =
  "leak-guard: pre-push guards pavilio pushes; run it without --no-verify.";
const REASON_HOOKS =
  "leak-guard: pre-push guards pavilio pushes; run it without overriding core.hooksPath or setting HUSKY=0.";
const REASON_STDIN =
  "leak-guard: this command reads its body from stdin, which cannot be checked " +
  "for gmotyl/pavilio. Write the text to a file and pass --body-file <path>.";

class FailOpen extends Error {}

function deny(reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    }) + "\n",
  );
  process.exit(0);
}

// ---------------------------------------------------------------- shell words

/**
 * Split a command into simple commands (arrays of words). Good enough for
 * argument lookup, not a shell: separators are `;`, `&`, `|`, newlines and
 * parentheses; quotes and backslashes are honoured; `$(…)` inside double
 * quotes is kept as one raw chunk; heredoc bodies are skipped. The full text
 * is scanned separately, so a mis-split can only cost argument detection.
 * Each command array carries `pipeFrom` (the command piped into it, if any)
 * and `heredoc` (true when it opened a heredoc) for stdin resolution.
 */
function splitCommands(src) {
  const commands = [];
  let words = [];
  let word = null;
  let heredocs = [];
  let prev = null;
  let piped = false;
  let heredoc = false;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length) {
      if (piped) words.pipeFrom = prev;
      if (heredoc) words.heredoc = true;
      commands.push(words);
      prev = words;
      piped = false;
    }
    heredoc = false;
    words = [];
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "\n") {
      endCommand();
      i++;
      // Skip the bodies of heredocs opened on the line that just ended.
      for (const { delim, strip } of heredocs) {
        while (i < src.length) {
          const nl = src.indexOf("\n", i);
          const line = src.slice(i, nl === -1 ? src.length : nl);
          i = nl === -1 ? src.length : nl + 1;
          if ((strip ? line.replace(/^\t+/, "") : line) === delim) break;
        }
      }
      heredocs = [];
      continue;
    }
    if (c === " " || c === "\t") {
      endWord();
      i++;
      continue;
    }
    if (c === "|") {
      endCommand();
      if (src[i + 1] === "|") {
        i += 2; // `||`: a new list, not a pipe
      } else {
        piped = true;
        i += src[i + 1] === "&" ? 2 : 1;
      }
      continue;
    }
    if (";&()".includes(c)) {
      endCommand();
      i++;
      continue;
    }
    if (c === "<" && src[i + 1] === "<" && src[i + 2] !== "<") {
      endWord();
      i += 2;
      const strip = src[i] === "-";
      if (strip) i++;
      while (src[i] === " " || src[i] === "\t") i++;
      const m = /^(?:'([^']*)'|"([^"]*)"|([^\s;&|()<>]+))/.exec(src.slice(i));
      heredoc = true;
      if (m) {
        heredocs.push({ delim: m[1] ?? m[2] ?? m[3].replace(/\\/g, ""), strip });
        i += m[0].length;
      }
      continue;
    }
    word ??= "";
    if (c === "\\") {
      if (src[i + 1] !== "\n") word += src[i + 1] ?? "";
      i += 2;
    } else if (c === "'") {
      const end = src.indexOf("'", i + 1);
      const stop = end === -1 ? src.length : end;
      word += src.slice(i + 1, stop);
      i = stop + 1;
    } else if (c === '"') {
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\" && '"\\$`\n'.includes(src[i + 1] ?? "")) {
          if (src[i + 1] !== "\n") word += src[i + 1];
          i += 2;
        } else if (src[i] === "$" && src[i + 1] === "(") {
          // Raw chunk up to the matching paren: a heredoc inside may hold quotes.
          let depth = 0;
          const start = i;
          for (; i < src.length; i++) {
            if (src[i] === "(") depth++;
            else if (src[i] === ")" && --depth === 0) break;
          }
          word += src.slice(start, ++i);
        } else {
          word += src[i++];
        }
      }
      i++;
    } else {
      word += c;
      i++;
    }
  }
  endCommand();
  return commands;
}

// ---------------------------------------------------------------- git helpers

function gitOut(cwd, args) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** `owner/name` (lower-cased) out of `owner/name`, `host/owner/name` or a git URL. */
function repoSlug(value) {
  if (!value) return null;
  const m = /([^/:]+)\/([^/:]+?)(?:\.git)?\/*$/.exec(value.trim().toLowerCase());
  return m ? `${m[1]}/${m[2]}` : null;
}

const isTarget = (value) => repoSlug(value) === TARGET;

function remoteUrl(cwd, remote, push) {
  return gitOut(cwd, ["remote", "get-url", ...(push ? ["--push"] : []), remote]);
}

function currentBranch(cwd) {
  return gitOut(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
}

function expandPath(cwd, p) {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return isAbsolute(p) ? p : resolve(cwd, p);
}

// ---------------------------------------------------------------- matcher

function listPath() {
  const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return process.env.PAVILIO_BLOCKED_TERMS_FILE || join(xdg, "pavilio", "blocked-terms");
}

/** True when `text` holds a blocked term. Throws FailOpen when no check can run. */
function holdsTerm(text) {
  if (!process.env.PAVILIO_BLOCKED_TERMS) {
    const file = listPath();
    if (process.env.PAVILIO_BLOCKED_TERMS_FILE || existsSync(file)) {
      try {
        accessSync(file, constants.R_OK);
      } catch {
        throw new FailOpen("the blocked-terms list is unreadable, check skipped");
      }
    }
  }
  if (!existsSync(MATCHER)) throw new FailOpen("blocked-terms script not found, check skipped");
  // stderr is dropped: the matcher never prints terms, but this hook promises one line.
  const r = spawnSync("bash", [MATCHER, "--text"], { input: text, encoding: "utf8", stdio: ["pipe", "ignore", "ignore"] });
  if (r.status === 0) return false;
  if (r.status === 1) return true;
  throw new FailOpen("the blocked-terms list is invalid, check skipped");
}

// ---------------------------------------------------------------- commands

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
// Wrapper → its options that take a separate value.
const WRAPPERS = {
  env: new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"]),
  command: new Set(),
  sudo: new Set(["-u", "--user", "-g", "--group", "-h", "--host", "-p", "--prompt", "-C", "--close-from", "-D", "--chdir", "-r", "--role", "-t", "--type", "-U", "--other-user", "-T", "--command-timeout"]),
  nice: new Set(["-n", "--adjustment"]),
  nohup: new Set(),
  time: new Set(["-f", "--format", "-o", "--output"]),
  exec: new Set(["-a"]),
};

const basename = (w) => (w.includes("/") ? w.slice(w.lastIndexOf("/") + 1) : w);

/**
 * Strip env assignments and wrappers off a simple command: `FOO=1 env -i
 * sudo -E /usr/bin/git push` → { env, prog: "git", args: ["push"] }. A
 * `bash -c "<cmd>"` yields { shell: "<cmd>" } for the caller to recurse into.
 */
function unwrap(words) {
  const env = {};
  let i = 0;
  for (;;) {
    for (; i < words.length && ASSIGNMENT.test(words[i]); i++) {
      const eq = words[i].indexOf("=");
      env[words[i].slice(0, eq)] = words[i].slice(eq + 1);
    }
    const w = words[i];
    if (w === undefined || !Object.hasOwn(WRAPPERS, w)) break;
    // `command -v git` only looks the name up.
    if (w === "command" && /^-[a-zA-Z]*[vV]/.test(words[i + 1] ?? "")) return { env, prog: undefined, args: [] };
    const withValue = WRAPPERS[w];
    for (i++; i < words.length && words[i].startsWith("-"); i++) {
      if (words[i] === "--") {
        i++;
        break;
      }
      if (withValue.has(words[i])) i++;
    }
  }
  const raw = words[i];
  const args = words.slice(i + 1);
  const base = raw === undefined ? undefined : basename(raw);
  if (base === "gh" || base === "git") return { env, prog: base, args };
  if (base && SHELLS.has(base)) {
    let cFlag = false;
    for (let j = 0; j < args.length; j++) {
      const a = args[j];
      if (a === "-o" || a === "+o") j++;
      else if (/^-[a-zA-Z]+$/.test(a)) cFlag ||= a.includes("c");
      else if (!a.startsWith("-") && !a.startsWith("+")) {
        if (cFlag) return { env, shell: a };
        break; // a script file: not ours to read
      }
    }
  }
  return { env, prog: raw, args };
}

/** Value of an option given as `-x v`, `--long v`, `--long=v` or `-xv`. */
function optionValues(args, short, long) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if ((short && a === short) || (long && a === long)) {
      if (i + 1 < args.length) out.push(args[++i]);
    } else if (long && a.startsWith(`${long}=`)) {
      out.push(a.slice(long.length + 1));
    } else if (short && a.startsWith(short) && !a.startsWith("--") && a.length > short.length) {
      out.push(a.slice(short.length));
    }
  }
  return out;
}

function readIfFile(cwd, p) {
  if (!p || p === "-") return ""; // stdin: resolved separately by stdinText
  try {
    return readFileSync(expandPath(cwd, p), "utf8");
  } catch {
    return ""; // gh will fail on it anyway; nothing to publish
  }
}

/** Files a `$(cat f …)` or `$(< f)` substitution anywhere in `text` reads. */
function substitutionFiles(text) {
  const files = [];
  for (const m of text.matchAll(/\$\(\s*(cat\b[^()]*|<[^()<]*)\)/g)) {
    const inner = m[1];
    if (inner.startsWith("<")) {
      const w = splitCommands(inner.slice(1))[0]?.[0];
      if (w) files.push(w);
    } else {
      const words = splitCommands(inner)[0] ?? [];
      files.push(...words.slice(1).filter((w) => !w.startsWith("-")));
    }
  }
  return files;
}

/** The `< file` stdin redirect among a command's words, if any. */
function stdinRedirect(args) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "<" || args[i] === "0<") return args[i + 1];
    const m = /^0?<([^<(&].*)$/.exec(args[i]);
    if (m) return m[1];
  }
  return undefined;
}

/**
 * Text gh would read from stdin for `--body-file -`, or null when its source
 * cannot be determined. A heredoc/herestring body is already in the command
 * text; a redirect or a piped `cat file` is read; no stdin source reads nothing.
 */
function stdinText(words, args, cwd) {
  const redirect = stdinRedirect(args);
  if (redirect !== undefined) return readIfFile(cwd, redirect);
  if (words.heredoc || args.some((a) => a.startsWith("<<<"))) return "";
  const from = words.pipeFrom;
  if (!from) return "";
  const u = unwrap(from);
  const feeder = u.prog === undefined ? undefined : basename(u.prog);
  if (feeder === "cat") {
    const redirected = stdinRedirect(u.args);
    const files = u.args.filter((a, i) => !a.startsWith("-") && !a.startsWith("<") && u.args[i - 1] !== "<");
    if (files.length) return files.map((f) => readIfFile(cwd, f)).join("\n");
    if (redirected !== undefined) return readIfFile(cwd, redirected);
    return from.heredoc ? "" : null;
  }
  // echo/printf of literal words: the text is in the command already.
  if ((feeder === "echo" || feeder === "printf") && !u.args.some((a) => /[$`]/.test(a))) return "";
  return null;
}

function checkGh(words, args, env, cwd, fullText) {
  const sub = args[0];
  if (!GH_TEXT_COMMANDS.has(sub)) return;

  // Target: -R/--repo beats a command-local GH_REPO beats an inherited GH_REPO
  // beats a `gh api repos/<o>/<n>/…` path beats cwd.
  const repoFlag = optionValues(args, "-R", "--repo").at(-1) ?? env.GH_REPO ?? (process.env.GH_REPO || undefined);
  let targeted;
  if (repoFlag) targeted = isTarget(repoFlag);
  else {
    const apiPath = sub === "api" ? args.slice(1).find((a) => /^\/?repos\//.test(a)) : undefined;
    const m = apiPath && /^\/?repos\/([^/]+)\/([^/?]+)/.exec(apiPath);
    if (m && !m[1].includes("{")) targeted = isTarget(`${m[1]}/${m[2]}`);
    else targeted = isTarget(remoteUrl(cwd, "origin", false));
  }
  if (!targeted) return;

  const files = [
    ...optionValues(args, null, "--body-file"),
    ...optionValues(args, null, "--notes-file"),
    ...optionValues(args, null, "--input"),
  ];
  if (sub === "api") {
    // `-F key=@file` reads a field from a file.
    for (const f of [...optionValues(args, "-F", "--field"), ...optionValues(args, "-f", "--raw-field")]) {
      const at = f.indexOf("=@");
      if (at !== -1) files.push(f.slice(at + 2));
    }
  } else {
    files.push(...optionValues(args, "-F", null)); // --body-file / --notes-file
  }
  // `<(cmd)` splits into a bare `<` word (the parenthesis separates commands);
  // it becomes a /dev/fd path holding another command's output: unknowable.
  // Any fd other than 0 is the same story.
  if (files.some((f) => f === "<" || f.startsWith("<(") || (!STDIN_PATHS.has(f) && /^\/(?:dev|proc\/self)\/fd\/\d+$/.test(f)))) {
    deny(REASON_STDIN);
  }
  const sources = [...files.map((f) => (STDIN_PATHS.has(f) ? "-" : f)), ...substitutionFiles(fullText)];
  const parts = [fullText, ...sources.map((f) => readIfFile(cwd, f))];
  if (sources.includes("-")) {
    const stdin = stdinText(words, args, cwd);
    // Fail closed on purpose: stdin piped from an arbitrary command (e.g.
    // `git log | gh pr create --body-file -`) is invisible to this hook, and
    // the text would go straight to the public repo. Ask for a file instead.
    if (stdin === null) deny(REASON_STDIN);
    parts.push(stdin);
  }
  if (holdsTerm(parts.join("\n"))) deny(REASON_TEXT);
}

function defaultRemote(cwd) {
  const branch = currentBranch(cwd);
  return (
    (branch && gitOut(cwd, ["config", `branch.${branch}.pushRemote`])) ||
    gitOut(cwd, ["config", "remote.pushDefault"]) ||
    (branch && gitOut(cwd, ["config", `branch.${branch}.remote`])) ||
    "origin"
  );
}

const PUSH_OPTS_WITH_VALUE = new Set(["-o", "--push-option", "--receive-pack", "--exec", "--repo"]);

/**
 * git accepts unambiguous long-option prefixes, so `--no-verif` skips pre-push
 * as well. git 2.50 takes `--no-veri`+ and rejects `--no-ver` and shorter as
 * ambiguous with `--no-verbose`; deny from `--no-v` up anyway, in case another
 * git version resolves them — git refuses those forms itself, so nothing is lost.
 */
const isNoVerify = (a) => a.length >= "--no-v".length && "--no-verify".startsWith(a);

/** True when the push would run without the repo's hooks: core.hooksPath or HUSKY=0. */
function hooksOverridden(env, config) {
  const isHooksPath = (key) => key.trim().toLowerCase() === "core.hookspath";
  if (config.some((c) => isHooksPath(c.split("=")[0]))) return true;
  if (env.HUSKY === "0") return true;
  if (env.GIT_CONFIG_PARAMETERS && /core\.hookspath/i.test(env.GIT_CONFIG_PARAMETERS)) return true;
  return Object.entries(env).some(([k, v]) => /^GIT_CONFIG_KEY_\d+$/.test(k) && isHooksPath(v));
}

/**
 * True for a `git config` call that writes core.hooksPath: the key as an
 * argument, minus the read-only and removing forms (`--get*`, `--list`,
 * `--unset*`, and the `get`/`list`/`unset` subcommands of git ≥ 2.46).
 */
function setsHooksPath(args) {
  if (!args.some((a) => a.toLowerCase() === "core.hookspath")) return false;
  const readOnly = /^(?:--get|--get-all|--get-regexp|--get-urlmatch|-l|--list|--unset|--unset-all|get|list|unset)$/;
  return !args.some((a) => readOnly.test(a));
}

function checkPush(args, cwd, env, config, hooksConfigured) {
  const positional = [];
  let noVerify = false;
  let all = false;
  let mirror = false;
  let tags = false;
  let followTags = false;
  let repoOpt;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (isNoVerify(a)) noVerify = true;
    else if (a === "--all" || a === "--branches") all = true;
    else if (a === "--mirror") mirror = true;
    else if (a === "--tags") tags = true;
    // Unlike --tags, --follow-tags keeps the default refspec (current branch)
    // and adds the annotated tags it reaches; scan every tag name to be safe.
    else if (a === "--follow-tags") followTags = true;
    else if (a.startsWith("--repo=")) repoOpt = a.slice(7);
    else if (PUSH_OPTS_WITH_VALUE.has(a)) {
      if (a === "--repo") repoOpt = args[i + 1];
      i++;
    } else if (a === "--") positional.push(...args.slice(i + 1)), (i = args.length);
    else if (!a.startsWith("-")) positional.push(a);
  }
  const remote = positional[0] ?? repoOpt ?? defaultRemote(cwd);
  const url = /[:/]/.test(remote) ? remote : remoteUrl(cwd, remote, true);
  if (!isTarget(url)) return;
  if (noVerify) deny(REASON_NO_VERIFY);
  if (hooksConfigured || hooksOverridden(env, config)) deny(REASON_HOOKS);

  const names = [];
  let refspecs = positional.slice(1);
  const isName = !/[:/]/.test(remote);
  if (isName && gitOut(cwd, ["config", "--type=bool", `remote.${remote}.mirror`]) === "true") mirror = true;
  if (refspecs.length === 0 && !all && !tags && !mirror) {
    // Configured push refspecs replace the default; be conservative and check
    // every branch they could match (and every tag if they mention tags), plus
    // the refspec text itself, whose destination side can name a ref too.
    const configured = isName ? gitOut(cwd, ["config", "--get-all", `remote.${remote}.push`]) : null;
    if (configured) {
      refspecs = configured.split("\n");
      all = true;
      if (/tags/.test(configured)) tags = true;
    } else {
      const branch = currentBranch(cwd);
      if (branch) names.push(branch);
    }
  }
  for (const spec of refspecs) {
    for (const side of spec.replace(/^\+/, "").split(":")) {
      if (side === "HEAD" || side === "@") {
        const branch = currentBranch(cwd);
        if (branch) names.push(branch);
      } else if (side) names.push(side);
    }
  }
  if (mirror) names.push(gitOut(cwd, ["for-each-ref", "--format=%(refname)"]) ?? "");
  if (all) names.push(gitOut(cwd, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]) ?? "");
  if (tags || followTags) names.push(gitOut(cwd, ["for-each-ref", "--format=%(refname:short)", "refs/tags"]) ?? "");
  if (names.length && holdsTerm(names.join("\n"))) deny(REASON_REF);
}

/** `git [-C dir] [-c k=v] … <sub> args` → { cwd, config, sub, args }. */
function parseGit(args, cwd) {
  const config = []; // `-c` and `--config-env` entries, `key[=value]`
  let i = 0;
  for (; i < args.length && args[i].startsWith("-"); i++) {
    const a = args[i];
    if (a === "-C") cwd = expandPath(cwd, args[++i] ?? ".");
    else if (a === "-c" || a === "--config-env") config.push(args[++i] ?? "");
    else if (a.startsWith("--config-env=")) config.push(a.slice("--config-env=".length));
    else if (a === "--git-dir" || a === "--work-tree" || a === "--namespace") i++;
  }
  return { cwd, config, sub: args[i], args: args.slice(i + 1) };
}

const MAX_SHELL_DEPTH = 4;

/**
 * `exported`: variables `export`ed earlier in the command line (a child shell
 * inherits its parent's). `state.hooksConfigured`: a `git config` call earlier
 * in the command line wrote core.hooksPath — a file write, so it outlives the
 * child shell that made it.
 */
function check(command, startCwd, depth = 0, inherited = {}, state = { hooksConfigured: false }) {
  let cwd = startCwd;
  const exported = { ...inherited };
  for (const words of splitCommands(command)) {
    const u = unwrap(words);
    if (u.shell !== undefined) {
      // `bash -c "<cmd>"`: a command of its own, in a child shell (its cd and
      // exports stay inside).
      if (depth < MAX_SHELL_DEPTH) check(u.shell, cwd, depth + 1, { ...exported, ...u.env }, state);
      continue;
    }
    const { env, prog, args } = u;
    if (prog === "cd") {
      cwd = expandPath(cwd, args[0] ?? "~");
    } else if (prog === "export") {
      for (const a of args) {
        if (ASSIGNMENT.test(a)) exported[a.slice(0, a.indexOf("="))] = a.slice(a.indexOf("=") + 1);
      }
    } else if (prog === "gh") {
      checkGh(words, args, env, cwd, command);
    } else if (prog === "git") {
      const g = parseGit(args, cwd);
      // git sees the hook's inherited env, then exports, then command-local values.
      if (g.sub === "push") checkPush(g.args, g.cwd, { ...process.env, ...exported, ...env }, g.config, state.hooksConfigured);
      else if (g.sub === "config" && setsHooksPath(g.args)) state.hooksConfigured = true;
    }
  }
}

function main() {
  let raw;
  try {
    raw = readFileSync(0, "utf8");
  } catch {
    throw new FailOpen("could not read the hook payload");
  }
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new FailOpen("unparsable hook payload, command allowed");
  }
  if (payload?.tool_name !== "Bash") return;
  const command = payload.tool_input?.command;
  if (typeof command !== "string" || !/\b(?:gh|git)\b/.test(command)) return;
  check(command, typeof payload.cwd === "string" && payload.cwd ? payload.cwd : process.cwd());
}

try {
  main();
} catch (err) {
  // Never print err.message from unknown errors verbatim: it could quote input.
  const note = err instanceof FailOpen ? err.message : "internal error, command allowed";
  process.stderr.write(`leak-guard: ${note}\n`);
}
process.exit(0);
