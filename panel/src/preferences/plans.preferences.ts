/** The `plans` preferences: one slice of the registry `declarations.ts` assembles. */

import { bool, optionalStr, str } from "./codecs";
import { definePreference } from "./types";

/**
 * The objective a task run hands its agent when neither the workspace nor the
 * project has written one. The OBJECTIVE only: no `/goal` and no quotes, which
 * belong to the launcher's run loop. `{change}`, `{path}` and `{project}` are
 * substituted at send time. It opens with the skill that executes a plan, so
 * the agent is told HOW to work the tasks as well as which file holds them;
 * the path is left to `{path}` so it names the file actually on screen.
 */
export const DEFAULT_TASK_PROMPT =
  "pavilio-execute-plan Implement all tasks in {path}; done when every task is checked and tests + lint pass.";

export const plansPreferences = {
  // The task-run objective is the panel's first TWO-LEVEL preference: a
  // workspace default and a per-project override, two declarations read
  // through `readOverridable` (`./overridable`). `readPreference` alone falls
  // back to the STATIC default, never to a value stored at a wider scope, so
  // the pair cannot be one declaration. Keys differ by more than the scope
  // suffix because every declared key is unique.
  /** The workspace-wide objective template. */
  taskPromptDefault: definePreference({
    key: "plans.taskPrompt", // was: nothing — new with the run banner
    scope: "global",
    default: DEFAULT_TASK_PROMPT,
    codec: str,
    portable: true,
  }),
  /**
   * A project's own objective template. `null` means "no override": the read
   * falls through to `plans.taskPrompt`. Reset CLEARS this key (see
   * `clearOverride`) rather than writing the default into it, or the project
   * would stop tracking later edits to the default.
   */
  taskPromptOverride: definePreference<string | null>({
    key: "plans.taskPrompt.override", // was: nothing — new with the run banner
    scope: "project",
    default: null,
    codec: optionalStr,
    portable: true,
  }),
  /**
   * The run banner's chevron. One remembered toggle for every change, open
   * until the user collapses it — the same shape as `terminal.drawer.open`.
   */
  plansBannerExpanded: definePreference({
    key: "plans.runBanner.expanded", // was: nothing — new with the run banner
    scope: "global",
    default: true,
    codec: bool,
    portable: true,
  }),
  /**
   * The CLI the run banner's switch last picked, by launcher NAME, so a run is
   * not a question asked every time. A name rather than a position: a
   * reordered or shortened launcher list must not silently move the pick.
   * `null` (stored blank) is "nothing picked yet": the banner takes the first
   * launcher with a run loop, and does the same when the remembered one has
   * gone or lost its run loop.
   */
  plansRunLauncher: definePreference<string | null>({
    key: "plans.runBanner.launcher", // was: nothing — new with the run banner
    scope: "global",
    default: null,
    codec: optionalStr,
    portable: true,
  }),
};
