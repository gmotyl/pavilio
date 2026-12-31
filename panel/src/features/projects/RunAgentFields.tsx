import { useId } from "react";
import type { TerminalLauncher } from "../../preferences/declarations";
import { agentCli, type RunAgent } from "../agents/agentClis";

export type RunAgentField = "cli" | "model" | "effort";

interface Props {
  /** Null only with `defaultChoice`: Default is selected. */
  agent: RunAgent | null;
  /** The launchers to choose from. */
  offered: TerminalLauncher[];
  /**
   * The whole agent after an edit of `field`. `model` arrives per keystroke,
   * as typed: the owner trims it (`trimAgent`) when it saves.
   */
  onChange: (agent: RunAgent, field: RunAgentField) => void;
  /** Model was left, or Enter pressed in it. */
  onModelDone?: () => void;
  /** Adds a Default choice; while it is selected, `summary` says what it means now. */
  defaultChoice?: { summary: string; onSelect: () => void };
}

const LABEL = "text-xs self-center text-(--text-secondary)";
const CONTROL =
  "w-full min-w-0 rounded-md px-2 py-1 text-sm bg-(--bg-base) text-(--text-primary) border border-(--border-subtle)";

/**
 * Runs with, Model and Effort of one run agent. Controlled: the owner holds
 * the agent and decides when to save it. Another CLI starts with both fields
 * empty, because a model name of one CLI means nothing to the next. An agent
 * whose launcher is not offered keeps a choice of its own, shown selected.
 */
export function RunAgentFields({ agent, offered, onChange, onModelDone, defaultChoice }: Props) {
  const id = useId();
  const selected = agent ? offered.find((entry) => entry.name === agent.cli) : undefined;
  const cli = selected ? agentCli(selected.command) : null;
  const unavailable = <span className="text-sm text-(--text-muted)">Not available in {agent?.cli}</span>;

  const choices = offered.map((entry, index) => ({
    // Index: names may repeat.
    key: String(index),
    label: entry.name,
    on: entry === selected,
    pick: () => onChange(agent && entry.name === agent.cli ? agent : { cli: entry.name }, "cli"),
  }));
  if (agent && !selected) {
    choices.unshift({ key: "stored", label: agent.cli, on: true, pick: () => onChange(agent, "cli") });
  }
  if (defaultChoice) {
    choices.unshift({ key: "default", label: "Default", on: !agent, pick: defaultChoice.onSelect });
  }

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
        {choices.map(({ key, label, on, pick }, index) => (
          <button
            key={key}
            // `id`: a dialog may show these fields over the settings row.
            data-testid={`run-agent-cli-${id}-${key}`}
            type="button"
            aria-pressed={on}
            onClick={pick}
            className={`text-xs px-3 py-1 ${index === 0 ? "" : "border-l border-(--border-default)"} ${
              on ? "bg-(--accent-dim) text-(--accent)" : "bg-transparent text-(--text-secondary)"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {agent ? (
        <>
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
        </>
      ) : (
        <>
          <span className={LABEL}>Now</span>
          <span className="min-w-0 text-sm text-(--text-muted) [overflow-wrap:anywhere]">{defaultChoice?.summary}</span>
        </>
      )}
    </div>
  );
}
