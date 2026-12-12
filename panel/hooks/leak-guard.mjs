#!/usr/bin/env node
/*
 * Claude Code `PreToolUse` hook, matched on `Bash`: refuse a command that would
 * publish a blocked term to the public gmotyl/pavilio repository.
 *
 * Reads the hook payload as JSON on stdin and looks at `tool_input.command`.
 * Only commands whose target is gmotyl/pavilio are checked — through `-R/--repo`
 * (or a command-local, exported or inherited `GH_REPO`), an explicit push URL,
 * or the effective cwd's remote URL. Common wrappers (`env`, `sudo`, `command`,
 * `nice`, `nohup`, `time`, `exec`, by basename) are stripped first, tracking
 * what they do to the environment and cwd: `env NAME=v`, `env -u NAME`,
 * `env -i`, `env -S "<string>"`, `env -C dir`, `sudo -D dir`. `bash -c`/`sh -c`
 * strings are checked as commands of their own, up to MAX_SHELL_DEPTH levels;
 * deeper than that, a string that mentions `gh` or `git … push` is denied (its
 * target is unknown there) and anything else passes.
 * Every other repository passes untouched: employer repos legitimately contain
 * the blocked terms.
 *
 * - `gh pr|issue|api|release|gist …`: the whole command text, the values of
 *   the `$NAME`/`${NAME}` variables it references (from the effective env, the
 *   command's exports and assignments; unset = empty), plus the content of any
 *   `--body-file`/`-F`/`--notes-file`/`--input` file (and `gh api`
 *   `-F key=@file` fields), of a `< file` stdin redirect or a piped `cat file`,
 *   and of `$(cat file)`/`$(< file)` substitutions, goes through
 *   `scripts/git-hooks/blocked-terms --text`. A match → deny. A file operand's
 *   `$NAME`/`${NAME}` references are expanded from the shell's variables first
 *   (unset = empty); any other expansion left in it → deny. `/dev/stdin`,
 *   `/dev/fd/0` and `/proc/self/fd/0` count as `-`. A stdin body whose source
 *   cannot be determined, or a `<(…)` process substitution (as a file or as the
 *   stdin redirect) → deny (fail closed, see checkGh). A file operand with
 *   glob characters (`*?[`, `{a,b}`) is expanded against the effective cwd with
 *   `fs.globSync` (no match → the literal name, as bash does); on a Node
 *   without `fs.globSync` such an operand fails closed.
 * - `git push …`: `--no-verify` (or a prefix git accepts for it), or a
 *   core.hooksPath override (`-c`, `--config-env`, `GIT_CONFIG_*`) or `HUSKY=0`
 *   — on the command, exported earlier in the command line, or inherited by
 *   this hook — or a `git config core.hooksPath …` earlier in the command line
 *   → deny (the pre-push hook is the backstop those skip). A persisted
 *   core.hooksPath whose directory holds no executable `pre-push` → deny as
 *   well, and so does a present-but-empty one; an unset core.hooksPath passes
 *   (a fresh clone without hooks installed is not blocked; pre-push is then
 *   simply absent, as before this hook).
 *   Otherwise every pushed ref name (CLI refspecs; configured
 *   `remote.<name>.push`, which enumerates every ref; `--mirror` or
 *   `remote.<name>.mirror`; `push.default=matching` → every branch) goes
 *   through the same check. The command's `-c`/`--config-env`/`--git-dir`
 *   options and effective env apply to every config lookup.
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
import * as fs from "node:fs";
import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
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
const REASON_HOOKS_MISSING =
  "leak-guard: core.hooksPath points at a directory without an executable pre-push hook, " +
  "so this pavilio push would go unchecked. Install the hooks (bash scripts/install-git-hooks) or fix core.hooksPath.";
const REASON_DEPTH =
  "leak-guard: gh/git push nested too deeply in shell strings to check for gmotyl/pavilio. Run it directly.";
const REASON_SOURCE =
  "leak-guard: this command reads text whose source cannot be checked for gmotyl/pavilio. " +
  "Write the text to a file and pass --body-file <path>.";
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

/**
 * `git -C cwd <args>` → trimmed stdout, or null on failure. `env` is the
 * environment the user's git would see (GIT_CONFIG_*, GIT_DIR, …).
 */
