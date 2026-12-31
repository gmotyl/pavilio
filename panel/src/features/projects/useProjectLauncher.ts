import { preferences, type TerminalLauncher } from "../../preferences/declarations";
import { usePreference } from "../../preferences/usePreference";
import { withAgentArgs, type RunAgent } from "../agents/agentClis";
import { resolveRunLoop, type RunLoopState } from "../agents/launcherRunLoop";

/** Why a whole-line launcher cannot run: the run banner's blocked note and every disabled launch's title. */
export const BLOCKED_TEXT = "This launcher's run loop is a whole command line";

/** Why nothing can run when no launcher has a run loop at all. */
export const NO_LAUNCHER_TEXT = "No launcher has a run loop — add one in Settings";

/** Why `pick` cannot start a run, or null when its launcher is ready. */
export function launcherBlockedReason(pick: Pick<ProjectLauncher, "launcher" | "state">): string | null {
  if (pick.state?.kind === "ready") return null;
  if (!pick.launcher) return NO_LAUNCHER_TEXT;
  // Only a button's own agent gets here: a launcher without a run loop is never offered.
  if (pick.state?.kind === "none") return `${pick.launcher.name} has no run loop`;
  return BLOCKED_TEXT;
}

export interface ProjectLauncher {
  /**
   * The resolved launcher, or null when no launcher is offered at all. With
   * launchers offered but none ready and no pick resolving, the first offered
   * one, so its `state` (e.g. `wholeLine`) can drive the blocked note. Its
   * command already carries `agent`'s model and effort.
   */
  launcher: TerminalLauncher | null;
  /** What resolved: the default agent, or a fallback launcher's name alone. Null with no launcher. */
  agent: RunAgent | null;
  /** `resolveRunLoop(launcher)`, or null with no launcher. */
  state: RunLoopState | null;
  /** Launchers offered for runs, as stored: those whose run loop is not `none`. */
  offered: TerminalLauncher[];
  /** Whether this project's own agent is set and its launcher still offered. */
  overridden: boolean;
  /** Stores `agent` as this project's default agent; other projects are untouched. */
  setAgent: (agent: RunAgent) => void;
}

/**
 * The default agent a project runs with. Its launcher goes by NAME, so a
 * reordered or shortened launcher list keeps the same CLI: the project's own
 * agent (`projectDefaultAgent`, else the older `projectRunLauncher` pick) when
 * it names an offered launcher, else the workspace pick (`plansRunLauncher`),
 * else the first launcher whose run loop is ready, else (none ready) the first
 * offered one, so the UI can show why it is blocked. A fallback never gets the
 * own agent's model or effort: they belong to the CLI that is gone.
 */
export function useProjectLauncher(project: string): ProjectLauncher {
  const [launchers] = usePreference(preferences.terminalLaunchers);
  const [workspacePick] = usePreference(preferences.plansRunLauncher);
  const [defaultAgent, setAgent] = usePreference(preferences.projectDefaultAgent, project);
  const [earlierPick] = usePreference(preferences.projectRunLauncher, project);

  const entries = launchers.flatMap((launcher) => {
    const state = resolveRunLoop(launcher);
    return state.kind === "none" ? [] : [{ launcher, state }];
  });
  const byName = (name: string | null) =>
    name === null ? undefined : entries.find((entry) => entry.launcher.name === name);

  const ownAgent = defaultAgent ?? (earlierPick === null ? null : { cli: earlierPick });
  const own = byName(ownAgent?.cli ?? null);
  const chosen =
    own ??
    byName(workspacePick) ??
    entries.find((e) => e.state.kind === "ready") ??
    entries[0];
  const agent = own ? ownAgent : chosen ? { cli: chosen.launcher.name } : null;

  return {
    launcher: chosen && agent ? withAgentArgs(chosen.launcher, agent) : null,
    agent,
    state: chosen?.state ?? null,
    offered: entries.map((entry) => entry.launcher),
    overridden: own !== undefined,
    setAgent,
  };
}
