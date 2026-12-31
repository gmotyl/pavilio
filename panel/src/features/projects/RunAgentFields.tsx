import { useId } from "react";
import type { TerminalLauncher } from "../../preferences/declarations";
import { agentCli, type RunAgent } from "../agents/agentClis";

export type RunAgentField = "cli" | "model" | "effort";

interface Props {
  agent: RunAgent;
  /** The launchers to choose from. */
  offered: TerminalLauncher[];
  /**
   * The whole agent after an edit of `field`. `model` arrives per keystroke,
   * as typed: the owner trims it (`trimAgent`) when it saves.
   */
  onChange: (agent: RunAgent, field: RunAgentField) => void;
  /** Model was left, or Enter pressed in it. */
  onModelDone?: () => void;
}

const LABEL = "text-xs self-center text-(--text-secondary)";
const CONTROL =
  "w-full min-w-0 rounded-md px-2 py-1 text-sm bg-(--bg-base) text-(--text-primary) border border-(--border-subtle)";

/**
 * Runs with, Model and Effort of one run agent. Controlled: the owner holds
 * the agent and decides when to save it. Another CLI starts with both fields
 * empty, because a model name of one CLI means nothing to the next.
 */
export function RunAgentFields({ agent, offered, onChange, onModelDone }: Props) {
  const id = useId();
  const selected = offered.find((entry) => entry.name === agent.cli);
  const cli = selected ? agentCli(selected.command) : null;
  const unavailable = <span className="text-sm text-(--text-muted)">Not available in {agent.cli}</span>;

  return (
    <div className="grid gap-x-3 gap-y-2 grid-cols-1 sm:grid-cols-[auto_1fr]">
      <span id={`${id}-cli`} className={LABEL}>
        Runs with
      </span>
      <div
        role="group"
        aria-labelledby={`${id}-cli`}
        className="inline-flex flex-wrap justify-self-start rounded-md overflow-hidden border border-(--border-default)"
      >
        {offered.map((entry, index) => {
          const on = entry === selected;
          return (
            <button
              // Index: names may repeat. `id`: a dialog may show these fields over the settings row.
              key={index}
              data-testid={`run-agent-cli-${id}-${index}`}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(entry.name === agent.cli ? agent : { cli: entry.name }, "cli")}
              className={`text-xs px-3 py-1 ${index === 0 ? "" : "border-l border-(--border-default)"} ${
                on ? "bg-(--accent-dim) text-(--accent)" : "bg-transparent text-(--text-secondary)"
              }`}
            >
              {entry.name}
            </button>
          );
        })}
      </div>
      {cli ? (
        <>
          <label htmlFor={`${id}-model`} className={LABEL}>
            Model
          </label>
          <input
            id={`${id}-model`}
            list={`${id}-models`}
            value={agent.model ?? ""}
            placeholder="CLI default"
            onChange={(e) => onChange({ ...agent, model: e.target.value }, "model")}
            onBlur={onModelDone}
            onKeyDown={(e) => {
              if (e.key === "Enter") onModelDone?.();
            }}
            className={`${CONTROL} font-mono`}
          />
          <datalist id={`${id}-models`}>
            {cli.suggestions.map((model) => (
              <option key={model} value={model} />
            ))}
          </datalist>
        </>
      ) : (
        <>
          <span className={LABEL}>Model</span>
          {unavailable}
        </>
      )}
      {cli && cli.efforts.length > 0 ? (
        <>
          <label htmlFor={`${id}-effort`} className={LABEL}>
            Effort
          </label>
          <select
            id={`${id}-effort`}
            value={agent.effort ?? ""}
            onChange={(e) => onChange({ ...agent, effort: e.target.value }, "effort")}
            className={CONTROL}
          >
            <option value="">CLI default</option>
            {cli.efforts.map((effort) => (
              <option key={effort} value={effort}>
                {effort}
              </option>
            ))}
          </select>
        </>
      ) : (
        <>
          <span className={LABEL}>Effort</span>
          {unavailable}
        </>
      )}
    </div>
  );
}
