import { useState } from "react";
import type { RunButton } from "../../preferences/declarations";
import { todoistTaskUrl } from "./todoistLinks";
import { IN_PROGRESS_LABEL } from "../../../shared/api/todo-labels";
import MarkdownRenderer from "../markdown/MarkdownRenderer";
import { SplitButton, type SplitItem } from "./SplitButton";
import { dueDay } from "./dueColumns";
import { agentLine, RUN_BUTTON_NAMES, type ResolvedRunAgent } from "./useRunAgent";
import { fetchTodoComments, type TodoComment, type TodoTask } from "./useTodoList";

/**
 * What a Run menu item starts: the todo as a plain prompt, inside the launcher's run loop, a
 * pavilio-grill design session, or an Ask that explains and changes nothing.
 */
export type RunMode = "plain" | "goal" | "grill" | "ask";

/** The run button whose agent each mode starts. */
export const MODE_BUTTON: Record<RunMode, RunButton> = {
  plain: "todo.run",
  goal: "todo.goal",
  grill: "todo.grill",
  ask: "todo.ask",
};

/** A card button, padding aside: neutral at rest (mockup). */
const BTN =
  "inline-flex items-center gap-1.5 text-[13px] py-1 rounded-md border border-(--border-default) " +
  "bg-transparent text-(--text-secondary) whitespace-nowrap no-underline cursor-pointer " +
  "focus-visible:outline-2 focus-visible:outline-(--accent) focus-visible:outline-offset-2 " +
  "disabled:opacity-50 disabled:cursor-default";

/** A neutral button's hover: lighter, not coloured. */
const HOVER = "hover:bg-(--bg-hover) hover:text-(--text-primary)";

/** Run's two parts tint yellow while either is hovered or keyboard-focused, never at rest or disabled. */
const RUN_TINT =
  "enabled:group-hover:bg-(--yellow-dim) enabled:group-hover:border-(--yellow) enabled:group-hover:text-(--yellow) " +
  "enabled:group-has-[:focus-visible]:bg-(--yellow-dim) enabled:group-has-[:focus-visible]:border-(--yellow) " +
  "enabled:group-has-[:focus-visible]:text-(--yellow)";

/** `✕` tints red on hover or keyboard focus, never at rest. */
const CLOSE_TINT =
  "hover:bg-(--red-dim) hover:border-(--red) hover:text-(--red) " +
  "focus-visible:bg-(--red-dim) focus-visible:border-(--red) focus-visible:text-(--red)";

/**
 * The description's compact markdown (mockup): the renderer's `prose` would set 16px / 1.75,
 * 1.25em paragraph and list margins and backticks around inline code. These descendant
 * overrides outrank its `:where()` rules and keep the card's 13px secondary text.
 */
export const DESC_COMPACT = [
  "[&_.prose]:text-[13px]",
  "[&_.prose]:leading-normal",
  "[&_.prose]:text-(--text-secondary)",
  "[&_p]:my-1",
  "[&_ul]:my-1",
  "[&_ol]:my-1",
  "[&_ul]:pl-[18px]",
  "[&_ol]:pl-[18px]",
  "[&_li]:my-0.5",
  "[&_a]:text-(--accent)",
  "[&_code]:before:content-none",
  "[&_code]:after:content-none",
  "[&_code]:font-normal",
  "[&_code]:text-[12px]",
  "[&_code]:px-1",
  "[&_code]:rounded",
  "[&_code]:bg-(--bg-elevated)",
  "[&_pre_code]:bg-transparent",
  "[&_pre_code]:p-0",
].join(" ");

/** A label without a colour, and the `group` badge: a neutral chip (mockup). */
const NEUTRAL_CHIP = "px-1.5 rounded-[10px] bg-(--bg-elevated) border border-(--border-default) text-(--text-secondary)";

/** Long words and URLs wrap instead of widening the card (390px). */
const WRAP = "break-words [overflow-wrap:anywhere]";

