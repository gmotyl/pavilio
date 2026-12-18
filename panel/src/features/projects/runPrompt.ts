/**
 * The two string steps between a stored objective template and the line a
 * fresh terminal receives.
 *
 * The template is the OBJECTIVE only — no `/goal`, no quotes. Those belong to
 * the launcher's run loop, which wraps the objective at `{prompt}`. So there
 * are two substitutions, owned by two different things: the template's
 * variables (this change, this file, this project) and the launcher's wrapper.
 */

import type { TodoTask } from "../../../shared/api/todo";
import type { StoryLanguage, TerminalLauncher } from "../../preferences/declarations";
import { resolveRunLoop } from "../agents/launcherRunLoop";

const PROMPT = "{prompt}";

/** Substitutes `{change}`, `{path}` and `{project}` into the stored objective template. */
export function resolveObjective(
  template: string,
  vars: { change: string; path: string; project: string },
): string {
  // A replacer function, not a replacement string: a `$&` or `$1` inside a
  // path would otherwise be read as a pattern. Unknown names are left alone.
  return template.replace(/\{(change|path|project)\}/g, (_, name: keyof typeof vars) => vars[name]);
}

/**
 * Maps an offset in the RESOLVED objective to the same place in its template,
 * for a caret that has to survive the box swapping one for the other. The
 * template is a run of literal text and placeholders; each placeholder expands
 * to its value. Literal text maps one to one, shifted by what the placeholders
 * before it grew or shrank by. An offset strictly inside a placeholder's value
 * — or at its end — maps to the end of the placeholder's token, since the
 * value has no counterpart position in the token; right before a value is
 * right before its token.
 */
export function templateOffset(
  template: string,
  vars: { change: string; path: string; project: string },
  resolvedOffset: number,
): number {
  let resolved = 0;
  let at = 0;
  for (const match of template.matchAll(/\{(change|path|project)\}/g)) {
    const literal = match.index - at;
    if (resolvedOffset <= resolved + literal) return at + (resolvedOffset - resolved);
    resolved += literal;
    at = match.index;
    const value = vars[match[1] as keyof typeof vars].length;
    if (resolvedOffset <= resolved + value) return at + match[0].length;
    resolved += value;
    at += match[0].length;
  }
  return Math.min(template.length, at + (resolvedOffset - resolved));
}

/**
 * Folds line breaks and every other control character to spaces. The line is
 * typed into a PTY, where each is a keystroke: a newline is a return, and a
 * return inside an open quote leaves the shell at a continuation prompt rather
 * than starting the agent; a tab asks for completion; ESC, ^C, ^D and DEL edit
 * or abort the line being typed.
 */
function fold(text: string): string {
  return text.replace(/\r\n|[\u0000-\u001f\u007f]/g, " ");
}

/**
 * Text written inside a single-quoted shell word. Inside '…' nothing is
 * special but the closing quote, spelt `'\''` — not `$`, not a backtick, and
 * not `!`, which an interactive bash or zsh leaves alone there.
 */
