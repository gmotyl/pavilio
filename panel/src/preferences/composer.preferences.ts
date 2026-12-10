/** The `composer` preferences: one slice of the registry `declarations.ts` assembles. */

import { isFilled, isRecord, listOf } from "./codecs";
import { definePreference } from "./types";

/** One quick-reply chip in the answer composer: what it reads, and what it sends. */
export interface ComposerShortcut {
  label: string;
  text: string;
}

/**
 * The longest label a shortcut keeps: the label is a chip in the composer's
 * row, and a sentence-long chip pushes the others out of it. Enforced by the
 * editor (the field's `maxLength`, and a cut on save), not by the codec — a
 * longer hand-edited label still reads back as written.
 */
export const COMPOSER_SHORTCUT_LABEL_MAX = 24;

/** A stored shortcut rebuilt from its two fields, or `null`: both must be non-blank strings. */
function toComposerShortcut(value: unknown): ComposerShortcut | null {
  if (!isRecord(value) || !isFilled(value.label) || !isFilled(value.text)) return null;
  return { label: value.label, text: value.text };
}

/**
 * The quick replies an empty workspace opens with. Treat it as frozen, like
 * `DEFAULT_TERMINAL_LAUNCHERS`: `readPreference` hands it back BY REFERENCE
 * when nothing is stored, so every editor builds a new array and new entries.
 */
export const DEFAULT_COMPOSER_SHORTCUTS: ComposerShortcut[] = [
  { label: "Yes", text: "yes" },
  { label: "OK", text: "ok" },
];

export const composerPreferences = {
  /**
   * The composer's quick-reply chips, one JSON value like the launcher row:
   * the list is ordered and its length is the user's. Global and portable —
   * a reply like "yes" is a habit of its owner, not a fact about a project.
   */
  composerShortcuts: definePreference<ComposerShortcut[]>({
    key: "composer.shortcuts", // was: nothing — the chips are new
    scope: "global",
    default: DEFAULT_COMPOSER_SHORTCUTS,
    // Validated, not `json`: the list is hand-editable and every reader maps it.
    codec: listOf(toComposerShortcut),
    portable: true,
  }),
};
