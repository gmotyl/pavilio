import { existsSync, readFileSync, realpathSync, statSync } from "fs";
import { dirname, join, resolve } from "path";
import { fileURLToPath, pathToFileURL } from "url";

import { parseAtlassianUrl } from "./atlassian-url";
import { pageBacklog } from "./backlog";
import { cloneRepo } from "./clone-repo";
import { readWikiConfig, type WikiConfig } from "./config";
import { listContradictions, removeContradiction } from "./contradictions";
import { preferencesFileFor } from "../../config";
import { fetchArticle } from "./fetch-article";
import { fetchYoutube, UvMissingError, type Runner } from "./fetch-youtube";
import { addBacklink, clearCandidates, harvestStatus, knowledgeTargets, listCandidates } from "./harvest";
import { buildIndex } from "./index-md";
import { pendingRecords, recordIngested } from "./ledger";
import { lintDiagrams } from "./diagrams";
import { lintWiki } from "./lint";
import { releaseLock, takeLock } from "./lock";
import { countMentions } from "./mentions";
import { projectKind } from "../projects/kind";
import { projectFileLink } from "./panel-link";
import { walkWikiPages } from "./pages";
import { resolveProject, type FetchLike } from "./project";
import { oneLine, saveAtlassian } from "./save-atlassian";

/**
 * `scripts/wiki <command>` — the wiki's deterministic half, for skills and agents.
 *
 * Every command prints exactly one JSON object on stdout and exits 0 (ok), 1 (error, `{error}`)
 * or 2 (ask the user, `{ask: true, reason}`). Diagnostics and usage go to stderr only.
 *
 * Paths in receipts: `pending` and `record` paths are project-relative; `index` `written`/`removed`,
 * `fetch-article`/`fetch-youtube`/`save-atlassian` `raw`, `clone-repo` `clonePath` and every page in `mentions`/`lint` are
 * wiki-relative (relative to `projects/<p>/wiki/`), except `lint`'s own `wiki/…` page keys and
 * `backlog`'s source paths, which are project-root `wiki/…` paths ready for a page writer.
 *
 * The workspace root (the dir holding `projects/` and `.projects.local.md`) comes from
 * `PAVILIO_WORKSPACE_ROOT`, defaulting to the dir above `panel/` — in an installed workspace
 * `scripts/` and `panel/` are both synced to the workspace root, so that IS the workspace.
 */

