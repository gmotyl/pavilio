/** The `home` preferences: one slice of the registry `declarations.ts` assembles. */

import {
  isFilled,
  isRecord,
  listOf,
  optionalStr,
} from "./codecs";
import { definePreference } from "./types";

/**
 * One home-page action: a labelled button that starts a `runner` (a launcher
 * name, or `"shell"`) with `text` in `project`.
 */
export interface HomeAction {
  label: string;
  runner: string;
  text: string;
  project: string;
  /** Model for the runner's CLI; absent = the CLI's default. */
  model?: string;
}

/**
 * A stored action rebuilt from its four fields, or `null`: all must be
 * non-blank strings. An optional `model` is kept only as a non-blank string;
 * otherwise the field (not the action) is dropped, so older lists still load.
 */
function toHomeAction(value: unknown): HomeAction | null {
  if (
    !isRecord(value) ||
    !isFilled(value.label) ||
    !isFilled(value.runner) ||
    !isFilled(value.text) ||
    !isFilled(value.project)
  ) {
    return null;
  }
  const action: HomeAction = {
    label: value.label,
    runner: value.runner,
    text: value.text,
    project: value.project,
  };
  if (isFilled(value.model)) action.model = value.model;
  return action;
}

/**
 * The actions an empty workspace opens the home page with. Treat it as
 * frozen, like `DEFAULT_COMPOSER_SHORTCUTS`: `readPreference` hands it back BY
 * REFERENCE when nothing is stored.
 */
export const DEFAULT_HOME_ACTIONS: HomeAction[] = [
  {
    label: "Process meetings",
    runner: "claude",
    text: "pavilio-note-batch",
    project: "workspace",
    model: "sonnet",
  },
  {
    label: "Knowledge harvest",
    runner: "claude",
    text: "pavilio-wiki-ingest-knowledge",
    project: "workspace",
    model: "sonnet",
  },
];

export const homePreferences = {
  /** Actions on the home page, edited in a modal. Habits of their owner, so portable. */
  homeActions: definePreference<HomeAction[]>({
    key: "home.actions", // was: nothing — new with home actions
    scope: "global",
    default: DEFAULT_HOME_ACTIONS,
    codec: listOf(toHomeAction),
    portable: true,
  }),
  /** The project group the home page is filtered to; `null` shows every group. */
  homeGroupFilter: definePreference<string | null>({
    key: "home.groupFilter", // was: nothing — new with home groups
    scope: "global",
    default: null,
    codec: optionalStr,
    portable: true,
  }),
};
