import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { getConfig } from "../../config.js";
import { resolveProjectRoot } from "../discovery.js";
import { validateProjectName } from "../projectName.js";

/** The mark image types, by file extension; a project's mark is one `mark.<ext>` in its folder. */
export const MARK_TYPES = {
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
} as const;
export type MarkExt = keyof typeof MARK_TYPES;
export const MARK_EXTS = Object.keys(MARK_TYPES) as MarkExt[];

/** The largest mark image taken by upload, and the largest the icon is drawn from. */
export const MARK_MAX_BYTES = 256 * 1024;

/**
 * The folder a project's mark is read from, live or archived, or the answer for a name that is
 * invalid, unknown or resolves outside the projects directory.
 */
export function markFolder(project: string): { dir: string } | { status: 400 | 404; error: string } {
  const invalid = validateProjectName(project);
  if (invalid) return { status: 400, error: invalid };
  const found = resolveProjectRoot(getConfig().projectsDir, project);
  return found ? { dir: join(found.root, project) } : { status: 404, error: "Project not found" };
}

/** The mark image in `dir`, or null. */
export async function findMarkFile(dir: string): Promise<{ path: string; ext: MarkExt } | null> {
  for (const ext of MARK_EXTS) {
    const path = join(dir, `mark${ext}`);
    // Regular files only: a symlinked mark could point anywhere.
    const stat = await lstat(path).catch(() => null);
    if (stat?.isFile()) return { path, ext };
  }
  return null;
}
