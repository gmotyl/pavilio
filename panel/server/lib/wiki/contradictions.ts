import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

import { lineHash, sectionItems, splitDated, withoutLines } from "./open-questions";

/**
 * The `## Contradictions` section of a wiki's `open-questions.md` (between `## Gaps` and
 * `## Knowledge candidates`): list its items for the resolve mode and the ingest/harvest
 * "Contradictions open" count, and drop one once it is resolved.
 */

const HEADING = "## Contradictions";

export interface Contradiction {
  /**
   * Hash of the bullet line — stable while the line is unchanged; a repeated identical line also
   * hashes its occurrence index (the harvest candidate id scheme, without the project prefix).
   */
  id: string;
  date: string | null;
  /** The bullet line after its date. */
  text: string;
  /**
   * The item's indented sub-lines (e.g. the two claims), right-trimmed and dedented by their
   * common indent; inner blank lines are `""`.
   */
  details: string[];
}

const openQuestionsPath = (projectDir: string) => join(projectDir, "wiki", "open-questions.md");

function read(projectDir: string): { lines: string[]; found: { indexes: number[]; item: Contradiction }[] } {
  const path = openQuestionsPath(projectDir);
  if (!existsSync(path)) return { lines: [], found: [] };
  const lines = readFileSync(path, "utf8").split("\n");
  const found = sectionItems(lines, HEADING).map(({ line, occurrence, indexes, details }) => {
    const { date, rest } = splitDated(line);
    return { indexes, item: { id: lineHash(line, occurrence), date, text: rest.trim(), details } };
  });
  return { lines, found };
}

/** `scripts/wiki contradictions <p>`; a missing file or section is `{count: 0, items: []}`. */
export function listContradictions(projectDir: string): { count: number; items: Contradiction[] } {
  const items = read(projectDir).found.map((f) => f.item);
  return { count: items.length, items };
}

/**
 * `scripts/wiki contradictions <p> --remove <id>`: drop that bullet with its indented sub-lines;
 * an unknown id leaves the file untouched.
 */
export function removeContradiction(projectDir: string, id: string): { removed: boolean } {
  const { lines, found } = read(projectDir);
  const hit = found.find((f) => f.item.id === id);
  if (!hit) return { removed: false };
  writeFileSync(openQuestionsPath(projectDir), withoutLines(lines, hit.indexes));
  return { removed: true };
}
