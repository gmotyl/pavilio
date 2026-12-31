/** The `project` preferences: one slice of the registry `declarations.ts` assembles. */

import { isFilled, isRecord, oneOf, optionalStr } from "./codecs";
import type { RunAgent } from "../features/agents/agentClis";
import { PROJECT_COLOR_HEX_RE, parseProjectMark } from "../features/projects/projectIdentity";
import type { StoryLanguage } from "./repos.preferences";
import { definePreference, type PreferenceCodec } from "./types";

const storyLanguageCodec = oneOf<StoryLanguage>(["en", "pl"]);

/**
 * An optional answer language: blank is "no pick" (`null`), and an unknown
 * stored value also reads as `null`, so the workspace default applies.
 */
const optionalLanguage: PreferenceCodec<StoryLanguage | null> = {
  parse(raw) {
    if (raw === "") return null;
    try {
      return storyLanguageCodec.parse(raw);
    } catch {
      return null;
    }
  },
  serialize: (value) => value ?? "",
  storesText: true,
};

/** The panel buttons that start an agent, by the id their override is stored under. */
export const RUN_BUTTONS = [
  "todo.run",
  "todo.goal",
  "todo.grill",
  "todo.ask",
  "plan.run",
  "plan.archive",
  "pr.explain",
] as const;
export type RunButton = (typeof RUN_BUTTONS)[number];

/**
 * A stored run agent rebuilt from its known fields, or `null` without a `cli`.
 * A blank or non-string model or effort loses only that field.
 */
function toRunAgent(value: unknown): RunAgent | null {
  if (!isRecord(value) || !isFilled(value.cli)) return null;
  const agent: RunAgent = { cli: value.cli };
  if (isFilled(value.model)) agent.model = value.model;
  if (isFilled(value.effort)) agent.effort = value.effort;
  return agent;
}

const defaultAgentCodec: PreferenceCodec<RunAgent | null> = {
  parse: (raw) => toRunAgent(JSON.parse(raw)),
  serialize: (value) => JSON.stringify(value),
};

/**
 * Entry by entry, so one bad override does not lose the others. It walks the
 * known buttons rather than the stored keys: an unknown id, `__proto__`
 * included, is never copied.
 */
const runAgentsCodec: PreferenceCodec<Partial<Record<RunButton, RunAgent>>> = {
  parse(raw) {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) throw new Error(`not run agents: ${raw}`);
    const agents: Partial<Record<RunButton, RunAgent>> = {};
    for (const button of RUN_BUTTONS) {
      const agent = toRunAgent(parsed[button]);
      if (agent) agents[button] = agent;
    }
    return agents;
  },
  serialize: (value) => JSON.stringify(value),
};

export const projectPreferences = {
  /**
   * The project's colour as a hex string; "" = none stored, and readers fall
   * back to the colour derived from the name (nothing is written for it).
   * Scope argument: the project name.
   */
  projectColor: definePreference({
    key: "project.color", // was: <projectsDir>/.panel/project-colors.json (imported at boot)
    scope: "project",
    default: "",
    codec: {
      parse: (raw) => (PROJECT_COLOR_HEX_RE.test(raw) ? raw : ""),
      serialize: (value) => value,
      storesText: true,
    } satisfies PreferenceCodec<string>,
    portable: true,
  }),
  /**
   * The project's mark: "" | "lucide:<registered icon>" | "emoji:<one emoji>".
   * Anything else reads as "". Scope argument: the project name.
   */
  projectMark: definePreference({
    key: "project.mark", // was: nothing — new with project identity
    scope: "project",
    default: "",
    codec: {
      parse: (raw) => parseProjectMark(raw),
      serialize: (value) => value,
      storesText: true,
    } satisfies PreferenceCodec<string>,
    portable: true,
  }),
  /**
   * A project's own agent CLI, by launcher NAME, for the same reason as
   * `plansRunLauncher`. `null` (stored blank) is "no pick": the project
   * follows `plansRunLauncher`, then the first launcher with a ready run loop.
   * A pick that names a launcher no longer offered falls through the same way.
   *
   * Read-only legacy: read as `{ cli }` while `projectDefaultAgent` is `null`;
   * new picks are written there, never here.
   */
  projectRunLauncher: definePreference<string | null>({
    key: "project.runLauncher", // was: nothing — new with the per-project agent CLI
    scope: "project",
    default: null,
    codec: optionalStr,
    portable: true,
  }),
  /**
   * The agent every run button of the project starts unless it has its own in
   * `projectRunAgents`. `null` is "no pick": `projectRunLauncher` is read
   * instead. Scope argument: the project name.
   */
  projectDefaultAgent: definePreference<RunAgent | null>({
    key: "project.defaultAgent", // was: project.runLauncher (a launcher name only; still read)
    scope: "project",
    default: null,
    codec: defaultAgentCodec,
    portable: true,
  }),
  /**
   * The run buttons with an agent of their own, which replaces the default
   * agent as a whole. No entry = the button follows the default agent. Scope
   * argument: the project name.
   */
  projectRunAgents: definePreference<Partial<Record<RunButton, RunAgent>>>({
    key: "project.runAgents", // was: nothing — new with per-button agents
    scope: "project",
    default: {},
    codec: runAgentsCodec,
    portable: true,
  }),
  /**
   * The project's own answer language. `null` (stored blank) is "no pick": the
   * project follows the workspace default (`storyLanguage`). Scope argument:
   * the project name.
   */
  projectLanguage: definePreference<StoryLanguage | null>({
    key: "project.language", // was: nothing — new with the per-project answer language
    scope: "project",
    default: null,
    codec: optionalLanguage,
    portable: true,
  }),
};