function gitOut(cwd, args, env = process.env) {
  // The command's PATH first, so a git it would pick (a shim) answers; the
  // hook's after it, since the command's may hold no git (`PATH=/bin` on macOS)
  // and a failed lookup would read as "not ours".
  const r = spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...env, PATH: [env.PATH, process.env.PATH].filter(Boolean).join(delimiter) },
    stdio: ["ignore", "pipe", "ignore"],
  });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** `owner/name` (lower-cased) out of `owner/name`, `host/owner/name` or a git URL. */
function repoSlug(value) {
  if (!value) return null;
  const m = /([^/:]+)\/([^/:]+?)(?:\.git)?\/*$/.exec(value.trim().toLowerCase());
  return m ? `${m[1]}/${m[2]}` : null;
}

const isTarget = (value) => repoSlug(value) === TARGET;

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
// Wrapper → its options that change the working directory of the command.
const CHDIR = { env: new Set(["-C", "--chdir"]), sudo: new Set(["-D", "--chdir"]) };

const basename = (w) => (w.includes("/") ? w.slice(w.lastIndexOf("/") + 1) : w);

/**
 * Strip env assignments and wrappers off a simple command: `FOO=1 env -i
 * sudo -E /usr/bin/git push` → { env, clear, cwd, prog: "git", args: ["push"] }.
 * `env` maps assigned names to values and removed ones (`env -u`) to
 * undefined; `clear` is set by `env -i`; `cwd` follows `env -C`/`sudo -D`.
 * `env -S "<string>"` is split into words and parsed in place. A
 * `bash -c "<cmd>"` yields { shell: "<cmd>" } for the caller to recurse into.
 */
function unwrap(input, cwd) {
  const words = [...input];
  const env = {};
  let clear = false;
  let i = 0;
  for (;;) {
    for (; i < words.length && ASSIGNMENT.test(words[i]); i++) {
      const eq = words[i].indexOf("=");
      env[words[i].slice(0, eq)] = words[i].slice(eq + 1);
    }
    const name = words[i] === undefined ? undefined : basename(words[i]);
    if (name === undefined || !Object.hasOwn(WRAPPERS, name)) break;
    // `command -v git` only looks the name up.
    if (name === "command" && /^-[a-zA-Z]*[vV]/.test(words[i + 1] ?? "")) return { env, clear, cwd, prog: undefined, args: [] };
    const withValue = WRAPPERS[name];
    for (i++; i < words.length && words[i].startsWith("-"); i++) {
      const a = words[i];
      if (a === "--") {
        i++;
        break;
      }
      // `--opt=value`, `-Xvalue`, or `-X value` / `--opt value`.
      let key = a;
      let value;
      const eq = a.indexOf("=");
      if (a.startsWith("--") && eq !== -1) [key, value] = [a.slice(0, eq), a.slice(eq + 1)];
      else if (!a.startsWith("--") && a.length > 2 && withValue.has(a.slice(0, 2))) [key, value] = [a.slice(0, 2), a.slice(2)];
      else if (withValue.has(a)) value = words[++i];
      if (name === "env") {
        if (key === "-" || key === "-i" || key === "--ignore-environment") {
          clear = true;
          for (const k of Object.keys(env)) delete env[k];
        } else if ((key === "-u" || key === "--unset") && value !== undefined) {
          env[value] = undefined;
        } else if ((key === "-S" || key === "--split-string") && value !== undefined) {
          // The string's words take the place of the option, as env does.
          words.splice(i + 1, 0, ...splitCommands(value).flat());
        }
      }
      if (CHDIR[name]?.has(key) && value !== undefined) cwd = expandPath(cwd, value);
    }
  }
  const raw = words[i];
  const args = words.slice(i + 1);
  const base = raw === undefined ? undefined : basename(raw);
  if (base === "gh" || base === "git") return { env, clear, cwd, prog: base, args };
  if (base && SHELLS.has(base)) {
    let cFlag = false;
    for (let j = 0; j < args.length; j++) {
      const a = args[j];
      if (a === "-o" || a === "+o") j++;
      else if (/^-[a-zA-Z]+$/.test(a)) cFlag ||= a.includes("c");
      else if (!a.startsWith("-") && !a.startsWith("+")) {
        if (cFlag) return { env, clear, cwd, shell: a };
        break; // a script file: not ours to read
      }
    }
  }
  return { env, clear, cwd, prog: raw, args };
}

/** The environment a command runs with: `base` changed by its assignments, `env -u` and `env -i`. */
function applyEnv(base, u) {
  const out = u.clear ? {} : { ...base };
  for (const [k, v] of Object.entries(u.env)) {
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  return out;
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

function readOne(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return ""; // gh will fail on it anyway; nothing to publish
  }
}

// `*`, `?`, `[` or a `{a,b}` brace list: bash expands the operand.
const GLOB = /[*?[]|\{[^{}]*,[^{}]*\}/;

/**
 * Text of a file operand, "" for stdin (resolved separately by stdinText), or
 * null when it cannot be determined. A glob operand is expanded against `cwd`
 * with fs.globSync (Node ≥ 22); with no match bash passes the literal word, so
 * the literal file is read. Without fs.globSync a glob operand fails closed.
 */
function readIfFile(cwd, p) {
  if (!p || p === "-") return "";
  const path = expandPath(cwd, p);
  if (GLOB.test(p)) {
    if (typeof fs.globSync !== "function") return null;
    const matches = fs.globSync(path);
    if (matches.length) return matches.map(readOne).join("\n");
  }
  return readOne(path);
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
    if (args[i] === "<" || args[i] === "0<") return args[i + 1] ?? "<";
    if (/^0?<&/.test(args[i])) return "<&"; // a duplicated fd: unknowable
    const m = /^0?<([^<(&].*)$/.exec(args[i]);
    if (m) return m[1];
  }
  return undefined;
}

/**
 * Text a stdin redirect target supplies, or null when it cannot be known:
 * `< <(cmd)` (the process substitution splits into a bare `<` word), a
 * duplicated fd, or another fd path.
 */
function redirectText(cwd, target, vars) {
  target = expandOperand(target, vars);
  if (target === null) return null;
  if (target.startsWith("<") || /^\/(?:dev|proc\/self)\/fd\/\d+$/.test(target) || target === "/dev/stdin") return null;
  return readIfFile(cwd, target);
}

/**
 * Text gh would read from stdin for `--body-file -`, or null when its source
 * cannot be determined. A heredoc/herestring body is already in the command
 * text; a redirect or a piped `cat file` is read; no stdin source reads nothing.
 */
function stdinText(words, args, cwd, vars) {
  const redirect = stdinRedirect(args);
  if (redirect !== undefined) return redirectText(cwd, redirect, vars);
  if (words.heredoc || args.some((a) => a.startsWith("<<<"))) return "";
  const from = words.pipeFrom;
  if (!from) return "";
  const u = unwrap(from, cwd);
  const feeder = u.prog === undefined ? undefined : basename(u.prog);
  if (feeder === "cat") {
    const redirected = stdinRedirect(u.args);
    const files = u.args.filter((a, i) => !a.startsWith("-") && !a.startsWith("<") && u.args[i - 1] !== "<");
    if (files.length) {
      const texts = files.map((f) => {
        const path = expandOperand(f, vars);
        return path === null ? null : readIfFile(u.cwd, path);
      });
      return texts.includes(null) ? null : texts.join("\n");
    }
    if (redirected !== undefined) return redirectText(u.cwd, redirected, vars);
    return from.heredoc ? "" : null;
  }
  // echo/printf of literal words: the text is in the command already.
  if ((feeder === "echo" || feeder === "printf") && !u.args.some((a) => /[$`]/.test(a))) return "";
  return null;
}

/**
 * A file operand with its `$NAME`/`${NAME}` references expanded from `vars`
 * (the shell's view: unset = empty), or null when another expansion is left
 * (`${NAME:-x}`, `$1`, `$(…)`): the file it names cannot be known.
 */
function expandOperand(word, vars) {
  const out = word.replace(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g, (_, braced, bare) => {
    const name = braced ?? bare;
    return Object.hasOwn(vars, name) && typeof vars[name] === "string" ? vars[name] : "";
  });
  return out.includes("$") ? null : out;
}

/** Values of the `$NAME`/`${NAME}` references in `text`; an unset name is empty. */
function referencedValues(text, vars) {
  const out = [];
  for (const m of text.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)) {
    if (Object.hasOwn(vars, m[1]) && typeof vars[m[1]] === "string") out.push(vars[m[1]]);
  }
  return out;
}

/**
 * `env`: the environment gh runs with. `vars`: every value a `$NAME` in the
 * command line could stand for (the shell's variables plus the command's own
 * assignments), scanned as text. `shellVars`: what `$NAME` expands to in this
 * command's words (the shell's view, without its own assignments), used to
 * resolve file operands.
 */
function checkGh(words, args, env, vars, shellVars, cwd, fullText) {
  const sub = args[0];
  if (!GH_TEXT_COMMANDS.has(sub)) return;

  // Target: -R/--repo beats GH_REPO (command-local, exported or inherited,
  // minus `env -u`/`env -i`) beats a `gh api repos/<o>/<n>/…` path beats cwd.
  const repoFlag = optionValues(args, "-R", "--repo").at(-1) ?? (env.GH_REPO || undefined);
  let targeted;
  if (repoFlag) targeted = isTarget(repoFlag);
  else {
    const apiPath = sub === "api" ? args.slice(1).find((a) => /^\/?repos\//.test(a)) : undefined;
    const m = apiPath && /^\/?repos\/([^/]+)\/([^/?]+)/.exec(apiPath);
    if (m && !m[1].includes("{")) targeted = isTarget(`${m[1]}/${m[2]}`);
    else targeted = isTarget(gitOut(cwd, ["remote", "get-url", "origin"], env));
  }
  if (!targeted) return;

  let files = [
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
  // `--body-file "$FILE"` reads the file the variable names.
  files = files.map((f) => expandOperand(f, shellVars));
  const substituted = substitutionFiles(fullText).map((f) => expandOperand(f, shellVars));
  if (files.includes(null) || substituted.includes(null)) deny(REASON_SOURCE);
  // `<(cmd)` splits into a bare `<` word (the parenthesis separates commands);
  // it becomes a /dev/fd path holding another command's output: unknowable.
  // Any fd other than 0 is the same story.
  if (files.some((f) => f === "<" || f.startsWith("<(") || (!STDIN_PATHS.has(f) && /^\/(?:dev|proc\/self)\/fd\/\d+$/.test(f)))) {
    deny(REASON_STDIN);
  }
  const sources = [...files.map((f) => (STDIN_PATHS.has(f) ? "-" : f)), ...substituted];
  const parts = [fullText, ...referencedValues(fullText, vars), ...sources.map((f) => readIfFile(cwd, f))];
  if (sources.includes("-")) {
    const stdin = stdinText(words, args, cwd, shellVars);
    // Fail closed on purpose: stdin piped from an arbitrary command (e.g.
    // `git log | gh pr create --body-file -`) is invisible to this hook, and
    // the text would go straight to the public repo. Ask for a file instead.
    if (stdin === null) deny(REASON_STDIN);
    parts.push(stdin);
  }
  if (parts.includes(null)) deny(REASON_SOURCE);
  if (holdsTerm(parts.join("\n"))) deny(REASON_TEXT);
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

function isExecutableFile(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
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

/**
 * `g`: the parsed `git` call (cwd, config entries, the global options to
 * replay on every lookup, push args). `env`: the environment it runs with.
 */
function checkPush(g, env, hooksConfigured) {
  const { cwd, config, args } = g;
  // Every lookup sees what the push will see: its -c/--config-env/--git-dir and env.
  const git = (a) => gitOut(cwd, [...g.globals, ...a], env);
  const currentBranch = () => git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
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
  let remote = positional[0] ?? repoOpt;
  if (remote === undefined) {
    const branch = currentBranch();
    remote =
      (branch && git(["config", `branch.${branch}.pushRemote`])) ||
      git(["config", "remote.pushDefault"]) ||
      (branch && git(["config", `branch.${branch}.remote`])) ||
      "origin";
  }
  // A lookup the command's own options break (e.g. `--config-env` naming an
  // unset variable) falls back to the plain one: an unresolved target must
  // not skip the checks below.
  const urlArgs = ["remote", "get-url", "--push", remote];
  const url = /[:/]/.test(remote) ? remote : (git(urlArgs) ?? gitOut(cwd, urlArgs));
  if (!isTarget(url)) return;
  if (noVerify) deny(REASON_NO_VERIFY);
  if (hooksConfigured || hooksOverridden(env, config)) deny(REASON_HOOKS);
  // A persisted core.hooksPath whose directory has no pre-push runs no guard
  // at all (git skips a missing hook silently): `/dev/null`, a removed dir, a
  // worktree where husky never ran. Unset → .git/hooks, left alone: denying
  // there would block every fresh clone that has not installed hooks yet.
  // Present but empty (`--get` exits 0 with no output) counts as set: git then
  // looks for hooks in the cwd, which holds no pre-push. Only exit 1 (key
  // missing) is unset.
  const hooksPath = git(["config", "--get", "core.hooksPath"]);
  if (hooksPath === "") deny(REASON_HOOKS_MISSING);
  if (hooksPath !== null) {
    const top = git(["rev-parse", "--show-toplevel"]) ?? cwd;
    if (!isExecutableFile(join(expandPath(top, hooksPath), "pre-push"))) deny(REASON_HOOKS_MISSING);
  }

  const names = [];
  let refspecs = positional.slice(1);
  let everyRef = mirror;
  const isName = !/[:/]/.test(remote);
  if (isName && git(["config", "--type=bool", `remote.${remote}.mirror`]) === "true") everyRef = true;
  if (refspecs.length === 0 && !all && !tags && !everyRef) {
    // Configured push refspecs replace the default. Their sources may be
    // wildcards over any namespace (`refs/custom/*:refs/heads/topic-*`), so be
    // conservative: check every ref name, plus the refspec text itself, whose
    // destination side can name a ref too.
    const configured = isName ? git(["config", "--get-all", `remote.${remote}.push`]) : null;
    const pushDefault = git(["config", "push.default"]);
    if (configured) {
      refspecs = configured.split("\n");
      everyRef = true;
    } else if (pushDefault === "matching") {
      // Matching pushes the branches both sides have: a subset of local ones.
      all = true;
    } else {
      const branch = currentBranch();
      if (branch) names.push(branch);
      // upstream pushes to the configured merge ref, whatever its name.
      if (branch && (pushDefault === "upstream" || pushDefault === "tracking")) {
        names.push(git(["config", `branch.${branch}.merge`]) ?? "");
      }
    }
  }
  for (const spec of refspecs) {
    for (const side of spec.replace(/^\+/, "").split(":")) {
      if (side === "HEAD" || side === "@") {
        const branch = currentBranch();
        if (branch) names.push(branch);
      } else if (side) names.push(side);
    }
  }
  if (everyRef) names.push(git(["for-each-ref", "--format=%(refname)"]) ?? "");
  if (all) names.push(git(["for-each-ref", "--format=%(refname:short)", "refs/heads"]) ?? "");
  if (tags || followTags) names.push(git(["for-each-ref", "--format=%(refname:short)", "refs/tags"]) ?? "");
  if (names.length && holdsTerm(names.join("\n"))) deny(REASON_REF);
}

/**
 * `git [-C dir] [-c k=v] … <sub> args` → { cwd, config, globals, sub, args }.
 * `config`: the `-c`/`--config-env` entries (`key[=value]`); `globals`: every
 * global option but `-C`, replayed on the hook's own git lookups.
 */
function parseGit(args, cwd) {
  const config = [];
  const globals = [];
  let i = 0;
  for (; i < args.length && args[i].startsWith("-"); i++) {
    const a = args[i];
    if (a === "-C") cwd = expandPath(cwd, args[++i] ?? ".");
    else if (a === "-c" || a === "--config-env") {
      config.push(args[++i] ?? "");
      globals.push(a, args[i] ?? "");
    } else if (a.startsWith("--config-env=")) {
      config.push(a.slice("--config-env=".length));
      globals.push(a);
    } else if (a === "--git-dir" || a === "--work-tree" || a === "--namespace") {
      globals.push(a, args[++i] ?? "");
    } else if (/^--(?:git-dir|work-tree|namespace)=/.test(a)) globals.push(a);
  }
  return { cwd, config, globals, sub: args[i], args: args.slice(i + 1) };
}

const MAX_SHELL_DEPTH = 4;

/**
 * `inherited`: the environment the shell running `command` starts with (the
 * hook's own env at the top, a parent's exports in a child shell).
 * `state.hooksConfigured`: a `git config` call earlier in the command line
 * wrote core.hooksPath — a file write, so it outlives the child shell that made it.
 */
function check(command, startCwd, depth = 0, inherited = { ...process.env }, state = { hooksConfigured: false }) {
  let cwd = startCwd;
  const exported = { ...inherited };
  const shellVars = {}; // `NAME=value` on its own: expands in this shell, not exported
  for (const words of splitCommands(command)) {
    const u = unwrap(words, cwd);
    const env = applyEnv(exported, u);
    if (u.shell !== undefined) {
      // `bash -c "<cmd>"`: a command of its own, in a child shell (its cd and
      // exports stay inside).
      if (depth < MAX_SHELL_DEPTH) check(u.shell, u.cwd, depth + 1, env, state);
      // Too deep to follow: the target is unknown here, so fail closed, but
      // only for text that could publish at all.
      else if (/\bgh\b|\bgit\b[\s\S]*\bpush\b/.test(u.shell)) deny(REASON_DEPTH);
      continue;
    }
    const { prog, args } = u;
    if (prog === undefined) {
      if (!u.clear) for (const [k, v] of Object.entries(u.env)) if (v !== undefined) shellVars[k] = v;
    } else if (prog === "cd") {
      cwd = expandPath(cwd, args[0] ?? "~");
    } else if (prog === "export") {
      for (const a of args) {
        if (ASSIGNMENT.test(a)) {
          const name = a.slice(0, a.indexOf("="));
          exported[name] = a.slice(a.indexOf("=") + 1);
          delete shellVars[name]; // the exported value is now the shell's one too
        } else if (Object.hasOwn(shellVars, a)) exported[a] = shellVars[a];
      }
    } else if (prog === "unset") {
      for (const a of args) {
        delete exported[a];
        delete shellVars[a];
      }
    } else if (prog === "gh") {
      const view = { ...exported, ...shellVars };
      checkGh(words, args, env, { ...view, ...env }, view, u.cwd, command);
    } else if (prog === "git") {
      const g = parseGit(args, u.cwd);
      if (g.sub === "push") checkPush(g, env, state.hooksConfigured);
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