const USAGE = `usage: scripts/wiki <command> [args]

  project [--name <p>] [--cwd <dir>]        {project, via, kind} | exit 2 {ask, reason}
                                            kind: project | research | knowledge
  panel-link <path>                         {link}: panel route for a projects-relative path, no host:
                                            /project/<p>/<section>?file=… (notes, memo, progress,
                                            qa, mockups; archived/<p>/ too), /project/<p>/wiki?file=…
                                            or /view/… for the rest; a leading projects/ is stripped
  pending <p> [--only <path>]...            {pending: [{path, hash, status}]}; --only repeats
          [--rewrite]                       --rewrite also returns ledgered unchanged --only
                                            paths (status changed) to re-ingest them; needs
                                            --only, else exit 1 {error}
  record <p> <path> <hash>                  {ok: true}
  lock take|release <p> --session <id>      {held, takenOver[, busy]} (release adds released;
                                            busy: guard still busy, nothing decided — retry)
  mentions <p> [--touched a,b]              {slugs, qualifying}; slugs are entities/x, concepts/x
  backlog <p> [--touched a,b]               {create, update, waiting}: what page writers still owe;
                                            create/update map slug → wiki/sources/… paths
  index <p>                                 {written, removed} | exit 1 {error, page}
  lint <p>                                  {broken, orphans, malformed, untyped, stale, codeIdentifiers,
                                            missingUrl, diagrams[, diagramCheck]}: diagrams = mermaid blocks
                                            that fail to parse; diagramCheck = why it was skipped
  stats <p>                                 {pages}: .md pages under wiki/ except raw/, log.md and
                                            every index.md (no wiki/ → 0)
  config                                    {sessionStartIngest, writerModel, searchMinPages}
  fetch-article <p> <url>                   {raw, title, warning?}
  fetch-youtube <p> <url>                   {raw, title, track}: transcript via uvx yt-dlp into
                                            raw/youtube-<id>.md | exit 2 {ask, reason} without uv
  save-atlassian <p> <url> --title <t> [--meta k=v]
                                            {raw, title, replaced?}: stdin body →
                                            raw/confluence-<id>-<slug>.md | raw/jira-<KEY>.md;
                                            --meta repeats (distinct keys); body must be piped
                                            | exit 2 {ask, reason} for a URL without
                                            an id | exit 1 {raw: "", title, warning} on a stub
  clone-repo <p> <url>                      {clonePath, commitSha, action}
  candidates                                {items: [{id, project, text, details, date, source, scope,
                                            group}]}: the ## Knowledge candidates (scope generic) and
                                            ## Group candidates (scope group, group = the project's
                                            current group: or null) of every non-archived wiki
                                            except kind: knowledge ones (and, as a stopgap for
                                            legacy cards without kind:, the project named
                                            knowledge); source is wiki/sources/… or null
  clear-candidates --ids <file.json>        {removed}: drop exactly those candidate lines
                                            (file holds a JSON array of ids)
  backlink <p> <source page> <target>       {added}: - [[<project>:wiki/<slug>]] under the page's
                                            ## Knowledge (created at the end when absent);
                                            target is wiki/<slug> (= knowledge:wiki/<slug>) or
                                            <project>:wiki/<slug> for a group wiki; a new link's
                                            project must be a current knowledge target (global
                                            or a group wiki, see targets), else exit 1; a link
                                            already there is {added:false} either way
  backlink --keep <p> <source page> <target>
                                            the same without the knowledge-target check, for
                                            ingest re-appending links it captured before a
                                            rewrite (syntax, path and dedupe checks still apply)
  harvest-status                            {lastRun, daysAgo, waiting, waitingGroup}: newest harvest
                                            entry in knowledge/wiki/log.md (null = never),
                                            candidates waiting, of which from ## Group candidates
  contradictions <p>                        {count, items: [{id, date, text, details}]}: the
                                            bullets under ## Contradictions of
                                            wiki/open-questions.md with their dedented sub-lines
                                            (none or no file → count 0); id = hash of the bullet line
  contradictions <p> --remove <id>          {removed}: drop that bullet with its indented
                                            sub-lines; an unknown id is {removed:false}
  targets                                   {global, groups: {<group>: <project>}}: the harvest
                                            targets — non-archived kind: knowledge projects, keyed
                                            by group: (none → global) | exit 1 {error} when ambiguous

<p> is a project dir under <workspace>/projects/. Paths in receipts are wiki-relative except
pending/record paths (project-relative). Exit: 0 ok, 1 error {error}, 2 ask the user.
Workspace: $PAVILIO_WORKSPACE_ROOT, default the dir that contains scripts/ and panel/.
`;

type Writable = { write(chunk: string): unknown };

export type CliDeps = {
  stdout: Writable;
  stderr: Writable;
  cwd: string;
  env: Record<string, string | undefined>;
  /** Overrides `env.PAVILIO_WORKSPACE_ROOT` and the default. */
  workspaceRoot?: string;
  fetch?: FetchLike;
  /** Command runner for `fetch-youtube` (tests inject a fake yt-dlp). */
  run?: Runner;
  /** Clock for `harvest-status` (tests pin "today"). */
  now?: () => Date;
  /** Whole stdin as utf8, for `save-atlassian` (tests feed a string). */
  readStdin?: () => Promise<string>;
};

type StdinLike = AsyncIterable<Buffer | string> & { isTTY?: boolean };

/** Read all of `stdin` as utf8; a terminal is refused, since waiting for its EOF only hangs the agent. */
export async function readProcessStdin(stdin: StdinLike = process.stdin): Promise<string> {
  if (stdin.isTTY) throw new CliError("save-atlassian reads the body from stdin; it must be piped on stdin, not a terminal");
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

/** The dir above `panel/`: `panel/server/lib/wiki/cli.ts` → four levels up. */
const DEFAULT_WORKSPACE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

/** A usage mistake: exit 1 with `{error}` and the usage on stderr. */
class CliError extends Error {}
class UnknownCommand extends Error {}

type Parsed = { positional: string[]; flags: Map<string, string[]> };

/** Flags that take no value: present → `"true"`. */
const SWITCHES = new Set(["keep", "rewrite"]);

/**
 * `--flag value` and `--flag=value`; a flag without a value is an error. Repeats are kept in order.
 * A switch (`SWITCHES`) takes no value and refuses `=value`.
 */
function parseArgs(args: string[]): Parsed {
  const positional: string[] = [];
  const flags = new Map<string, string[]>();
  const add = (key: string, value: string) => flags.set(key, [...(flags.get(key) ?? []), value]);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    if (SWITCHES.has(eq === -1 ? arg.slice(2) : arg.slice(2, eq))) {
      if (eq !== -1) throw new CliError(`${arg.slice(0, eq)} takes no value`);
      add(arg.slice(2), "true");
      continue;
    }
    if (eq !== -1) {
      add(arg.slice(2, eq), arg.slice(eq + 1));
      continue;
    }
    const value = args[i + 1];
    if (value === undefined) throw new CliError(`${arg} needs a value`);
    add(arg.slice(2), value);
    i++;
  }
  return { positional, flags };
}