function inSingleQuotes(text: string): string {
  return fold(text).replace(/'/g, `'\\''`);
}

/** The text as one single-quoted shell word, control characters folded to spaces. */
export function singleQuoted(text: string): string {
  return `'${inSingleQuotes(text)}'`;
}

/** `command [promptFlag] '` — everything the line holds before the start prompt's text. */
function head(command: string, promptFlag: string): string {
  return `${[command.trim(), promptFlag.trim()].filter(Boolean).join(" ")} '`;
}

/**
 * `command [promptFlag] '<runLoop with objective>'` — the start prompt
 * single-quoted as one argument after control characters fold to spaces.
 * Every `{prompt}` is filled with the same objective; a run loop without one
 * is still sent, as one quoted argument of its own.
 */
export function composeRunLine(
  command: string,
  promptFlag: string,
  runLoop: string,
  objective: string,
): string {
  const segments = runLoop.split(PROMPT).map(inSingleQuotes);
  return `${head(command, promptFlag)}${segments.join(inSingleQuotes(objective))}'`;
}

/** Whether the launcher's run loop has anywhere to put the objective. */
export function takesPrompt(runLoop: string): boolean {
  return runLoop.includes(PROMPT);
}

/** How a `{prompt}` after the first is drawn: the send fills it with the same objective. */
export const OBJECTIVE_MARKER = "«objective»";

/**
 * The composed line around the editable objective, for drawing: `before` +
 * the objective + `after` is exactly what {@link composeRunLine} sends for an
 * objective with nothing to escape, because both are built from the same
 * head and the same escaped run-loop segments. A run loop with no placeholder
 * is all wrapper. A later `{prompt}` is drawn as {@link OBJECTIVE_MARKER},
 * since the send fills every one and the drawing must not show a placeholder
 * the sent line will not contain.
 */
export function runLineParts(
  command: string,
  promptFlag: string,
  runLoop: string,
): { before: string; after: string } {
  const [first, ...rest] = runLoop.split(PROMPT).map(inSingleQuotes);
  const lead = `${head(command, promptFlag)}${first}`;
  if (rest.length === 0) return { before: `${lead}'`, after: "" };
  return { before: lead, after: `${rest.join(OBJECTIVE_MARKER)}'` };
}

/**
 * The line a task run types for `launcher`, built from its RESOLVED run loop
 * and flag ({@link resolveRunLoop}) — or null when it has none ready: a
 * launcher not offered for runs, or one whose run loop is a whole command
 * line, which would spawn the CLI inside its own argument. Null is never
 * spawned.
 */
export function taskRunLine(launcher: TerminalLauncher, objective: string): string | null {
  const state = resolveRunLoop(launcher);
  if (state.kind !== "ready") return null;
  return composeRunLine(launcher.command, state.promptFlag, state.runLoop, objective);
}

/**
 * The line a plain run types for `launcher`: `command [promptFlag] '<objective>'` — the
 * objective as the start prompt on its own, NOT wrapped in the run loop, quoted like
 * {@link composeRunLine}. Readiness follows {@link taskRunLine}: null when the launcher's run
 * loop is not ready, so the same launchers are offered for both. Archive, Explain, and the
 * Todo tab's Run and Ask all type this line.
 */
export function plainRunLine(launcher: TerminalLauncher, objective: string): string | null {
  const state = resolveRunLoop(launcher);
  if (state.kind !== "ready") return null;
  return `${head(launcher.command, state.promptFlag)}${inSingleQuotes(objective)}'`;
}

/**
 * What a change id an Archive run accepts looks like: one slug, nothing else.
 * It must hold a letter or digit, so `.`, `..` and other all-dot names (the
 * directory itself, its parent) are refused.
 */
const CHANGE_ID = /^(?=.*[A-Za-z0-9])[A-Za-z0-9._-]+$/;

/**
 * The objective an Archive run types: the user has approved the manual checks
 * still unchecked in `tasks.md`, so the session checks them off and archives.
 * `{change}` is the change id.
 */
export const ARCHIVE_OBJECTIVE =
  "pavilio-archive-plan {change} — the user approved the remaining unchecked tasks (manual checks); check them off in tasks.md, then archive.";

/**
 * The line an Archive run types for `launcher`: the archive objective as the
 * start prompt on its own, NOT wrapped in the run loop — archiving is one
 * interactive session, not a goal loop. Readiness still follows
 * {@link taskRunLine}: null when the launcher's run loop is not ready, so the
 * same launchers are offered for both.
 *
 * The change id is interpolated into a natural-language prompt, so it must be
 * a slug ({@link CHANGE_ID}, e.g. `2026-11-09-run-banner-archive-button`):
 * any other directory name could carry instructions to the agent, and yields
 * null.
 */
export function archiveRunLine(launcher: TerminalLauncher, change: string): string | null {
  if (!CHANGE_ID.test(change)) return null;
  return plainRunLine(launcher, ARCHIVE_OBJECTIVE.replace("{change}", () => change));
}

/**
 * Whether an Explain run can name this PR at all, whatever the launcher:
 * `project` and `repo` are slugs ({@link CHANGE_ID}) and `number` a positive
 * integer. {@link explainRunLine} is null otherwise; a caller uses this to
 * tell an unnamable PR from a launcher that is not ready.
 */
export function explainable(project: string, repo: string, number: number): boolean {
  return CHANGE_ID.test(project) && CHANGE_ID.test(repo) && Number.isInteger(number) && number > 0;
}

/**
 * The objective an Explain run types. `{project}`, `{repo}` and `{number}` are
 * filled in; the skill is named by its file, RELATIVE to the cell's cwd (the
 * workspace root, D16 — see `expandCommand`), never as `/pavilio-pr-explain`:
 * a slash command exists only where a CLI has a wrapper for it installed
 * (Claude Code's `.claude/commands/`, opencode's `.opencode/commands/`), and a
 * workspace without one turns the run into "Unknown command". Plain language
 * works for every launcher.
 */
const EXPLAIN_OBJECTIVE =
  "Read and follow the instructions in skills/pavilio-pr-explain/SKILL.md exactly, for project {project} and PR {repo}#{number}.";

/**
 * Appended to the Explain objective for a Polish story. English is the
 * skill's default and is never named, so an `en` line stays as it always was.
 */
const POLISH_REQUEST = " Write the story in Polish.";

/**
 * The line an Explain run types for `launcher`: {@link EXPLAIN_OBJECTIVE} —
 * the skill file plus project, repo and PR number — as the start prompt on
 * its own, NOT wrapped in the run loop; like {@link archiveRunLine}, one
 * interactive session; `lang` `pl` appends {@link POLISH_REQUEST}. Null when
 * the launcher's run loop is not ready, when `project` or `repo` is not a slug
 * ({@link CHANGE_ID}: they land in a prompt the agent reads), or when `number`
 * is not a positive integer.
 */
export function explainRunLine(
  launcher: TerminalLauncher,
  project: string,
  repo: string,
  number: number,
  lang: StoryLanguage,
): string | null {
  if (!explainable(project, repo, number)) return null;
  const vars: Record<string, string> = { project, repo, number: String(number) };
  const objective = EXPLAIN_OBJECTIVE.replace(/\{(project|repo|number)\}/g, (_, name: string) => vars[name]);
  return plainRunLine(launcher, lang === "pl" ? `${objective}${POLISH_REQUEST}` : objective);
}

/** The sentence that closes every todo objective: the Project language, named. */
export function answerIn(lang: StoryLanguage): string {
  return `Answer in ${lang === "pl" ? "Polish" : "English"}.`;
}

type TodoPromptTask = Pick<TodoTask, "id" | "title" | "description" | "url">;

/** ` — <first description line>`, or "" when that line is blank. */
function descriptionPart(task: TodoPromptTask): string {
  const descLine = task.description.split("\n")[0]?.trim() ?? "";
  return descLine ? ` — ${descLine}` : "";
}

/**
 * The objective a Todo-tab Run types (as a plain prompt or inside the
 * launcher's run loop, via {@link taskRunLine}): a session-start fast entry
 * naming the project, the todo's title and its description's first line, then
 * the Todoist task id and link so the session reads the comments itself, and
 * {@link answerIn} `lang`. The todo text is external input;
 * {@link composeRunLine} folds its control characters and quotes it.
 */
export function todoRunObjective(project: string, task: TodoPromptTask, lang: StoryLanguage): string {
  return (
    `Read and follow the instructions in skills/pavilio-session-start/SKILL.md exactly. ` +
    `${project} ${task.title}${descriptionPart(task)} ` +
    `(Todoist task ${task.id}: ${task.url}; read its comments via the Todoist MCP first) ` +
    answerIn(lang)
  );
}

/**
 * The objective a Todo-tab Grill types (as a plain prompt, via
 * {@link plainRunLine}): pavilio-grill on the todo — project, title, first
 * description line, Todoist id and link — answered in `lang`.
 */
export function todoGrillObjective(project: string, task: TodoPromptTask, lang: StoryLanguage): string {
  return (
    `Read and follow the instructions in skills/pavilio-grill/SKILL.md exactly. ` +
    `Project ${project}: ${task.title}${descriptionPart(task)} ` +
    `(Todoist task ${task.id}: ${task.url}; read its comments via the Todoist MCP first). ` +
    answerIn(lang)
  );
}

/**
 * The objective a Todo-tab Ask types (as a plain prompt, via {@link plainRunLine}): a
 * session-start fast entry that explains the todo, checks it against the project's notes and
 * code, changes nothing and ends with one recommendation, answered in `lang` (the Project
 * language, via {@link answerIn}). The todo text is external input; {@link plainRunLine} folds and quotes it.
 */
export function todoAskObjective(project: string, task: TodoTask, lang: StoryLanguage): string {
  return (
    `Read and follow the instructions in skills/pavilio-session-start/SKILL.md exactly. ` +
    `${project} Explain the todo "${task.title}" ` +
    `(Todoist task ${task.id}: ${task.url}; read its description and comments via the Todoist MCP) ` +
    `and check against the project's notes and code whether it is still current. Change nothing. ` +
    `End with one recommendation: close it, update it, or keep it. ` +
    answerIn(lang)
  );
}
