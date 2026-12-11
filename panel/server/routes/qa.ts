import { Router, type Response } from "express";
import type { Stats } from "fs";
import { lstat, realpath, rm, stat } from "fs/promises";
import { join, resolve } from "path";
import { getConfig } from "../config.js";
import { rebuildIndex } from "../lib/file-index.js";
import { requireProject } from "./mockups.js";
import type { ProjectsErrorResponse } from "../../shared/api/projects/projects.js";
import type { QaDeleteResponse } from "../../shared/api/projects/qa.js";

/**
 * Delete one QA artifact of a project: a story or review file, or a whole run
 * folder. Nothing else under `qa/` (REVIEW_RULES.md, a run's own files, dot
 * files) can go through here, and only at its canonical path: symlinks (the
 * leaf or any parent dir) are never followed. Plain filesystem removal — no
 * git command runs; auto-sync picks the deletion up like any other change.
 */
const router = Router();

type Shape = { kind: "stories" | "reviews" | "runs"; name: string };

/**
 * One path segment that is a name: no separators, not `.`/`..`, not a dot file.
 * A `..` inside a name (`a..b.md`) is no traversal: it is no segment of its own.
 */
const SEGMENT = /^[^./\\][^/\\]*$/;

const notFound = (err: unknown) => (err as NodeJS.ErrnoException).code === "ENOENT";

/** The accepted shape of `parts`, or null for anything else. */
function parseShape(parts: string[]): Shape | null {
  if (parts.length !== 2) return null;
  const [kind, name] = parts;
  if (!SEGMENT.test(name)) return null;
  if (kind === "stories" || kind === "reviews") {
    return name.endsWith(".md") && name.length > 3 ? { kind, name } : null;
  }
  if (kind === "runs") return { kind, name };
  return null;
}

router.delete("/:project/qa/*path", requireProject, async (req, res: Response<QaDeleteResponse | ProjectsErrorResponse>) => {
  const raw = req.params.path as string | string[];
  const parts = Array.isArray(raw) ? raw : raw.split("/");
  const shape = parseShape(parts);
  if (!shape) return res.status(400).json({ error: "Not a deletable QA path" });

  const projectDir = resolve(getConfig().projectsDir, req.params.project as string);
  const target = join(projectDir, "qa", shape.kind, shape.name);

  let link: Stats;
  try {
    link = await lstat(target);
  } catch (err) {
    if (notFound(err)) return res.status(404).json({ error: "Not found" });
    console.error("[qa] delete failed:", err);
    return res.status(500).json({ error: "Could not delete" });
  }

  // Resolve every symlink on the way and require the real path to be exactly
  // `<real project>/qa/<kind>/<name>`. A symlinked `qa/`, `qa/<kind>/` (e.g.
  // reviews -> runs) or leaf — even one pointing elsewhere inside qa/ — fails
  // this, so only the artifact at its own canonical path is ever removed.
  let real: string;
  try {
    const expected = join(await realpath(projectDir), "qa", shape.kind, shape.name);
    real = await realpath(target);
    if (real !== expected) {
      return res.status(400).json({ error: "Not a deletable QA path" });
    }
  } catch (err) {
    // A dangling symlink: realpath cannot resolve it.
    if (notFound(err)) return res.status(404).json({ error: "Not found" });
    console.error("[qa] delete failed:", err);
    return res.status(500).json({ error: "Could not delete" });
  }
  // Belt and braces: a leaf symlink cannot resolve to its own path, but never
  // delete one regardless.
  if (link.isSymbolicLink()) {
    return res.status(400).json({ error: "Not a deletable QA path" });
  }
  const info = await stat(real);
  const ok = shape.kind === "runs" ? info.isDirectory() : info.isFile();
  if (!ok) return res.status(400).json({ error: "Not a deletable QA path" });

  try {
    await rm(real, { recursive: shape.kind === "runs" });
  } catch (err) {
    console.error("[qa] delete failed:", err);
    return res.status(500).json({ error: "Could not delete" });
  }
  // The client re-fetches the cached index right after this answers.
  try {
    rebuildIndex();
  } catch (err) {
    // delete already succeeded; watcher will rebuild shortly
    console.warn("[qa] rebuildIndex failed:", err);
  }
  res.status(204).end();
});

export default router;
