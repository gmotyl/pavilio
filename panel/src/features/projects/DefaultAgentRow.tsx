import { useState } from "react";
import { trimAgent, type RunAgent } from "../agents/agentClis";
import { RunAgentFields } from "./RunAgentFields";
import { NO_LAUNCHER_TEXT, useProjectLauncher } from "./useProjectLauncher";

/**
 * The project's default agent, for Project settings. It shows the agent
 * `useProjectLauncher` resolves — the project's own, else the workspace
 * fallback — and the "overrides default" tag only while the own one is set.
 * There is no Save: a CLI or an effort is stored when picked, a model when its
 * field is left or Enter is pressed. What is stored is always the whole agent,
 * so a model set on a project that follows the workspace pick keeps the CLI it
 * was typed for.
 *
 * Give it a `key` of the project: a model being typed belongs to one project.
 */
export function DefaultAgentRow({ project }: { project: string }) {
  const { agent, offered, overridden, setAgent } = useProjectLauncher(project);
  // The agent with a model still being typed; null when nothing waits to be saved.
  const [draft, setDraft] = useState<RunAgent | null>(null);

  const save = (next: RunAgent) => {
    setDraft(null);
    setAgent(trimAgent(next));
  };

  const saveModel = () => {
    if (!draft) return;
    // Unchanged after all: storing it would pin a project that follows the workspace pick.
    if (trimAgent(draft).model === agent?.model) setDraft(null);
    else save(draft);
  };

  return (
    <div data-testid="project-settings-default-agent-row">
      <div className="flex items-center gap-2 mb-1">
        <span className="block text-xs text-(--text-muted)">Default agent</span>
        {overridden && (
          <span className="text-[11px] px-2 rounded-full text-(--accent) bg-(--accent-dim)">
            overrides default
          </span>
        )}
      </div>
      {agent ? (
        <RunAgentFields
          agent={draft ?? agent}
          offered={offered}
          onChange={(next, field) => (field === "model" ? setDraft(next) : save(next))}
          onModelDone={saveModel}
        />
      ) : (
        <p className="text-sm text-(--text-muted)">{NO_LAUNCHER_TEXT}</p>
      )}
      <p className="text-xs mt-2 text-(--text-muted)">
        What this project's runs start: the todo runs, Run and Archive on a change, and Explain on a PR.
      </p>
    </div>
  );
}
