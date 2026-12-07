import type { HomeAction, TerminalLauncher } from "../../preferences/declarations";
import { composeRunLine, singleQuoted } from "./runPrompt";

/** The runner name that types the action text into a shell as-is. */
const SHELL_RUNNER = "shell";

/** An agent CLI that takes a model, with its flag and the models the editor suggests. */
export interface ModelCli {
  name: "claude" | "codex" | "opencode";
  flag: "--model";
  suggestions: readonly string[];
}

export const MODEL_CLIS: readonly ModelCli[] = [
  { name: "claude", flag: "--model", suggestions: ["opus", "sonnet", "haiku"] },
  { name: "codex", flag: "--model", suggestions: ["gpt-6.1-sol", "gpt-6-luna"] },
  {
    name: "opencode",
    flag: "--model",
    suggestions: ["anthropic/claude-sonnet-5-5", "openai/gpt-6.1-sol"],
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
export function modelCli(command: string): ModelCli | null {
  const first = firstShellWord(command);
  const base = first.slice(first.lastIndexOf("/") + 1);
  return MODEL_CLIS.find((c) => c.name === base) ?? null;
}

/** A model as a shell word: bare when it holds only safe characters, else single-quoted. */
function modelWord(model: string): string {
  return /^[A-Za-z0-9._/:@-]+$/.test(model) ? model : singleQuoted(model);
}

/**
 * The line a home action types into a new session: a shell action sends its
 * text verbatim; an agent action is the launcher's command plus the text as
 * its start prompt (no run loop). The action's model goes after the command
 * when the launcher is a CLI that takes one; otherwise it is ignored. `null`
 * for a runner that is neither.
 */
export function actionRunLine(a: HomeAction, launchers: TerminalLauncher[]): string | null {
  if (a.runner === SHELL_RUNNER) return a.text;
  const launcher = launchers.find((l) => l.name === a.runner);
  if (!launcher) return null;
  const cli = a.model ? modelCli(launcher.command) : null;
  const command =
    cli && a.model ? `${launcher.command.trim()} ${cli.flag} ${modelWord(a.model)}` : launcher.command;
  return composeRunLine(command, launcher.promptFlag ?? "", "{prompt}", a.text);
}

/** Why an action cannot run right now, or `null` when it can. */
export function actionBlocker(
  a: HomeAction,
  launchers: TerminalLauncher[],
  projectNames: ReadonlySet<string>,
): "project missing" | "runner missing" | null {
  if (!projectNames.has(a.project)) return "project missing";
  if (actionRunLine(a, launchers) === null) return "runner missing";
  return null;
}