function only(parsed: Parsed, count: number, what: string, allowed: string[] = []): string[] {
  if (parsed.positional.length !== count) throw new CliError(`expected ${what}`);
  for (const key of parsed.flags.keys()) {
    if (!allowed.includes(key)) throw new CliError(`unknown flag --${key}`);
  }
  return parsed.positional;
}

/** `<workspaceRoot>/projects/<name>`, which must be an existing dir; the name is a plain dir name. */
function projectDir(workspaceRoot: string, name: string): string {
  if (!name || name === "." || name.includes("..") || /[/\\]/.test(name)) {
    throw new CliError(`invalid project name: ${JSON.stringify(name)}`);
  }
  const dir = join(workspaceRoot, "projects", name);
  let isDir = false;
  try {
    isDir = statSync(dir).isDirectory();
  } catch {
    // missing
  }
  if (!isDir) throw new CliError(`no project dir: projects/${name}`);
  return dir;
}

/** `--touched a,b` as a slug list (undefined when absent); warns about a slug without a namespace. */
function touchedSlugs(raw: string | undefined, deps: CliDeps): string[] | undefined {
  if (raw === undefined) return undefined;
  const touched = raw.split(",").map((s) => s.trim()).filter(Boolean);
  for (const slug of touched) {
    if (!/^(entities|concepts)\/./.test(slug)) {
      deps.stderr.write(`wiki: --touched "${slug}" is not namespaced (entities/<slug> or concepts/<slug>)\n`);
    }
  }
  return touched;
}

/** The `--ids` file: a JSON array of candidate ids (or `{ids: [...]}`). */
function readIds(path: string): string[] {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`cannot read ids file ${path}: ${(err as Error).message}`);
  }
  const ids = Array.isArray(data) ? data : (data as { ids?: unknown } | null)?.ids;
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
    throw new Error("ids file must hold a JSON array of candidate ids");
  }
  return ids;
}

type Outcome = { code: 0 | 1 | 2; body: Record<string, unknown> };
const ok = (body: Record<string, unknown>): Outcome => ({ code: 0, body });

async function readConfig(workspaceRoot: string): Promise<WikiConfig> {
  // This machine's per-machine document; this panel's own workspace honours a local override.
  return readWikiConfig(await preferencesFileFor(workspaceRoot));
}

