import { preferences } from "../../../src/preferences/declarations";
import { PROJECT_KIND_MARKS, derivedProjectColor } from "../../../src/features/projects/projectIdentity";
import { getConfig } from "../../config.js";
import { readIdentity } from "../project-identity.js";
import { projectKind } from "../projects/kind";

export interface ResolvedMark {
  /** `emoji:<glyph>` | `lucide:<registered name>` | `image:mark.<ext>`. */
  mark: string;
  /** `#rgb` or `#rrggbb`. */
  color: string;
}

/**
 * The mark and colour the panel's `ProjectMark` tile draws for a project, or
 * null when it has no mark. Never throws: an unknown project, or one whose
 * files cannot be read, has no mark either.
 */
export function resolveProjectMark(project: string): ResolvedMark | null {
  try {
    const { mark: storedMark = "", color: storedColor = "" } = readIdentity(project);
    const kind = projectKind(getConfig().projectsDir, project);
    // The preference codecs turn a hand-edited, invalid value into "".
    const mark = PROJECT_KIND_MARKS[kind] ?? preferences.projectMark.codec.parse(storedMark);
    if (!mark) return null;
    return { mark, color: preferences.projectColor.codec.parse(storedColor) || derivedProjectColor(project) };
  } catch (err) {
    console.error("[push] reading a project's mark failed:", err);
    return null;
  }
}
