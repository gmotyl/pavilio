#!/usr/bin/env node
/*
 * Claude Code `PreToolUse` hook, matched on `Bash`: refuse a command that would
 * publish a blocked term to the public gmotyl/pavilio repository.
 *
 * Reads the hook payload as JSON on stdin and looks at `tool_input.command`.
 * Only commands whose target is gmotyl/pavilio are checked — through `-R/--repo`
 * (or `GH_REPO=`), an explicit push URL, or the effective cwd's remote URL.
 * Every other repository passes untouched: employer repos legitimately contain
 * the blocked terms.
 *
 * - `gh pr|issue|api|release|gist …`: the whole command text, plus the content
 *   of any `--body-file`/`-F`/`--notes-file`/`--input` file (and `gh api`
 *   `-F key=@file` fields), goes through `scripts/git-hooks/blocked-terms
 *   --text`. A match → deny.
 * - `git push …`: `--no-verify` (or a prefix git accepts for it) → deny (the pre-push hook is the backstop that
 *   flag skips). Otherwise every pushed ref name goes through the same check.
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

const REASON_TEXT =
  "leak-guard: this command would publish a blocked term to gmotyl/pavilio " +
  "(the term is not shown). Reword the text or the file it reads and retry.";
const REASON_REF =
  "leak-guard: a pushed ref name holds a blocked term (not shown). " +
  "Rename the branch or tag before pushing to gmotyl/pavilio.";
const REASON_NO_VERIFY =
  "leak-guard: pre-push guards pavilio pushes; run it without --no-verify.";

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
 */
function splitCommands(src) {
  const commands = [];
  let words = [];
  let word = null;
  let heredocs = [];
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length) commands.push(words);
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
    if (";&|()".includes(c)) {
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

/** Leading `NAME=value` words → env map, and the rest. */
function splitAssignments(words) {
  const env = {};
  let i = 0;
  for (; i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]); i++) {
    const eq = words[i].indexOf("=");
    env[words[i].slice(0, eq)] = words[i].slice(eq + 1);
  }
  return { env, rest: words.slice(i) };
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
  if (!p || p === "-") return ""; // stdin: a heredoc is already in the command text
  try {
    return readFileSync(expandPath(cwd, p), "utf8");
  } catch {
    return ""; // gh will fail on it anyway; nothing to publish
  }
}

function checkGh(args, env, cwd, fullText) {
  const sub = args[0];
  if (!GH_TEXT_COMMANDS.has(sub)) return;

  // Target: -R/--repo beats GH_REPO beats a `gh api repos/<o>/<n>/…` path beats cwd.
  const repoFlag = optionValues(args, "-R", "--repo").at(-1) ?? env.GH_REPO;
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
  const text = [fullText, ...files.map((f) => readIfFile(cwd, f))].join("\n");
  if (holdsTerm(text)) deny(REASON_TEXT);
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

function checkPush(args, cwd) {
  const positional = [];
  let noVerify = false;
  let all = false;
  let tags = false;
  let followTags = false;
  let repoOpt;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (isNoVerify(a)) noVerify = true;
    else if (a === "--all" || a === "--mirror" || a === "--branches") all = true;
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

  const names = [];
  const refspecs = positional.slice(1);
  if (refspecs.length === 0 && !all && !tags) {
    const branch = currentBranch(cwd);
    if (branch) names.push(branch);
  }
  for (const spec of refspecs) {
    for (const side of spec.replace(/^\+/, "").split(":")) {
      if (side === "HEAD" || side === "@") {
        const branch = currentBranch(cwd);
        if (branch) names.push(branch);
      } else if (side) names.push(side);
    }
  }
  if (all) names.push(gitOut(cwd, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]) ?? "");
  if (tags || followTags) names.push(gitOut(cwd, ["for-each-ref", "--format=%(refname:short)", "refs/tags"]) ?? "");
  if (names.length && holdsTerm(names.join("\n"))) deny(REASON_REF);
}

/** `git [-C dir] [-c k=v] … <sub> args` → { cwd, sub, args }. */
function parseGit(args, cwd) {
  let i = 0;
  for (; i < args.length && args[i].startsWith("-"); i++) {
    if (args[i] === "-C") cwd = expandPath(cwd, args[++i] ?? ".");
    else if (args[i] === "-c" || args[i] === "--git-dir" || args[i] === "--work-tree") i++;
  }
  return { cwd, sub: args[i], args: args.slice(i + 1) };
}

function check(command, startCwd) {
  let cwd = startCwd;
  for (const words of splitCommands(command)) {
    const { env, rest } = splitAssignments(words);
    const [prog, ...args] = rest;
    if (prog === "cd") {
      cwd = expandPath(cwd, args[0] ?? "~");
    } else if (prog === "gh") {
      checkGh(args, env, cwd, command);
    } else if (prog === "git") {
      const g = parseGit(args, cwd);
      if (g.sub === "push") checkPush(g.args, g.cwd);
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