async function dispatch(command: string, args: string[], deps: CliDeps, workspaceRoot: string): Promise<Outcome> {
  const parsed = parseArgs(args);
  // A single-value flag given twice is an error, never a silent "last one wins".
  const flag = (name: string) => {
    const values = parsed.flags.get(name);
    if (values && values.length > 1) throw new CliError(`--${name} given more than once`);
    return values?.[0];
  };
  switch (command) {
    case "project": {
      only(parsed, 0, "no positional arguments", ["name", "cwd"]);
      const cwd = flag("cwd");
      const result = await resolveProject({
        workspaceRoot,
        name: flag("name"),
        cwd: cwd === undefined ? deps.cwd : resolve(deps.cwd, cwd),
        env: deps.env,
        fetch: deps.fetch ?? (globalThis.fetch as FetchLike),
      });
      if (result.ok) {
        const kind = projectKind(join(workspaceRoot, "projects"), result.project);
        return ok({ project: result.project, via: result.via, kind });
      }
      return { code: 2, body: { ask: true, reason: result.reason } };
    }
    case "panel-link": {
      const [path] = only(parsed, 1, "panel-link <projects-relative path>");
      // Agents often hold workspace-relative paths (`projects/<p>/…`); strip that prefix here
      // only — the link builders take projectsDir-relative paths.
      return ok({ link: projectFileLink(path.replace(/^projects\//, "")) });
    }
    case "pending": {
      const [p] = only(parsed, 1, "pending <p> [--only <path>]... [--rewrite]", ["only", "rewrite"]);
      const dir = projectDir(workspaceRoot, p);
      const onlyPaths = parsed.flags.get("only");
      const rewrite = parsed.flags.has("rewrite");
      if (rewrite && onlyPaths === undefined) throw new CliError("--rewrite needs --only");
      return ok({ pending: pendingRecords(dir, onlyPaths === undefined ? {} : { only: onlyPaths, rewrite }) });
    }
    case "record": {
      const [p, path, hash] = only(parsed, 3, "record <p> <path> <hash>");
      recordIngested(projectDir(workspaceRoot, p), path, hash);
      return ok({ ok: true });
    }
    case "lock": {
      const [action, p] = only(parsed, 2, "lock take|release <p> --session <id>", ["session"]);
      const session = flag("session");
      if (!session) throw new CliError("lock needs --session <id>");
      const dir = projectDir(workspaceRoot, p);
      if (action === "take") return ok({ ...takeLock(dir, session) });
      if (action === "release") {
        const { released } = releaseLock(dir, session);
        return ok({ held: false, takenOver: false, released });
      }
      throw new CliError(`unknown lock action: ${action}`);
    }
    case "mentions": {
      const [p] = only(parsed, 1, "mentions <p> [--touched a,b]", ["touched"]);
      return ok({ ...countMentions(projectDir(workspaceRoot, p), { touched: touchedSlugs(flag("touched"), deps) }) });
    }
    case "backlog": {
      const [p] = only(parsed, 1, "backlog <p> [--touched a,b]", ["touched"]);
      return ok({ ...pageBacklog(projectDir(workspaceRoot, p), { touched: touchedSlugs(flag("touched"), deps) }) });
    }
    case "index": {
      const [p] = only(parsed, 1, "index <p>");
      const result = buildIndex(join(projectDir(workspaceRoot, p), "wiki"));
      if (result.ok) return ok({ written: result.written, removed: result.removed });
      return { code: 1, body: { error: result.error, page: result.page } };
    }
    case "lint": {
      const [p] = only(parsed, 1, "lint <p>");
      projectDir(workspaceRoot, p);
      return ok({ ...lintWiki(workspaceRoot, p), ...(await lintDiagrams(workspaceRoot, p)) });
    }
    case "stats": {
      const [p] = only(parsed, 1, "stats <p>");
      const pages = walkWikiPages(join(projectDir(workspaceRoot, p), "wiki"));
      // Generated indexes are navigation, not content: index.md at any depth is left out.
      return ok({ pages: pages.filter((page) => !/(^|\/)index\.md$/.test(page.path)).length });
    }
    case "config": {
      only(parsed, 0, "no arguments");
      return ok({ ...(await readConfig(workspaceRoot)) });
    }
    case "fetch-article": {
      const [p, url] = only(parsed, 2, "fetch-article <p> <url>");
      const options = deps.fetch ? { fetch: deps.fetch as typeof fetch } : {};
      return ok({ ...(await fetchArticle(projectDir(workspaceRoot, p), url, options)) });
    }
    case "fetch-youtube": {
      const [p, url] = only(parsed, 2, "fetch-youtube <p> <url>");
      const dir = projectDir(workspaceRoot, p);
      try {
        return ok({ ...(await fetchYoutube(dir, url, deps.run ? { run: deps.run } : {})) });
      } catch (err) {
        if (err instanceof UvMissingError) return { code: 2, body: { ask: true, reason: err.message } };
        throw err;
      }
    }
    case "save-atlassian": {
      const usage = "save-atlassian <p> <url> --title <t> [--meta k=v]";
      const [p, url] = only(parsed, 2, usage, ["title", "meta"]);
      const title = flag("title");
      if (title === undefined) throw new CliError(`save-atlassian needs --title: ${usage}`);
      // `--meta key=value` repeats; pairs keep their command-line order (entries, not an object,
      // which would sort integer-like keys first). A repeated key is refused, like a repeated flag.
      const meta: Array<[string, string]> = [];
      for (const pair of parsed.flags.get("meta") ?? []) {
        const eq = pair.indexOf("=");
        const key = pair.slice(0, eq);
        if (eq <= 0 || !key.trim()) throw new CliError(`--meta needs key=value, got ${JSON.stringify(pair)}`);
        // Compared as written: the file puts the key on one line, so "a b" and "a  b" are one key.
        const written = oneLine(key);
        if (meta.some(([k]) => oneLine(k) === written)) {
          throw new CliError(`--meta key ${JSON.stringify(written)} given more than once`);
        }
        meta.push([key, pair.slice(eq + 1)]);
      }
      const dir = projectDir(workspaceRoot, p);
      if (!parseAtlassianUrl(url)) {
        return {
          code: 2,
          body: {
            ask: true,
            reason: `not a Confluence page or Jira issue URL: ${url} — pass a page or issue URL resolved through the Atlassian MCP`,
          },
        };
      }
      const body = await (deps.readStdin ?? readProcessStdin)();
      const receipt = saveAtlassian(dir, url, { title, body, meta, now: deps.now?.() });
      // The stub or collision guard wrote nothing: an error (`error`, like every exit 1), but the
      // receipt still says why in `warning`.
      if (receipt.warning) return { code: 1, body: { ...receipt, error: receipt.warning } };
      return ok({ ...receipt });
    }
    case "clone-repo": {
      const [p, url] = only(parsed, 2, "clone-repo <p> <url>");
      return ok({ ...(await cloneRepo(projectDir(workspaceRoot, p), url)) });
    }
    case "candidates": {
      only(parsed, 0, "no arguments");
      return ok({ ...listCandidates(workspaceRoot) });
    }
    case "clear-candidates": {
      only(parsed, 0, "clear-candidates --ids <file.json>", ["ids"]);
      const file = flag("ids");
      if (!file) throw new CliError("clear-candidates needs --ids <file.json>");
      return ok({ ...clearCandidates(workspaceRoot, readIds(resolve(deps.cwd, file))) });
    }
    case "backlink": {
      const [p, page, target] = only(parsed, 3, "backlink [--keep] <p> <source page> <[project:]wiki/<slug>>", [
        "keep",
      ]);
      projectDir(workspaceRoot, p);
      return ok({ ...addBacklink(workspaceRoot, p, page, target, { keep: flag("keep") === "true" }) });
    }
    case "contradictions": {
      const [p] = only(parsed, 1, "contradictions <p> [--remove <id>]", ["remove"]);
      const dir = projectDir(workspaceRoot, p);
      const id = flag("remove");
      return ok(id === undefined ? { ...listContradictions(dir) } : { ...removeContradiction(dir, id) });
    }
    case "targets": {
      only(parsed, 0, "no arguments");
      return ok({ ...knowledgeTargets(workspaceRoot) });
    }
    case "harvest-status": {
      only(parsed, 0, "no arguments");
      return ok({ ...harvestStatus(workspaceRoot, (deps.now ?? (() => new Date()))()) });
    }
    default:
      throw new UnknownCommand(command);
  }
}

/** Run one CLI invocation; returns the exit code. Never throws. */
export async function main(argv: string[], deps: CliDeps): Promise<number> {
  const print = (body: Record<string, unknown>) => deps.stdout.write(JSON.stringify(body) + "\n");
  const [command, ...args] = argv;
  if (command === "help" || command === "--help" || command === "-h") {
    deps.stderr.write(USAGE);
    print({ usage: USAGE });
    return 0;
  }
  const workspaceRoot = resolve(deps.workspaceRoot ?? (deps.env.PAVILIO_WORKSPACE_ROOT || DEFAULT_WORKSPACE_ROOT));
  try {
    if (command === undefined) throw new UnknownCommand("");
    const outcome = await dispatch(command, args, deps, workspaceRoot);
    print(outcome.body);
    return outcome.code;
  } catch (err) {
    if (err instanceof UnknownCommand) {
      print({ error: command === undefined ? "missing command" : `unknown command: ${command}` });
      deps.stderr.write(USAGE);
      return 1;
    }
    print({ error: (err as Error)?.message ?? String(err) });
    if (err instanceof CliError) deps.stderr.write(USAGE);
    return 1;
  }
}

/** True when this module is the process entry (`tsx cli.ts …`), not an import. */
function isEntry(): boolean {
  const entry = process.argv[1];
  if (!entry || !existsSync(entry)) return false;
  return pathToFileURL(realpathSync(entry)).href === pathToFileURL(realpathSync(fileURLToPath(import.meta.url))).href;
}

if (isEntry()) {
  void main(process.argv.slice(2), {
    stdout: process.stdout,
    stderr: process.stderr,
    cwd: process.cwd(),
    env: process.env,
  }).then((code) => {
    process.exitCode = code;
  });
}
