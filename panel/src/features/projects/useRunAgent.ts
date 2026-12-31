import { preferences, type RunButton, type TerminalLauncher } from "../../preferences/declarations";
import { usePreference } from "../../preferences/usePreference";
import { agentSummary, withAgentArgs, type RunAgent } from "../agents/agentClis";
import { resolveRunLoop, type RunLoopState } from "../agents/launcherRunLoop";
import { launcherBlockedReason, useProjectLauncher } from "./useProjectLauncher";

/** Each run button's name as its label reads: todo Run and plan Run share theirs. */
export const RUN_BUTTON_NAMES: Record<RunButton, string> = {
  "todo.run": "Run",
  "todo.goal": "Run with /goal",
  "todo.grill": "Grill",
  "todo.ask": "Ask",
  "plan.run": "Run",
  "plan.archive": "Archive",
  "pr.explain": "Explain",
};

export interface ResolvedRunAgent {
  /** With the agent's model and effort in its command; null when the override's launcher is missing. */
  launcher: TerminalLauncher | null;
  state: RunLoopState | null;
  /** The button's own agent, or null while it follows the default agent. */
  override: RunAgent | null;
  /**
   * The agent the button is set to, in one line. A blocked override keeps its
   * own summary, never the default's. Empty when no launcher is offered.
   */
  summary: string;
  /** The default agent's summary, whatever the override. */
  defaultSummary: string;
  /** Why the button cannot start, or null when it can. */
  blocked: string | null;
  /** Stores the button's own agent; null removes it. Other buttons are untouched. */
  setOverride: (agent: RunAgent | null) => void;
}

/** A menu entry's agent line: the button's own agent (accented there), or that it follows the default. */
export function agentLine({ override, summary }: Pick<ResolvedRunAgent, "override" | "summary">): {
  text: string;
  own: boolean;
} {
  return override ? { text: summary, own: true } : { text: "Default agent", own: false };
}

/**
 * The agent one run button starts: its override when the project has one, else
 * the default agent ({@link useProjectLauncher}). An override replaces the
 * default as a whole, and one that cannot run blocks the button instead of
 * falling back, so a project's work never reaches another provider unnoticed.
 */
export function useRunAgent(project: string, button: RunButton): ResolvedRunAgent {
  const byDefault = useProjectLauncher(project);
  const [launchers] = usePreference(preferences.terminalLaunchers);
  const [overrides, setOverrides] = usePreference(preferences.projectRunAgents, project);

  const override = overrides[button] ?? null;
  const defaultSummary = byDefault.agent ? agentSummary(byDefault.agent) : "";

  // The updater form, so a save from another window is kept.
  const setOverride = (agent: RunAgent | null) =>
    setOverrides((stored) => {
      if (agent) return { ...stored, [button]: agent };
      if (!stored[button]) return stored;
      const rest = { ...stored };
      delete rest[button];
      return rest;
    });

  if (!override) {
    const { launcher, state } = byDefault;
    return {
      launcher,
      state,
      override,
      summary: defaultSummary,
      defaultSummary,
      blocked: launcherBlockedReason(byDefault),
      setOverride,
    };
  }

  // Offered ones first, as the default agent resolves a repeated name.
  const named = (entry: TerminalLauncher) => entry.name === override.cli;
  const stored = byDefault.offered.find(named) ?? launchers.find(named);
  const launcher = stored ? withAgentArgs(stored, override) : null;
  const state = stored ? resolveRunLoop(stored) : null;
  return {
    launcher,
    state,
    override,
    summary: agentSummary(override),
    defaultSummary,
    blocked: launcher
      ? launcherBlockedReason({ launcher, state })
      : `${override.cli} is not in the launcher list`,
    setOverride,
  };
}