/** The priority dot's colour: p1 red, p2 amber, p3 blue, p4 grey. */
const PRIORITY_COLOR: Record<TodoTask["priority"], string> = {
  1: "var(--red)",
  2: "var(--accent)",
  3: "var(--blue)",
  4: "var(--text-tertiary)",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * `2026-12-14` (or a datetime on that day) → `Dec 14`, with the year (`Dec 14, 2025`) when it is
 * not the current one; anything unparseable stays as sent.
 */
function shortDate(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dueDay(date));
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  if (!m || !month) return date;
  const day = `${month} ${Number(m[3])}`;
  return Number(m[1]) === new Date().getFullYear() ? day : `${day}, ${m[1]}`;
}

/** The due: date and time, coloured red overdue and green today, with the recurrence when it repeats. */
function DueLabel({ task }: { task: TodoTask }) {
  const { due } = task;
  if (!due) return <span data-testid="todo-due">No date</span>;
  const color = due.isOverdue ? "var(--red)" : due.isToday ? "var(--green)" : undefined;
  return (
    <span data-testid="todo-due" style={color ? { color } : undefined}>
      {due.isToday ? "Today" : shortDate(due.date)}
      {due.time ? ` ${due.time}` : ""}
      {task.recurring && due.string ? ` · ${due.string}` : ""}
    </span>
  );
}

