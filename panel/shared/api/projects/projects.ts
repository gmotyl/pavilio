import { z } from "zod";
import { parseGroupName } from "../../projects/group-name";
import type { ProjectKind } from "../../projects/kind";
import { isValidProjectSlug, slugifyProjectTitle } from "../../projects/slug";
import type { WikiTree } from "../../wiki/tree-types";

/**
 * API contract for the `/api/projects/…` endpoints served by `server/routes/projects.ts`.
 * The family's other routers have their own module next to this one (`mockups`, `mark`, `qa`,
 * `scripts`).
 *
 * Request schemas carry the checks the handlers used to write by hand, with the same messages:
 * the server answers `400 { error: <first issue> }`, so the first failing check (in shape order,
 * then refinement order) is the message a client sees. Responses are plain interfaces; the
 * browser never runs these schemas.
 */

// --- Request bodies ---

const TITLE = "title must be a string";
const TOPIC = "topic must be a string";

/** POST / — create a project from a free-text title. `knowledge` is CLI-only. */
export const CreateProjectRequest = z
  .object(
    {
      title: z.string({ error: TITLE }),
      kind: z.enum(["project", "research"], { error: 'kind must be "project" or "research"' }),
      topic: z.string({ error: TOPIC }).optional(),
    },
    { error: TITLE },
  )
  .superRefine((body, ctx) => {
    if (!isValidProjectSlug(slugifyProjectTitle(body.title))) {
      ctx.addIssue({ code: "custom", message: `no valid project name from title ${JSON.stringify(body.title)}` });
    } else if (body.kind === "research" && !body.topic?.trim()) {
      ctx.addIssue({ code: "custom", message: "a topic is required for research projects" });
    }
  });
export type CreateProjectRequest = z.infer<typeof CreateProjectRequest>;

const UNKNOWN_USER = "Unknown OS user";
/** PUT /:name/default-terminal-user — any string parses; the handler checks it names an OS user. */
export const DefaultTerminalUserRequest = z.object(
  { username: z.string({ error: UNKNOWN_USER }) },
  { error: UNKNOWN_USER },
);
export type DefaultTerminalUserRequest = z.infer<typeof DefaultTerminalUserRequest>;

/** A group name, normalised by `parseGroupName` (trimmed; empty → null). */
const groupName = (message: string) =>
  z
    .string({ error: message })
    .nullable()
    .transform((v, ctx) => {
      const g = parseGroupName(v);
      if (g === undefined) {
        ctx.addIssue({ code: "custom", message });
        return z.NEVER;
      }
      return g;
    });

const GROUP = "group must be null or a single-line string of at most 64 chars";
/** PUT /:name/group — null (or a blank string) ungroups the project. */
export const SetGroupRequest = z.object({ group: groupName(GROUP) }, { error: GROUP });
export type SetGroupRequest = z.infer<typeof SetGroupRequest>;

const RENAME = "from and to must be non-empty single-line strings of at most 64 chars";
const renameName = () =>
  groupName(RENAME).transform((g, ctx) => {
    if (g === null) {
      ctx.addIssue({ code: "custom", message: RENAME });
      return z.NEVER;
    }
    return g;
  });
/** POST /groups/rename — both names must be non-empty once trimmed. */
export const RenameGroupRequest = z.object({ from: renameName(), to: renameName() }, { error: RENAME });
export type RenameGroupRequest = z.infer<typeof RenameGroupRequest>;

// --- Responses ---

/** Every plain error answer of the family. */
export interface ProjectsErrorResponse {
  error: string;
}

export interface RepoEntry {
  name: string;
  /** Exactly as written in repos.json. */
  path: string;
  /** The `~`-expanded path is a directory on this machine (re-derived on every read). */
  present: boolean;
  /** repos.json names a remote, so the panel can clone it; the URL never leaves the server. */
  cloneable?: boolean;
  openspec?: { mode: "native" | "store"; root?: string };
  forge?: "github" | "gitlab";
  /**
   * repos.json `githubUser`: omitted when absent; a lowercase GitHub login when valid;
   * `{ invalid: true }` when present but not a valid login (that path's GitHub PR routes must reject).
   */
  githubUser?: string | { invalid: true };
}

