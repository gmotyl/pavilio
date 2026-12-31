/**
 * The agent CLIs the panel can hand a model and an effort: the one place that
 * knows each CLI's arguments. A launcher is matched by its command, so a custom
 * launcher of any other program runs exactly as the user wrote it.
 */
import type { TerminalLauncher } from "../../preferences/declarations";
import { singleQuoted } from "../projects/runPrompt";

/** Who a run button starts: a launcher NAME, with an optional model and effort. */
export interface RunAgent {
  cli: string;
  /** Absent = the CLI's own default, like `effort`. */
  model?: string;
  effort?: string;
}

/** An agent CLI that takes a model: its flag, the models the editors suggest, its effort levels. */
export interface AgentCli {
  name: "claude" | "codex" | "opencode";
  flag: "--model";
  suggestions: readonly string[];
  /** Empty = the CLI takes no effort. */
  efforts: readonly string[];
}

const AGENT_CLIS: readonly AgentCli[] = [
  {
    name: "claude",
    flag: "--model",
    suggestions: ["opus", "sonnet", "haiku"],
    efforts: ["low", "medium", "high", "xhigh", "max"],
  },
  {
    name: "codex",
    flag: "--model",
    suggestions: ["gpt-6.1-sol", "gpt-6-luna"],
    efforts: ["low", "medium", "high", "xhigh"],
  },
  {
    name: "opencode",
    flag: "--model",
    suggestions: ["anthropic/claude-sonnet-5-5", "openai/gpt-6.1-sol"],
    efforts: [],
  },
];

/**
 * The first shell word of a command, unquoted: honours single quotes, double
 * quotes (with backslash escapes inside) and backslash escapes outside quotes.
 */
function firstShellWord(command: string): string {
  const s = command.trimStart();
  let word = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else word += ch;
    } else if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === "\\" && i + 1 < s.length) word += s[++i];
      else word += ch;
    } else if (/\s/.test(ch)) {
      break;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === "\\" && i + 1 < s.length) {
      word += s[++i];
    } else {
      word += ch;
    }
  }
  return word;
}

/** Row for a launcher command: basename of its first shell word, or null. */
export function agentCli(command: string): AgentCli | null {
  const first = firstShellWord(command);
  const base = first.slice(first.lastIndexOf("/") + 1);
  return AGENT_CLIS.find((c) => c.name === base) ?? null;
}

/** A model as a shell word: bare when it holds only safe characters, else single-quoted. */
function modelWord(model: string): string {
  return /^[A-Za-z0-9._/:@-]+$/.test(model) ? model : singleQuoted(model);
}

/** The effort as `cli` spells it. Interactive codex rejects `--effort`, so it gets a config override. */
function effortArgs(cli: AgentCli, effort: string): string {
  return cli.name === "codex" ? `-c model_reasoning_effort=${effort}` : `--effort ${effort}`;
}

/**
 * The launcher with the agent's model and effort after its command, so every
 * line builder puts them before the prompt flag without knowing about them.
 * What the CLI does not take is left out: any argument for a custom launcher,
 * an effort outside the CLI's levels, a blank field.
 */
export function withAgentArgs(launcher: TerminalLauncher, agent: RunAgent): TerminalLauncher {
  const cli = agentCli(launcher.command);
  if (!cli) return launcher;
  const args: string[] = [];
  if (agent.model?.trim()) args.push(`${cli.flag} ${modelWord(agent.model)}`);
  if (agent.effort && cli.efforts.includes(agent.effort)) args.push(effortArgs(cli, agent.effort));
  if (args.length === 0) return launcher;
  return { ...launcher, command: [launcher.command.trim(), ...args].join(" ") };
}

/** The agent as it is stored: values trimmed, a blank model or effort left out. */
export function trimAgent({ cli, model, effort }: RunAgent): RunAgent {
  const agent: RunAgent = { cli };
  if (model?.trim()) agent.model = model.trim();
  if (effort?.trim()) agent.effort = effort.trim();
  return agent;
}

/** The agent in one line, e.g. "claude, opus, high"; blank fields are left out. */
export function agentSummary(agent: RunAgent): string {
  return [agent.cli, agent.model, agent.effort].filter((part) => part?.trim()).join(", ");
}
