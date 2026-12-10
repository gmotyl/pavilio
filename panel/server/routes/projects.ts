import { Router } from "express";
import {
  readFileSync,
  existsSync,
  readdirSync,
  statSync,
  lstatSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "fs";
import { join, resolve, basename, relative, dirname, isAbsolute, sep } from "path";
import {
  discoverProjects,
  findProject,
  resolveProjectRoot,
  resolvesInsideProjectsDir,
  type RepoEntry,
} from "../lib/discovery.js";
import { expandHome } from "../lib/paths.js";
import { getConfig } from "../config.js";
import { parseOpenSpecConfig, resolveOpenSpecRoot } from "../lib/openspec.js";
import { diffActiveChanges, listRepoWorktrees } from "../lib/worktrees.js";
import { getAllDefaultUsers, setDefaultUser } from "../lib/project-default-user.js";
import { listOsUsers } from "../lib/os-users.js";
import { buildWikiTree } from "../lib/wiki/tree.js";
import { scaffoldProject } from "../lib/projects/scaffold.js";
import { isValidProjectSlug, slugifyProjectTitle } from "../../shared/projects/slug.js";
import { localISODate } from "../lib/dateLocal.js";
import { parseGroupName, readGroup, rewriteGroup } from "../lib/projects/group.js";
import { projectKind } from "../lib/projects/kind.js";
import { splitFrontmatter } from "../lib/projects/frontmatter.js";
import { commitPaths } from "../lib/projects/commitPaths.js";

export type { WikiTree, WikiPageInfo, WikiPageGroup } from "../../shared/wiki/tree-types.js";

const router = Router();

/** Cross-platform: forward slashes only in API responses. */
function toPosix(p: string): string {
  return sep === "/" ? p : p.split(sep).join("/");
}

/** True when `abs` is the root itself or lies under it (no `..` traversal). */
function isPathUnder(abs: string, root: string): boolean {
  if (abs === root) return true;
  const rel = relative(root, abs);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * The dir a project-scoped read route serves: a live project, then `archived/<name>` (the
 * archived view keeps context and plans readable), then any other existing dir under
 * projectsDir, as before. Null for a traversal-shaped name, a dir that is not there, or one
 * whose realpath leaves projectsDir (the allowlists compare lexical paths).
 */
function projectDirFor(projectsDir: string, name: string): string | null {
  const direct = resolve(projectsDir, name);
  if (!isPathUnder(direct, projectsDir) || direct === projectsDir) return null;
  const found = resolveProjectRoot(projectsDir, name);
  if (found) return join(found.root, name);
  return resolvesInsideProjectsDir(projectsDir, direct) ? direct : null;
}

interface ContextSource {
  id: string;
  label: string;
  absoluteRoot: string;
}
interface ContextFile {
  source: string;
  filename: string;
  absolutePath: string;
  modified: number;
  /** Forward-slash path relative to projectsDir when source is "project"; null otherwise. */
  relativeToProjectsDir: string | null;
}
interface AdrFile {
  source: string;
  filename: string;
  absolutePath: string;
  modified: number;
  adrNumber: number | null;
  slug: string;
  /** Forward-slash path relative to projectsDir when source is "project"; null otherwise. */
  relativeToProjectsDir: string | null;
}
/** Living spec (current behavior of a feature area) under <root>/specs/. */
type SpecFile = ContextFile;

interface PlanFile {
  source: string;
  filename: string;
  absolutePath: string;
  modified: number;
  /** Forward-slash path relative to projectsDir when the file lives under it; null otherwise. */
  relativeToProjectsDir: string | null;
}
interface PlanSource {
  id: string;
  label: string;
  absoluteRoot: string;
  files: PlanFile[];
}

const ADR_FILE_RE = /^(\d{1,4})-([\w-]+)\.md$/i;

/**
 * A repos.json entry as read from disk, before discovery validates it. Typed like the
 * shape callers expect, but nothing is checked — `present` is derived by discovery only.
 */
type RawRepoEntry = Omit<RepoEntry, "present">;

function readReposJson(projectDir: string): RawRepoEntry[] {
  const path = join(projectDir, "repos.json");
  if (!existsSync(path)) return [];
  try {
    const raw = JSON.parse(readFileSync(path, "utf-8"));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function relativeToProjects(abs: string, projectsDir: string): string | null {
  return isPathUnder(abs, projectsDir) ? toPosix(relative(projectsDir, abs)) : null;
}

function listContextFilesInRoot(absoluteRoot: string, sourceId: string, projectsDir: string): ContextFile[] {
  const out: ContextFile[] = [];
  for (const name of ["CONTEXT.md", "CONTEXT-MAP.md"]) {
    const abs = join(absoluteRoot, name);
    if (existsSync(abs) && statSync(abs).isFile()) {
      out.push({
        source: sourceId,
        filename: name,
        absolutePath: abs,
        modified: statSync(abs).mtimeMs,
        relativeToProjectsDir: relativeToProjects(abs, projectsDir),
      });
    }
  }
  return out;
}

function listSpecFilesInRoot(absoluteRoot: string, sourceId: string, projectsDir: string): SpecFile[] {
  const specsDir = join(absoluteRoot, "specs");
  if (!existsSync(specsDir) || !statSync(specsDir).isDirectory()) return [];
  const out: SpecFile[] = [];
  for (const e of readdirSync(specsDir, { withFileTypes: true })) {
    if (!e.isFile() || !e.name.endsWith(".md")) continue;
    const abs = join(specsDir, e.name);
    out.push({
      source: sourceId,
      filename: e.name,
      absolutePath: abs,
      modified: statSync(abs).mtimeMs,
      relativeToProjectsDir: relativeToProjects(abs, projectsDir),
    });
  }
  out.sort((a, b) => a.filename.localeCompare(b.filename));
  return out;
}

function listAdrFilesInRoot(absoluteRoot: string, sourceId: string, projectsDir: string): AdrFile[] {
  // Prefer docs/adr/ over adr/ when both exist
  const candidates = [join(absoluteRoot, "docs", "adr"), join(absoluteRoot, "adr")];
  const adrDir = candidates.find((p) => existsSync(p) && statSync(p).isDirectory());
  if (!adrDir) return [];
  const entries = readdirSync(adrDir, { withFileTypes: true });
  const out: AdrFile[] = [];
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith(".md")) continue;
    const abs = join(adrDir, e.name);
    const match = ADR_FILE_RE.exec(e.name);
    out.push({
      source: sourceId,
      filename: e.name,
      absolutePath: abs,
      modified: statSync(abs).mtimeMs,
      adrNumber: match ? parseInt(match[1], 10) : null,
      slug: match ? match[2] : e.name.replace(/\.md$/i, ""),
      relativeToProjectsDir: relativeToProjects(abs, projectsDir),
    });
  }
  out.sort((a, b) => (a.adrNumber ?? 9999) - (b.adrNumber ?? 9999) || a.filename.localeCompare(b.filename));
  return out;
}

/** List `*.md` files in a single directory, newest first. */
function listPlanFilesInDir(absoluteRoot: string, sourceId: string, projectsDir: string): PlanFile[] {
  if (!existsSync(absoluteRoot) || !statSync(absoluteRoot).isDirectory()) return [];
  const out: PlanFile[] = [];
  for (const e of readdirSync(absoluteRoot, { withFileTypes: true })) {
    if (!e.isFile() || !e.name.endsWith(".md")) continue;
    const abs = join(absoluteRoot, e.name);
    out.push({
      source: sourceId,
      filename: e.name,
      absolutePath: abs,
      modified: statSync(abs).mtimeMs,
      relativeToProjectsDir: relativeToProjects(abs, projectsDir),
    });
  }
  out.sort((a, b) => b.modified - a.modified);
  return out;
}

/**
 * The ordered legacy (flat) plan sources for a project: the project's own plans/
 * directory and its archived/ subdirectory. Kept readable during migration to OpenSpec;
 * the previous `.kilo`/`~/.claude/plans` roots have been dropped.
 */
function plansSources(
  projectDir: string,
  name: string,
): { id: string; label: string; absoluteRoot: string }[] {
  return [
    { id: "project", label: name, absoluteRoot: join(projectDir, "plans") },
    // Archived plans, moved here by /pavilio-archive-plan. Listed right after the
    // active project plans; the panel renders it as a default-collapsed group.
    { id: "project:archived", label: "Archived", absoluteRoot: join(projectDir, "plans", "archived") },
  ];
}

/** A resolved OpenSpec source: the project's own store plus each configured linked repo. */
interface OpenSpecSourceDesc {
  id: string;
  label: string;
  mode: "native" | "store";
  openspecDir: string;
  /**
   * The configured repository the tree belongs to (the linked repo for native mode, the
   * project for a store); a symlink below it must not lead out of it.
   */
  boundary: string;
  /**
   * True when the source comes from an explicit `openspec` entry in repos.json.
   * The project-local store is implicit, so its absence is normal — a configured
   * root that does not exist is a typo worth surfacing.
   */
  configured: boolean;
  /**
   * Set on a worktree source: a linked git worktree of a native repo. It lists
   * only the active changes in `changeIds` (those differing from the main
   * checkout); its archive and living specs are never surfaced.
   */
  worktree?: { path: string; branch: string | null; changeIds: Set<string> };
}

/** A repos.json `openspec` config that could not be resolved into a source. */
interface InvalidOpenSpecSourceDesc {
  id: string;
  label: string;
  /** The `root` exactly as written in repos.json; null when it wasn't a string. */
  configuredRoot: string | null;
  message: string;
}

/** The `root` a repos.json entry asked for, before resolution. */
function configuredRootOf(entry: unknown): string | null {
  const raw = (entry as { openspec?: { root?: unknown } })?.openspec?.root;
  return typeof raw === "string" ? raw : null;
}

/**
 * The OpenSpec roots a project surfaces: its own project-local store
 * (`plans/openspec/`) plus one per linked repo whose repos.json entry carries an
 * `openspec` config (resolved to a native `<repo>/openspec` or a store
 * `plans/<repo>/openspec`). Repos without an `openspec` key contribute nothing.
 *
 * A malformed or boundary-escaping config never becomes a source — it is
 * returned under `invalid` instead, so callers that read the filesystem stay on
 * validated roots while the Plans tab can still show the user their typo.
 *
 * Native repos also contribute one worktree source per linked git worktree that
 * carries at least one active change differing from the main checkout. Pass
 * `worktrees: false` where only the main checkouts matter (living specs), which
 * also skips the `git worktree list` call.
 */
function openSpecSources(
  projectDir: string,
  { worktrees = true }: { worktrees?: boolean } = {},
): {
  sources: OpenSpecSourceDesc[];
  invalid: InvalidOpenSpecSourceDesc[];
} {
  const invalid: InvalidOpenSpecSourceDesc[] = [];
  const out: OpenSpecSourceDesc[] = [
    {
      id: "openspec:project",
      label: `${basename(projectDir)} (OpenSpec)`,
      mode: "store",
      openspecDir: join(projectDir, "plans", "openspec"),
      boundary: projectDir,
      configured: false,
    },
  ];
  for (const r of readReposJson(projectDir)) {
    // Everything derived from the raw repos.json entry is computed inside the
    // try: readReposJson() does not validate entries, so even resolving `path`
    // can throw (e.g. a non-string path) and must land on the invalid list
    // instead of failing the whole project.
    let resolved: {
      repoPath: string;
      config: ReturnType<typeof parseOpenSpecConfig>;
      mode: "native" | "store";
      openspecDir: string;
    };
    try {
      const repoPath = resolve(expandHome(r.path));
      const config = parseOpenSpecConfig(r);
      const resolution = resolveOpenSpecRoot({
        projectPath: projectDir,
        repo: { name: r.name, path: repoPath },
        config,
      });
      if (resolution.mode === "unconfigured") continue;
      resolved = { repoPath, config, mode: resolution.mode, openspecDir: resolution.openspecDir };
    } catch (err) {
      // Malformed entry / unknown mode / root escaping its boundary → not a
      // valid source, so it is never read from. Reported (not silently skipped)
      // so a typo'd `openspec.root` doesn't disappear a repo's specs with zero
      // signal.
      const message = (err as Error).message;
      console.warn(`[openSpecSources] ${basename(projectDir)}: skipping repo ${r.name}:`, message);
      invalid.push({
        id: `openspec:repo:${r.name}`,
        label: `${r.name} (OpenSpec)`,
        configuredRoot: configuredRootOf(r),
        message,
      });
      continue;
    }
    const { repoPath, config, mode, openspecDir } = resolved;
    out.push({
      id: `openspec:repo:${r.name}`,
      label: `${r.name} (OpenSpec)`,
      mode,
      openspecDir,
      boundary: mode === "native" ? repoPath : projectDir,
      configured: true,
    });
    if (worktrees && mode === "native") {
      out.push(...worktreeSources(projectDir, r.name, repoPath, config, openspecDir));
    }
  }
  return { sources: out, invalid };
}

/**
 * Worktree sources of one native repo: each linked worktree whose active changes
 * differ from the main checkout's `mainOpenspecDir`. The worktree's tree is
 * resolved with the same `root` rule as the main checkout. Never throws — git
 * failures already degrade to no worktrees inside `listRepoWorktrees`.
 */
function worktreeSources(
  projectDir: string,
  name: string,
  repoPath: string,
  config: ReturnType<typeof parseOpenSpecConfig>,
  mainOpenspecDir: string,
): OpenSpecSourceDesc[] {
  const out: OpenSpecSourceDesc[] = [];
  for (const wt of listRepoWorktrees(repoPath)) {
    let openspecDir: string;
    try {
      const resolution = resolveOpenSpecRoot({ projectPath: projectDir, repo: { name, path: wt.path }, config });
      if (resolution.mode !== "native") continue;
      openspecDir = resolution.openspecDir;
    } catch {
      // The same root already resolved for the main checkout; a worktree-only
      // failure is not worth an error row.
      continue;
    }
    const changeIds = diffActiveChanges(openspecDir, mainOpenspecDir);
    if (changeIds.size === 0) continue;
    out.push({
      id: `openspec:repo:${name}@${wt.path}`,
      label: `${name} @ ${wt.branch ?? wt.head.slice(0, 7)} (OpenSpec)`,
      mode: "native",
      openspecDir,
      boundary: wt.path,
      configured: true,
      worktree: { path: wt.path, branch: wt.branch, changeIds },
    });
  }
  return out;
}

interface PlanArtifact {
  /** proposal | design | tasks | spec (spec = a change's delta spec for a capability). */
  kind: "proposal" | "design" | "tasks" | "spec";
  /** Capability name for delta specs; null for proposal/design/tasks. */
  capability: string | null;
  filename: string;
  absolutePath: string;
  modified: number;
  relativeToProjectsDir: string | null;
}
interface ChangeRecord {
  /** Stable change identifier — the change directory name (shared across sources). */
  changeId: string;
  /** The owning source id, for UI grouping. */
  source: string;
  /** active = under changes/; archived = under changes/archive/. */
  status: "active" | "archived";
  /** YYYY-MM-DD prefix of an archived change dir, when present; null otherwise. */
  archiveDate: string | null;
  artifacts: PlanArtifact[];
}
interface OpenSpecSource {
  id: string;
  label: string;
  kind: "openspec";
  mode: "native" | "store";
  openspecDir: string;
  changes: ChangeRecord[];
  /**
   * Set when repos.json configures this source but `openspecDir` does not exist.
   * An empty configured tree is normal (nothing written yet) and stays hidden; a
   * missing one is almost always a wrong `openspec.root`, so it is surfaced
   * rather than rendered as "no changes".
   */
  missing?: true;
}
/**
 * A repos.json `openspec` config the server refused to resolve (unknown mode, or
 * a root escaping its repository/project). Carries no path to read — only what
 * was configured and why it was rejected.
 */
interface InvalidOpenSpecSource {
  id: string;
  label: string;
  kind: "openspec-error";
  configuredRoot: string | null;
  message: string;
}
/** A living capability spec under `<openspec>/specs/<capability>/spec.md`. */
interface LivingSpecFile {
  source: string;
  capability: string;
  filename: string;
  absolutePath: string;
  modified: number;
  relativeToProjectsDir: string | null;
}

/** Read the known Markdown artifacts of one change directory. */
function readChangeArtifacts(changeDir: string, projectsDir: string): PlanArtifact[] {
  const out: PlanArtifact[] = [];
  for (const kind of ["proposal", "design", "tasks"] as const) {
    const abs = join(changeDir, `${kind}.md`);
    if (existsSync(abs) && statSync(abs).isFile()) {
      out.push({
        kind,
        capability: null,
        filename: `${kind}.md`,
        absolutePath: abs,
        modified: statSync(abs).mtimeMs,
        relativeToProjectsDir: relativeToProjects(abs, projectsDir),
      });
    }
  }
  // Delta specs: changes/<id>/specs/<capability>/spec.md
  const specsDir = join(changeDir, "specs");
  if (existsSync(specsDir) && statSync(specsDir).isDirectory()) {
    for (const cap of readdirSync(specsDir, { withFileTypes: true })) {
      if (!cap.isDirectory()) continue;
      const abs = join(specsDir, cap.name, "spec.md");
      if (existsSync(abs) && statSync(abs).isFile()) {
        out.push({
          kind: "spec",
          capability: cap.name,
          filename: "spec.md",
          absolutePath: abs,
          modified: statSync(abs).mtimeMs,
          relativeToProjectsDir: relativeToProjects(abs, projectsDir),
        });
      }
    }
  }
  return out;
}

const ARCHIVE_DATE_RE = /^(\d{4}-\d{2}-\d{2})-.+$/;

/**
 * Discover active and archived change records under one `openspec/` tree. With
 * `onlyActive` (a worktree source) only those active change ids are listed and
 * the archive is skipped.
 */
function listOpenSpecChanges(
  openspecDir: string,
  sourceId: string,
  projectsDir: string,
  onlyActive?: Set<string>,
): ChangeRecord[] {
  const changesDir = join(openspecDir, "changes");
  if (!existsSync(changesDir) || !statSync(changesDir).isDirectory()) return [];
  const out: ChangeRecord[] = [];
  for (const e of readdirSync(changesDir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name === "archive") continue;
    if (onlyActive && !onlyActive.has(e.name)) continue;
    const artifacts = readChangeArtifacts(join(changesDir, e.name), projectsDir);
    if (artifacts.length === 0) continue;
    out.push({ changeId: e.name, source: sourceId, status: "active", archiveDate: null, artifacts });
  }
  const archiveDir = join(changesDir, "archive");
  if (!onlyActive && existsSync(archiveDir) && statSync(archiveDir).isDirectory()) {
    for (const e of readdirSync(archiveDir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const artifacts = readChangeArtifacts(join(archiveDir, e.name), projectsDir);
      if (artifacts.length === 0) continue;
      const m = ARCHIVE_DATE_RE.exec(e.name);
      out.push({
        changeId: e.name,
        source: sourceId,
        status: "archived",
        archiveDate: m ? m[1] : null,
        artifacts,
      });
    }
  }
  out.sort((a, b) => a.changeId.localeCompare(b.changeId));
  return out;
}

/** Discover living capability specs under `<openspec>/specs/<capability>/spec.md`. */
function listOpenSpecLivingSpecs(openspecDir: string, sourceId: string, projectsDir: string): LivingSpecFile[] {
  const specsDir = join(openspecDir, "specs");
  if (!existsSync(specsDir) || !statSync(specsDir).isDirectory()) return [];
  const out: LivingSpecFile[] = [];
  for (const cap of readdirSync(specsDir, { withFileTypes: true })) {
    if (!cap.isDirectory()) continue;
    const abs = join(specsDir, cap.name, "spec.md");
    if (existsSync(abs) && statSync(abs).isFile()) {
      out.push({
        source: sourceId,
        capability: cap.name,
        filename: "spec.md",
        absolutePath: abs,
        modified: statSync(abs).mtimeMs,
        relativeToProjectsDir: relativeToProjects(abs, projectsDir),
      });
    }
  }
  out.sort((a, b) => a.capability.localeCompare(b.capability));
  return out;
}

/**
 * Directories a project may surface plan files from: the legacy flat `plans/` tree
 * (also covering `plans/archived/` and the project-local `plans/openspec/` store,
 * which nest under it) plus each configured OpenSpec root (native repo trees live
 * outside `plans/`), including surfaced worktree sources of native repos.
 * Unconfigured repos and unregistered worktrees contribute nothing, so an
 * `openspec/`-shaped path under them is rejected as traversal.
 *
 * NOTE: `isPlanPathAllowed` uses a depth-agnostic `isPathUnder` check, so nested
 * artifacts (archived plans, `openspec/changes/<id>/...`) are admitted without listing
 * every subdirectory here.
 */
export function buildPlansAllowlist(projectDir: string, _projectsDir?: string): string[] {
  return [join(projectDir, "plans"), ...openSpecSources(projectDir).sources.map((s) => s.openspecDir)];
}

/** A path is allowed if it is a `.md` file living strictly under one allowlisted plans dir. */
export function isPlanPathAllowed(absolutePath: string, allowedDirs: string[]): boolean {
  if (absolutePath.includes("\0")) return false;
  if (!/\.md$/i.test(basename(absolutePath))) return false;
  return allowedDirs.some((dir) => isPathUnder(absolutePath, dir) && absolutePath !== dir);
}

/**
 * Compute the allowlist of absolute roots a project may surface context/ADR files from.
 * Used by /context/read to validate paths.
 */
export function buildContextAllowlist(projectDir: string): string[] {
  const repos = readReposJson(projectDir);
  return [projectDir, ...repos.map((r) => resolve(expandHome(r.path)))];
}

/**
 * A path is allowed if (a) it lives under one of the allowlisted roots and
 * (b) it's a well-known context/ADR file shape, OR it is a living OpenSpec
 * capability spec (`<openspecDir>/specs/<capability>/spec.md`) under one of the
 * configured `openspecDirs`. OpenSpec living specs are gated only on the
 * configured roots, so an `openspec/`-shaped path under an unconfigured repo is
 * rejected even though the repo may appear in `allowlist` for its CONTEXT/ADRs.
 */
export function isContextPathAllowed(
  absolutePath: string,
  allowlist: string[],
  openspecRoots: { openspecDir: string; boundary: string }[] = [],
): boolean {
  if (absolutePath.includes("\0")) return false;
  // OpenSpec living spec: <openspecDir>/specs/<capability>/spec.md (exact depth).
  if (basename(absolutePath) === "spec.md") {
    for (const { openspecDir, boundary } of openspecRoots) {
      const specsRoot = join(openspecDir, "specs");
      if (isPathUnder(absolutePath, specsRoot) && dirname(dirname(absolutePath)) === specsRoot) {
        // The depth/prefix check above is pure string math — a symlinked
        // openspec/specs/capability dir or spec.md would otherwise sail through
        // it and resolve outside the repo on read. Reject when the path exists
        // and a symlink sits below the configured repo root. Symlinks above it
        // (macOS /var -> /private/var, a symlinked home or repos dir) are
        // resolved on both sides.
        if (existsSync(absolutePath)) {
          try {
            const expected = join(realpathSync(boundary), relative(boundary, absolutePath));
            if (realpathSync(absolutePath) !== expected) continue;
          } catch {
            continue;
          }
        }
        return true;
      }
    }
  }
  const containingRoot = allowlist.find((root) => isPathUnder(absolutePath, root));
  if (!containingRoot) return false;
  const name = basename(absolutePath);
  if (name === "CONTEXT.md" || name === "CONTEXT-MAP.md") return true;
  if (!/\.md$/i.test(name)) return false;
  // ADR files must live under <root>/adr/ or <root>/docs/adr/
  const adrRoots = [join(containingRoot, "adr"), join(containingRoot, "docs", "adr")];
  if (adrRoots.some((r) => isPathUnder(absolutePath, r) && absolutePath !== r)) return true;
  // Living specs: direct children of <root>/specs/ only — mirrors the top-level-only listing,
  // so nothing is readable that the sidebar can't surface.
  return dirname(absolutePath) === join(containingRoot, "specs");
}

// Literal path, registered ahead of every `/:name/...` pattern so it can never be
// read as a project named "default-terminal-users".
router.get("/default-terminal-users", (_req, res) => {
  const names = discoverProjects().map((p) => p.name);
  const users = getAllDefaultUsers(names);
  res.json({ users });
});

// Live project first, then `archived/<name>` — the project view's fallback when the name is
// missing from the live list. Registered after the literal `/default-terminal-users`.
router.get("/:name", (req, res) => {
  const project = findProject(req.params.name);
  if (!project) return res.status(404).json({ error: "Project not found" });
  res.json(project);
});

router.put("/:name/default-terminal-user", (req, res) => {
  // Existence comes from discovery — same source `GET /` uses —
  // so a traversal-shaped name is rejected here instead of reaching the store.
  if (!discoverProjects().some((p) => p.name === req.params.name)) {
    return res.status(404).json({ error: "Project not found" });
  }
  const username = typeof req.body?.username === "string" ? req.body.username : "";
  if (!listOsUsers().some((u) => u.username === username)) {
    return res.status(400).json({ error: "Unknown OS user" });
  }
  try {
    setDefaultUser(req.params.name, username);
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  }
  res.json({ ok: true });
});

router.get("/:name/context", (req, res) => {
  const { projectsDir } = getConfig();
  const projectDir = projectDirFor(projectsDir, req.params.name);
  if (!projectDir) return res.status(404).json({ error: "Project not found" });

  const repos = readReposJson(projectDir);
  const sources: ContextSource[] = [
    { id: "project", label: req.params.name, absoluteRoot: projectDir },
    ...repos.map((r) => ({ id: `repo:${r.name}`, label: r.name, absoluteRoot: resolve(expandHome(r.path)) })),
  ];

  const contexts: ContextFile[] = [];
  const adrs: AdrFile[] = [];
  const specs: SpecFile[] = [];
  for (const s of sources) {
    if (!existsSync(s.absoluteRoot)) continue;
    contexts.push(...listContextFilesInRoot(s.absoluteRoot, s.id, projectsDir));
    adrs.push(...listAdrFilesInRoot(s.absoluteRoot, s.id, projectsDir));
    specs.push(...listSpecFilesInRoot(s.absoluteRoot, s.id, projectsDir));
  }

  // Living OpenSpec capability specs, grouped by source (project store + linked repos).
  // Main checkouts only: a worktree's living specs are never surfaced.
  const openspecSpecs: LivingSpecFile[] = [];
  const openspecSources: ContextSource[] = [];
  for (const os of openSpecSources(projectDir, { worktrees: false }).sources) {
    const living = listOpenSpecLivingSpecs(os.openspecDir, os.id, projectsDir);
    if (living.length === 0) continue;
    openspecSources.push({ id: os.id, label: os.label, absoluteRoot: os.openspecDir });
    openspecSpecs.push(...living);
  }

  res.json({
    project: req.params.name,
    sources: [...sources, ...openspecSources],
    contexts,
    adrs,
    specs,
    openspecSpecs,
  });
});

router.get("/:name/context/read", (req, res) => {
  const { projectsDir } = getConfig();
  const projectDir = projectDirFor(projectsDir, req.params.name);
  if (!projectDir) return res.status(404).json({ error: "Project not found" });
  const pathParam = typeof req.query.path === "string" ? req.query.path : "";
  if (!pathParam) return res.status(400).json({ error: "Missing 'path' query parameter" });

  const absPath = resolve(pathParam);
  const allowlist = buildContextAllowlist(projectDir);
  // Main checkouts only, mirroring the /context listing: worktree living specs stay unreadable.
  const openspecRoots = openSpecSources(projectDir, { worktrees: false }).sources;
  if (!isContextPathAllowed(absPath, allowlist, openspecRoots)) {
    return res.status(403).json({ error: "Path not in this project's context allowlist" });
  }
  if (!existsSync(absPath) || !statSync(absPath).isFile()) {
    return res.status(404).json({ error: "File not found" });
  }
  const content = readFileSync(absPath, "utf-8");
  res.json({ absolutePath: absPath, content });
});

router.get("/:name/plans-tree", (req, res) => {
  const { projectsDir } = getConfig();
  const projectDir = projectDirFor(projectsDir, req.params.name);
  if (!projectDir) return res.status(404).json({ error: "Project not found" });

  // OpenSpec sources are collected first: whether any of them actually
  // contributed a change decides if the (often permanently empty) legacy flat
  // node is worth a row. Wire order stays legacy-then-openspec below.
  const openspecSources: (OpenSpecSource | InvalidOpenSpecSource)[] = [];
  // Only a real, listed change counts — a `missing: true` source or a rejected
  // config surfaces for visibility but contributes nothing.
  let contributedChanges = 0;
  const openspec = openSpecSources(projectDir);
  // Rejected configs first — an invisible typo is the whole reason they surface.
  for (const bad of openspec.invalid) {
    openspecSources.push({
      id: bad.id,
      label: bad.label,
      kind: "openspec-error",
      configuredRoot: bad.configuredRoot,
      message: bad.message,
    });
  }
  for (const os of openspec.sources) {
    const base = {
      id: os.id,
      label: os.label,
      kind: "openspec" as const,
      mode: os.mode,
      openspecDir: os.openspecDir,
    };
    // A configured root that isn't there: surface it, don't let a typo look like
    // an empty backend.
    if (os.configured && !existsSync(os.openspecDir)) {
      openspecSources.push({ ...base, changes: [], missing: true });
      continue;
    }
    const changes = listOpenSpecChanges(os.openspecDir, os.id, projectsDir, os.worktree?.changeIds);
    if (changes.length === 0) continue;
    contributedChanges += changes.length;
    openspecSources.push({ ...base, changes });
  }

  const legacySources: PlanSource[] = [];
  for (const c of plansSources(projectDir, req.params.name)) {
    const files = listPlanFilesInDir(c.absoluteRoot, c.id, projectsDir);
    // The flat project node is kept when empty only as a fallback — once
    // OpenSpec carries the plans it is pure noise.
    if (files.length === 0 && (c.id !== "project" || contributedChanges > 0)) continue;
    legacySources.push({ id: c.id, label: c.label, absoluteRoot: c.absoluteRoot, files });
  }

  const sources: (PlanSource | OpenSpecSource | InvalidOpenSpecSource)[] = [
    ...legacySources,
    ...openspecSources,
  ];

  res.json({ project: req.params.name, sources });
});

router.get("/:name/plans/read", (req, res) => {
  const { projectsDir } = getConfig();
  const projectDir = projectDirFor(projectsDir, req.params.name);
  if (!projectDir) return res.status(404).json({ error: "Project not found" });
  const pathParam = typeof req.query.path === "string" ? req.query.path : "";
  if (!pathParam) return res.status(400).json({ error: "Missing 'path' query parameter" });

  const absPath = resolve(pathParam);
  const allowlist = buildPlansAllowlist(projectDir, projectsDir);
  if (!isPlanPathAllowed(absPath, allowlist)) {
    return res.status(403).json({ error: "Path not in this project's plans allowlist" });
  }
  if (!existsSync(absPath)) {
    return res.status(404).json({ error: "File not found" });
  }
  // lstat (no symlink follow): a symlink inside an allowed dir could point outside it (TOCTOU).
  const stats = lstatSync(absPath);
  if (stats.isSymbolicLink()) {
    return res.status(403).json({ error: "Symbolic links are not allowed" });
  }
  if (!stats.isFile()) {
    return res.status(404).json({ error: "File not found" });
  }
  const content = readFileSync(absPath, "utf-8");
  res.json({ absolutePath: absPath, content });
});

// Wiki tab payload: the section tree with per-page chips, backlinks and source pages. All paths
// in the response are project-relative with `.md` (`wiki/concepts/x.md`).
router.get("/:name/wiki", (req, res) => {
  const { projectsDir } = getConfig();
  const projectDir = resolve(projectsDir, req.params.name);
  if (!isPathUnder(projectDir, projectsDir) || dirname(projectDir) !== resolve(projectsDir)) {
    return res.status(404).json({ error: "Project not found" });
  }
  // Falls back to `archived/<name>`; page paths stay project-relative either way.
  const found = resolveProjectRoot(projectsDir, req.params.name);
  const root = found?.root ?? projectsDir;
  if (!resolvesInsideProjectsDir(projectsDir, join(root, req.params.name))) {
    return res.status(404).json({ error: "Project not found" });
  }
  const wikiDir = join(root, req.params.name, "wiki");
  if (!existsSync(wikiDir) || !statSync(wikiDir).isDirectory()) {
    return res.status(404).json({ error: "Project has no wiki" });
  }
  res.json(buildWikiTree(root, req.params.name));
});

/** PROJECT.md of a live (non-archived) discovered project, or null. */
function liveCard(name: string): string | null {
  if (!discoverProjects().some((p) => p.name === name)) return null;
  const card = join(getConfig().projectsDir, name, "PROJECT.md");
  return existsSync(card) ? card : null;
}

/**
 * Write each `[file, newText]`, then commit exactly those files. On any failure every
 * file is restored to its original text and the error is rethrown.
 */
function writeAndCommit(edits: [string, string][], message: string): void {
  const originals = edits.map(([f]) => [f, readFileSync(f, "utf-8")] as const);
  try {
    for (const [f, text] of edits) writeFileSync(f, text);
    commitPaths(getConfig().projectsDir, edits.map(([f]) => f), message);
  } catch (err) {
    for (const [f, text] of originals) {
      try {
        writeFileSync(f, text);
      } catch {
        // best effort; the original error is what the caller reports
      }
    }
    throw err;
  }
}

// undefined = invalid: not a string/null, contains a line break, or longer than 64 chars.
const groupName = parseGroupName;

// Literal path; a project can never be named "groups" + "/rename" as `/:name` takes one segment.
router.post("/groups/rename", (req, res) => {
  const from = groupName(req.body?.from);
  const to = groupName(req.body?.to);
  if (!from || !to)
    return res.status(400).json({ error: "from and to must be non-empty single-line strings of at most 64 chars" });
  const { projectsDir } = getConfig();
  const members: string[] = [];
  const groups = new Set<string>();
  for (const p of discoverProjects()) {
    const card = join(projectsDir, p.name, "PROJECT.md");
    if (!existsSync(card)) continue;
    const g = readGroup(splitFrontmatter(readFileSync(card, "utf-8")).data);
    if (!g) continue;
    groups.add(g);
    if (g === from) members.push(p.name);
  }
  if (members.length === 0) return res.status(404).json({ error: "Group not found" });
  if (to !== from && groups.has(to)) return res.status(409).json({ error: `Group ${to} already exists` });
  if (to === from) return res.json({ renamed: [] });
  const edits = members.map((name): [string, string] => {
    const card = join(projectsDir, name, "PROJECT.md");
    return [card, rewriteGroup(readFileSync(card, "utf-8"), to)];
  });
  try {
    writeAndCommit(edits, `panel: rename group ${from} → ${to}`);
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  }
  res.json({ renamed: members });
});

router.put("/:name/group", (req, res) => {
  const group = groupName(req.body?.group);
  if (group === undefined) return res.status(400).json({ error: "group must be null or a single-line string of at most 64 chars" });
  const card = liveCard(req.params.name);
  if (!card) return res.status(404).json({ error: "Project not found" });
  // A knowledge wiki's group is what makes it the global (`knowledge`) or one group's harvest
  // target; regrouping it would leave a target missing or doubled.
  if (projectKind(getConfig().projectsDir, req.params.name) === "knowledge") {
    return res.status(409).json({ error: "A knowledge wiki keeps its group: it is a harvest target" });
  }
  const text = readFileSync(card, "utf-8");
  const next = rewriteGroup(text, group);
  if (next !== text) {
    try {
      writeAndCommit([[card, next]], `panel: group ${req.params.name} → ${group ?? "none"}`);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  }
  res.json({ group });
});

router.get("/", (_req, res) => {
  const projects = discoverProjects();
  res.json(projects);
});

// Create from the panel: the same skeleton `scripts/project new` writes, scaffolded in-process.
// `knowledge` is not offered — the workspace has exactly one, made by the CLI.
router.post("/", (req, res) => {
  const { title, kind, topic } = (req.body ?? {}) as { title?: unknown; kind?: unknown; topic?: unknown };
  if (typeof title !== "string") return res.status(400).json({ error: "title must be a string" });
  if (kind !== "project" && kind !== "research") {
    return res.status(400).json({ error: 'kind must be "project" or "research"' });
  }
  if (topic !== undefined && typeof topic !== "string") return res.status(400).json({ error: "topic must be a string" });
  const name = slugifyProjectTitle(title);
  if (!isValidProjectSlug(name)) return res.status(400).json({ error: `no valid project name from title ${JSON.stringify(title)}` });
  if (kind === "research" && !topic?.trim()) return res.status(400).json({ error: "a topic is required for research projects" });

  const { projectsDir } = getConfig();
  // Any existing folder is taken, card or not: unlike the CLI, the panel never fills in a notes dir.
  const found = resolveProjectRoot(projectsDir, name);
  if (found?.archived) return res.status(409).json({ reason: "archived", name });
  if (found || existsSync(join(projectsDir, name))) return res.status(409).json({ reason: "exists", name });

  // existsSync follows links: a dangling symlink here is not ours to clean up after a throw.
  const hadEntry = (() => {
    try {
      lstatSync(join(projectsDir, name));
      return true;
    } catch {
      return false;
    }
  })();
  try {
    const result = scaffoldProject({ projectsDir, name, kind, topic: topic?.trim() || undefined, today: localISODate() });
    if (!result.ok) return res.status(409).json({ reason: result.reason, name });
  } catch (err) {
    // The folder did not exist before this request, so whatever is there now is a partial
    // scaffold; left behind it would turn every retry into 409 `exists`. The registry row is the
    // scaffold's last write, so a throw means it was never added and needs no revert.
    try {
      if (!hadEntry) rmSync(join(projectsDir, name), { recursive: true, force: true });
    } catch {
      // best effort: the 500 below still reports the original failure
    }
    return res.status(500).json({ error: (err as Error).message });
  }
  res.status(201).json({ name });
});

export default router;