export interface Project {
  name: string;
  path: string;
  hasIndex: boolean;
  hasNotes: boolean;
  hasProgress: boolean;
  hasPlans: boolean;
  /** `<project>/wiki/` is a directory — gates the wiki tab. */
  hasWiki: boolean;
  latestProgressDate: string | null;
  /** `kind` from PROJECT.md frontmatter, default `project`. */
  kind: ProjectKind;
  /** `group` from PROJECT.md frontmatter, trimmed; null when absent. */
  group: string | null;
  /** YYYY-MM-DD — later of newest progress file and newest wiki log entry. */
  lastActivity: string | null;
  repos: RepoEntry[];
}

/** GET / */
export type ProjectsListResponse = Project[];

/** GET /:name — a live project, or an archived one with its date. */
export type ProjectDetailResponse = Project & { archived: boolean; archivedAt?: string };

/** POST / — 201. */
export interface CreateProjectResponse {
  name: string;
}

/** POST / — 409: the name is taken by a live project or an archived one. */
export interface CreateProjectConflict {
  reason: "exists" | "archived";
  name: string;
}

/** GET /default-terminal-users — project name → OS username. */
export interface DefaultTerminalUsersResponse {
  users: Record<string, string>;
}

/** PUT /:name/default-terminal-user */
export interface DefaultTerminalUserResponse {
  ok: true;
}

/** POST /groups/rename — the projects moved (empty when `from === to`). */
export interface RenameGroupResponse {
  renamed: string[];
}

/** PUT /:name/group */
export interface SetGroupResponse {
  group: string | null;
}

/** GET /:name/wiki */
export type WikiResponse = WikiTree;

/** GET /:name/context/read and /:name/plans/read */
export interface FileReadResponse {
  absolutePath: string;
  content: string;
}

export interface ContextSource {
  id: string;
  label: string;
  absoluteRoot: string;
}

export interface ContextFile {
  source: string;
  filename: string;
  absolutePath: string;
  modified: number;
  /** Forward-slash path relative to projectsDir when source is "project"; null otherwise. */
  relativeToProjectsDir: string | null;
}

export interface AdrFile extends ContextFile {
  adrNumber: number | null;
  slug: string;
}

/** Living spec (current behavior of a feature area) under <root>/specs/. */
export type SpecFile = ContextFile;

/** A living capability spec under `<openspec>/specs/<capability>/spec.md`. */
export interface LivingSpecFile extends ContextFile {
  capability: string;
}

/** GET /:name/context */
export interface ContextResponse {
  project: string;
  sources: ContextSource[];
  contexts: ContextFile[];
  adrs: AdrFile[];
  specs: SpecFile[];
  openspecSpecs: LivingSpecFile[];
}

/** A plan file; `relativeToProjectsDir` is set when the file lives under projectsDir. */
export type PlanFile = ContextFile;

export interface PlanSource extends ContextSource {
  files: PlanFile[];
}

export interface PlanArtifact {
  /** proposal | design | tasks | spec (spec = a change's delta spec for a capability). */
  kind: "proposal" | "design" | "tasks" | "spec";
  /** Capability name for delta specs; null for proposal/design/tasks. */
  capability: string | null;
  filename: string;
  absolutePath: string;
  modified: number;
  relativeToProjectsDir: string | null;
}

export interface ChangeRecord {
  /** Stable change identifier — the change directory name (shared across sources). */
  changeId: string;
  /** The owning source id, for UI grouping. */
  source: string;
  /** active = under changes/; archived = under changes/archive/. */
  status: "active" | "archived";
  /** YYYY-MM-DD prefix of an archived change dir, when present; null otherwise. */
  archiveDate: string | null;
  /** Trimmed `title` of the change's proposal.md frontmatter; null when absent, blank or unreadable. */
  title: string | null;
  artifacts: PlanArtifact[];
}

export interface OpenSpecSource {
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
export interface InvalidOpenSpecSource {
  id: string;
  label: string;
  kind: "openspec-error";
  configuredRoot: string | null;
  message: string;
}

/** GET /:name/plans-tree — legacy plan dirs first, then OpenSpec sources. */
export interface PlansTreeResponse {
  project: string;
  sources: (PlanSource | OpenSpecSource | InvalidOpenSpecSource)[];
  /**
   * Whether the tree reads a linked repository's OpenSpec root (a native-mode repo), listed or
   * not: the source is omitted while it holds no change, and the watcher never sees the repo, so
   * the panel re-reads the tree on a timer rather than wait for a change it cannot hear of.
   */
  readsLinkedRepos: boolean;
}