/** `2026-12-14T09:30:00Z` → a short local date and time; anything unparseable stays as sent. */
function commentTime(postedAt: string): string {
  const d = new Date(postedAt);
  if (Number.isNaN(d.getTime())) return postedAt;
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** A todo's comments, read-only: author (when known), time, content. */
function CommentList({ comments, error }: { comments: TodoComment[] | null; error: string | null }) {
  return (
    <div data-testid="todo-comments" className="col-start-2 text-[13px]">
      {error ? (
        <p role="alert" className="my-1 text-(--red)">
          Couldn't load comments: {error}
        </p>
      ) : comments === null ? (
        <p className="my-1 text-(--text-tertiary)">Loading comments…</p>
      ) : comments.length === 0 ? (
        <p className="my-1 text-(--text-tertiary)">No comments.</p>
      ) : (
        <ul className="list-none m-0 p-0 flex flex-col gap-2">
          {comments.map((c, i) => (
            <li key={i} data-testid="todo-comment" className="border-l-2 border-(--border-default) pl-2.5">
              <div className="flex gap-2 text-xs text-(--text-tertiary)">
                {c.author && (
                  <span data-testid="todo-comment-author" className="font-medium text-(--text-secondary)">
                    {c.author}
                  </span>
                )}
                <time data-testid="todo-comment-time" dateTime={c.postedAt}>
                  {commentTime(c.postedAt)}
                </time>
              </div>
              <div data-testid="todo-comment-content" className="whitespace-pre-wrap text-(--text-primary)">
                {c.content}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The card's comments: fetched on the first expand and kept; a failed fetch is retried on the next. */
function useCardComments(projectName: string, id: string) {
  const [expanded, setExpanded] = useState(false);
  const [comments, setComments] = useState<TodoComment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const toggle = () => {
    const next = !expanded;
    setExpanded(next);
    if (!next || comments !== null || loading) return;
    setError(null);
    setLoading(true);
    fetchTodoComments(projectName, id)
      .then(setComments, (e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  };
  return { expanded, comments, error, toggle };
}

export interface TodoCardProps {
  projectName: string;
  task: TodoTask;
  /** The agent each mode starts, and why it cannot when it is blocked. */
  agents: Record<RunMode, Pick<ResolvedRunAgent, "override" | "summary" | "blocked">>;
  /** A launch is still starting: every Run waits for it. */
  launching: boolean;
  onRun: (task: TodoTask, mode: RunMode) => void;
  /** A menu item's pencil: opens the window that edits the mode's agent, outside the menu. */
  onEditAgent: (task: TodoTask, mode: RunMode) => void;
  onClose: (task: TodoTask) => void;
  onClearProgress: (task: TodoTask) => void;
  /**
   * Whether a live task terminal is linked to the todo: only then does Run spin, whatever its
   * labels say, so the board shows which todos are open in terminals.
   */
  runningOf?: (task: TodoTask) => boolean;
  /**
   * The spinning Run's click: shows the todo's live task terminal and returns true, or returns
   * false when it has none (it just closed), and the Run menu opens instead.
   */
  onShowRunning?: (task: TodoTask) => boolean;
  /** An alert to show on the card, e.g. a run whose todo could not be marked in progress. */
  alertOf?: (task: TodoTask) => string | null;
  /** `Add to <project>` on a group todo: claims it for the project. */
  onClaim?: (task: TodoTask) => void;
  /** Whether the todo's claim is in flight: its Add button waits for it. */
  claimingOf?: (task: TodoTask) => boolean;
}

/** One todo, the same in the List and the Columns view (mockup). */
export function TodoCard({
  projectName,
  task,
  agents,
  launching,
  onRun,
  onEditAgent,
  onClose,
  onClearProgress,
  runningOf,
  onShowRunning,
  alertOf,
  onClaim,
  claimingOf,
}: TodoCardProps) {
  const comments = useCardComments(projectName, task.id);
  const labelled = task.labels.some((l) => l.name === IN_PROGRESS_LABEL);
  // The spinner means a live linked terminal, not the label: a label left behind by a closed
  // terminal gives a plain Run, and a terminal whose label write failed still spins.
  const running = runningOf?.(task) ?? false;
  const alert = alertOf?.(task) ?? null;
  const group = task.scope === "group";
  /** An item that starts `mode`; `does` says what its name does not, as a tooltip on the name. */
  const runItem = (mode: RunMode, label: string, { key = mode, does }: { key?: string; does?: string } = {}): SplitItem => {
    const blocked = agents[mode].blocked ?? undefined;
    return {
      key,
      // A blocked item's tooltip is its reason, so the name has none over it.
      label: <span title={blocked === undefined ? does : undefined}>{label}</span>,
      agent: agentLine(agents[mode]),
      blocked,
      onSelect: () => onRun(task, mode),
      onEdit: {
        label: `Edit ${RUN_BUTTON_NAMES[MODE_BUTTON[mode]]}'s agent`,
        run: () => onEditAgent(task, mode),
      },
    };
  };
  const runItems: SplitItem[] = [
    ...(running
      ? [runItem("plain", "Run again", { key: "again" })]
      : [
          runItem("plain", "▶ Run", { does: "plain prompt" }),
          runItem("goal", "◎ Run with /goal", { does: "launcher run loop" }),
        ]),
    runItem("grill", "🔥 Grill", { does: "design first" }),
    runItem("ask", "💡 Ask", { does: "explain, change nothing" }),
    ...(labelled ? [{ key: "clear", label: "Clear in progress", onSelect: () => onClearProgress(task) }] : []),
  ];
  return (
    <article
      data-testid="todo-row"
      data-task-id={task.id}
      className="grid grid-cols-[12px_minmax(0,1fr)] gap-x-2.5 gap-y-1 px-3 py-2.5 rounded-lg border border-(--border-subtle) bg-(--bg-surface)"
    >
      <span
        data-testid="todo-prio"
        title={`Priority ${task.priority}`}
        className="w-2.5 h-2.5 mt-1.5 rounded-full border-2"
        style={{ borderColor: PRIORITY_COLOR[task.priority] }}
      />
      <div data-testid="todo-title" className={`font-semibold text-(--text-primary) ${WRAP}`}>
        {/* The title opens the task in the Todoist app; Open stays the web link. Not draggable:
            a drag from the title moves the card in Columns, not the URL. */}
        <a data-testid="todo-title-link" href={todoistTaskUrl(task.id)} draggable={false} className="text-inherit no-underline hover:underline">
          {task.title}
        </a>
      </div>
      {task.description.trim() && (
        <div
          data-testid="todo-desc"
          className={`col-start-2 min-w-0 max-w-[80ch] text-[13px] text-(--text-secondary) ${WRAP} ${DESC_COMPACT}`}
        >
          {/* Todoist text: links resolve against the task and open outside the panel. */}
          <MarkdownRenderer content={task.description} untrusted={{ linkBase: task.url }} />
        </div>
      )}
      <div className="col-start-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-(--text-tertiary)">
        <DueLabel task={task} />
        {task.labels.map((label) => (
          // Mockup: a `◆` and the name in the label's colour; a neutral chip when it has none.
          <span
            key={label.name}
            data-testid="todo-label"
            className={`inline-flex items-center gap-[3px] ${label.color ? "" : NEUTRAL_CHIP}`}
            style={label.color ? { color: label.color } : undefined}
          >
            <span aria-hidden="true" data-testid="todo-label-glyph">
              ◆
            </span>
            {label.name}
          </span>
        ))}
        {group && (
          // A todo of every group member, not yet this project's own.
          <span data-testid="todo-group-badge" className={`inline-flex items-center ${NEUTRAL_CHIP}`}>
            group
          </span>
        )}
        {task.commentCount > 0 && (
          <button
            type="button"
            data-testid="todo-comments-toggle"
            aria-expanded={comments.expanded}
            title={comments.expanded ? "Hide comments" : "Show comments"}
            className="cursor-pointer text-(--text-tertiary) hover:text-(--text-primary) focus-visible:outline-2 focus-visible:outline-(--accent)"
            onClick={comments.toggle}
          >
            💬 {task.commentCount}
          </button>
        )}
      </div>
      <div data-testid="todo-actions" className="col-start-2 flex flex-wrap gap-1.5 mt-1.5">
        <SplitButton
          testId="todo-run"
          main={
            running ? (
              <>
                <span
                  data-testid="todo-run-spinner"
                  aria-hidden="true"
                  className="w-3 h-3 rounded-full border-2 border-(--yellow-dim) border-t-(--yellow) animate-spin motion-reduce:animate-none motion-reduce:border-r-(--yellow)"
                />
                Running
              </>
            ) : (
              "▶ Run"
            )
          }
          // Running, the main part shows the live task terminal, else (it just closed) opens the menu.
          onMain={running ? () => onShowRunning?.(task) ?? false : () => onRun(task, "plain")}
          caretLabel="More run options"
          menuLabel="Run"
          items={runItems}
          disabled={launching}
          // Running, the main part starts nothing, so a blocked agent does not stop it.
          mainBlocked={running ? undefined : (agents.plain.blocked ?? undefined)}
          title={running ? "Running in a terminal" : undefined}
          partClass={`${BTN} ${RUN_TINT}`}
        />
        {group && (
          <button
            type="button"
            data-testid="todo-claim"
            className={`${BTN} px-2.5 ${HOVER}`}
            disabled={claimingOf?.(task) ?? false}
            onClick={() => onClaim?.(task)}
          >
            <span aria-hidden="true">+</span> Add to {projectName}
          </button>
        )}
        <button
          type="button"
          data-testid="todo-close"
          aria-label="Close task"
          title="Close task"
          className={`${BTN} px-2 ${CLOSE_TINT}`}
          onClick={() => onClose(task)}
        >
          ✕
        </button>
        {/* Todoist stays the editor: Open is where a todo is changed. */}
        <a
          data-testid="todo-open"
          href={task.url}
          target="_blank"
          rel="noopener"
          className={`${BTN} px-2.5 ${HOVER}`}
        >
          ↗ Open
        </a>
      </div>
      {alert && (
        <p data-testid="todo-card-alert" role="alert" className={`col-start-2 my-0 text-xs text-(--red) ${WRAP}`}>
          {alert}
        </p>
      )}
      {comments.expanded && <CommentList comments={comments.comments} error={comments.error} />}
    </article>
  );
}
