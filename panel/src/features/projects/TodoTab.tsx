import { useCallback, useState } from "react";
import { Tag } from "lucide-react";
import { copyToClipboard } from "../../lib/clipboard";
import { taskRunLine, todoRunObjective } from "./runPrompt";
import { useLaunchGate } from "./useLaunchGate";
import { useLaunchRun } from "./useLaunchRun";
import { launcherBlockedReason, useProjectLauncher } from "./useProjectLauncher";
import { TODOIST_SETUP_PROMPT } from "./todoPrompt";
import {
  fetchTodoComments,
  useTodo,
  type TodoComment,
  type TodoListResponse,
  type TodoTask,
} from "./useTodo";

interface Props {
  projectName: string;
}

type OkList = Extract<TodoListResponse, { status: "ok" }>;

const BUTTON =
  "text-[12.5px] px-2.5 py-1 rounded-md border border-(--border-default) bg-(--bg-elevated) " +
  "text-(--text-primary) hover:bg-(--bg-hover) focus-visible:outline-2 focus-visible:outline-(--accent) " +
  "focus-visible:outline-offset-2 cursor-pointer disabled:opacity-50 disabled:cursor-default";

/** The priority dot's colour: p1 red, p2 amber, p3 blue, p4 grey. */
const PRIORITY_COLOR: Record<TodoTask["priority"], string> = {
  1: "var(--red)",
  2: "var(--accent)",
  3: "var(--blue)",
  4: "var(--text-tertiary)",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A datetime with a zone designator (`Z` or an offset): its calendar day is the local one. */
const ZONED_DATETIME = /T.*(?:Z|[+-]\d{2}:?\d{2})$/i;

/** The `YYYY-MM-DD` day of a due date: zoned datetimes in local time, others as written. */
function dueDay(date: string): string {
  const parsed = ZONED_DATETIME.test(date) ? new Date(date) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) return date;
  const pad2 = (n: number) => String(n).padStart(2, "0");
  return `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}-${pad2(parsed.getDate())}`;
}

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

function DueLabel({ due }: { due: TodoTask["due"] }) {
  if (!due) return <span data-testid="todo-due">No date</span>;
  const color = due.isOverdue ? "var(--red)" : due.isToday ? "var(--green)" : undefined;
  return (
    <span data-testid="todo-due" style={color ? { color } : undefined}>
      {due.isToday ? "Today" : shortDate(due.date)}
      {due.time ? ` ${due.time}` : ""}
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
    <div data-testid="todo-comments" className="basis-full pl-5.5 text-[13px]">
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
            <li
              key={i}
              data-testid="todo-comment"
              className="border-l-2 border-(--border-default) pl-2.5"
            >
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

/** The row's comments: fetched on the first expand and kept; a failed fetch is retried on the next. */
function useRowComments(projectName: string, id: string) {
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

interface RowProps {
  projectName: string;
  task: TodoTask;
  /** Why Run is disabled (the Plans Run hint), or null when the launcher is ready. */
  runBlocked: string | null;
  /** A Run is still starting: every Run waits for it. */
  launching: boolean;
  onRun: (task: TodoTask) => void;
  onClose: (task: TodoTask) => void;
}

function TodoRow({ projectName, task, runBlocked, launching, onRun, onClose }: RowProps) {
  const firstLine = task.description.split("\n")[0]?.trim() ?? "";
  const comments = useRowComments(projectName, task.id);
  return (
    <li
      data-testid="todo-row"
      className="flex flex-wrap gap-x-3 gap-y-1.5 items-start px-3 py-2.5 border-t border-(--border-subtle) first:border-t-0 hover:bg-(--bg-hover)"
    >
      <span
        data-testid="todo-prio"
        title={`Priority ${task.priority}`}
        className="flex-none w-2.5 h-2.5 mt-1.5 rounded-full border-2"
        style={{ borderColor: PRIORITY_COLOR[task.priority] }}
      />
      <div className="flex-[1_1_260px] min-w-0">
        <div data-testid="todo-title" className="font-medium text-(--text-primary)">
          {task.title}
        </div>
        <div data-testid="todo-desc" className="truncate text-[13px] text-(--text-secondary)">
          {firstLine || "—"}
        </div>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 mt-0.5 text-xs text-(--text-tertiary)">
          <DueLabel due={task.due} />
          <span data-testid="todo-section">{task.section}</span>
          {task.labels.map((label) => (
            // Todoist style: tag icon + name in the label's colour; neutral when it has none.
            <span
              key={label.name}
              data-testid="todo-label"
              className={`inline-flex items-center gap-1 ${label.color ? "" : "px-1.5 rounded-[10px] bg-(--bg-elevated) border border-(--border-default) text-(--text-secondary)"}`}
              style={label.color ? { color: label.color } : undefined}
            >
              <Tag aria-hidden="true" className="w-3 h-3 flex-none" />
              {label.name}
            </span>
          ))}
          {/* Always offered: Todoist's note_count can be 0 while the task has comments. */}
          <button
            type="button"
            data-testid="todo-comments-toggle"
            aria-expanded={comments.expanded}
            title={comments.expanded ? "Hide comments" : "Show comments"}
            className="cursor-pointer text-(--text-tertiary) hover:text-(--text-primary) focus-visible:outline-2 focus-visible:outline-(--accent)"
            onClick={comments.toggle}
          >
            {task.commentCount > 0 ? `💬 ${task.commentCount}` : "💬"}
          </button>
        </div>
      </div>
      {/* At ≤520px the actions take their own line, right-aligned (mockup). */}
      <div data-testid="todo-actions" className="flex flex-none gap-1.5 max-[520px]:w-full max-[520px]:justify-end">
        <button
          type="button"
          data-testid="todo-run"
          className={`${BUTTON} bg-(--accent-dim) border-(--accent) text-(--accent)`}
          disabled={runBlocked !== null || launching}
          title={runBlocked ?? undefined}
          onClick={() => onRun(task)}
        >
          ▶ Run
        </button>
        <button
          type="button"
          data-testid="todo-close"
          className={`${BUTTON} text-(--green)`}
          onClick={() => onClose(task)}
        >
          ✓ Close
        </button>
        {/* Todoist stays the editor: Open is where a todo is changed. */}
        <a
          data-testid="todo-open"
          href={task.url}
          target="_blank"
          rel="noopener"
          className={`${BUTTON} inline-block no-underline`}
        >
          Open ↗
        </a>
      </div>
      {comments.expanded && <CommentList comments={comments.comments} error={comments.error} />}
    </li>
  );
}

function EmptyState({ projectName, list }: { projectName: string; list: OkList }) {
  const { writeSection } = list;
  return (
    <div
      data-testid="todo-empty"
      className="px-3 py-7 text-center text-(--text-secondary) border border-dashed border-(--border-default) rounded-md"
    >
      <p className="my-1 mx-auto max-w-[60ch]">
        <b className="text-(--text-primary)">No todos for {projectName}.</b>
      </p>
      <p className="my-1 mx-auto max-w-[60ch]">
        Add one in Todoist under the{" "}
        <code data-testid="todo-empty-section" className="text-(--accent)">
          {writeSection}
        </code>{" "}
        section with a{" "}
        <code data-testid="todo-empty-prefix" className="text-(--accent)">
          [{projectName}]
        </code>{" "}
        title prefix. Skills such as pavilio-note do this for you.
      </p>
      <p className="mt-3">
        <a
          href={list.sectionUrl}
          target="_blank"
          rel="noopener"
          className={`${BUTTON} inline-block no-underline`}
        >
          Open section in Todoist ↗
        </a>
      </p>
    </div>
  );
}

function IntegrationNotice({
  rejected,
  onRefresh,
  loading,
}: {
  rejected: boolean;
  onRefresh: () => void;
  loading: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyToClipboard(TODOIST_SETUP_PROMPT)) setCopied(true);
  };
  return (
    <div
      data-testid="todo-notice"
      role="status"
      className="border border-(--accent) bg-(--accent-dim) rounded-md px-3.5 py-3 max-w-[78ch]"
    >
      {rejected && <p className="my-1 font-semibold text-(--red)">The key was rejected</p>}
      <h3 className="m-0 mb-1 text-sm font-semibold text-(--accent)">Todoist is a required integration</h3>
      <p className="my-1">
        The Todo tab and skills such as pavilio-note, pavilio-session-end and pavilio-manager read and write your
        todos through the Todoist MCP server.{" "}
        {rejected
          ? "Todoist refused the API key configured in this workspace."
          : "No Todoist MCP with an API key is configured in this workspace."}
      </p>
      <p className="my-1">Paste this into an agent terminal to set it up:</p>
      <pre
        data-testid="todo-setup-prompt"
        className="mt-2.5 mb-2 px-3 py-2.5 bg-(--bg-base) border border-(--border-default) rounded-md whitespace-pre-wrap font-mono text-[12.5px] leading-normal text-(--text-primary)"
      >
        {TODOIST_SETUP_PROMPT}
      </pre>
      <div className="flex gap-2">
        <button type="button" data-testid="todo-copy-prompt" className={BUTTON} onClick={copy}>
          {copied ? "Copied" : "Copy prompt"}
        </button>
        {/* A key added later loads without a panel restart. */}
        <button
          type="button"
          data-testid="todo-notice-refresh"
          className={BUTTON}
          onClick={onRefresh}
          disabled={loading}
          aria-label="Refresh"
        >
          ↻ Refresh
        </button>
      </div>
    </div>
  );
}

function Header({ list, onRefresh, loading }: { list: OkList; onRefresh: () => void; loading: boolean }) {
  return (
    <div data-testid="todo-header" className="flex flex-wrap items-center gap-x-3 gap-y-2 mb-3">
      <span data-testid="todo-source" className="text-[13px] text-(--text-secondary)">
        Todoist · <b className="font-semibold text-(--text-primary)">Pavilio</b>
      </span>
      {list.sections.map((s) => (
        <span
          key={s}
          data-testid="todo-chip"
          className="text-xs px-2 py-px rounded-[10px] bg-(--bg-elevated) border border-(--border-default) text-(--text-secondary)"
        >
          {s}
        </span>
      ))}
      {list.warning && (
        <span data-testid="todo-warning" className="text-xs text-(--yellow)">
          ⚠ {list.warning}
        </span>
      )}
      <span className="flex-1" />
      <button
        type="button"
        data-testid="todo-refresh"
        className={`${BUTTON} bg-transparent`}
        onClick={onRefresh}
        disabled={loading}
        aria-label="Refresh"
      >
        ↻ Refresh
      </button>
    </div>
  );
}

function ErrorLine({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <p data-testid="todo-error" role="alert" className="flex items-center gap-2 mb-3 text-[13px] text-(--red)">
      <span className="truncate">Couldn't load todos: {error}</span>
      <button type="button" data-testid="todo-retry" className={BUTTON} onClick={onRetry}>
        Retry
      </button>
    </p>
  );
}

/** The project's Todo tab: its todos from Todoist by the pavilio-todo convention. */
export function TodoTab({ projectName }: Props) {
  const { data, loading, error, refresh, close } = useTodo(projectName);
  const onRefresh = () => void refresh();

  // Run goes the same path as the Plans Run: the project's Agent CLI, its run line, useLaunchRun.
  const projectLauncher = useProjectLauncher(projectName);
  const runBlocked = launcherBlockedReason(projectLauncher);
  const launchRun = useLaunchRun(projectName);
  const [runError, setRunError] = useState<string | null>(null);
  // One Run at a time, as in the Plans banner: while a launch is pending every Run is disabled.
  const gate = useLaunchGate();
  const { launcher } = projectLauncher;
  const onRun = (task: TodoTask) => {
    if (!launcher) return;
    const line = taskRunLine(launcher, todoRunObjective(projectName, task));
    if (line === null) return;
    setRunError(null);
    gate.start(() =>
      launchRun(line).catch((e: unknown) => setRunError(e instanceof Error ? e.message : String(e))),
    );
  };
  const onClose = useCallback(
    (task: TodoTask) => {
      close(task.id).catch((e: unknown) => {
        window.alert(`Couldn't close "${task.title}": ${e instanceof Error ? e.message : String(e)}`);
      });
    },
    [close],
  );

  let body;
  if (!data) {
    body = error ? (
      <ErrorLine error={error} onRetry={onRefresh} />
    ) : (
      <p className="text-[13px] text-(--text-tertiary)">Loading todos…</p>
    );
  } else if (data.status !== "ok") {
    body = (
      <>
        {error && <ErrorLine error={error} onRetry={onRefresh} />}
        <IntegrationNotice rejected={data.status === "rejected"} onRefresh={onRefresh} loading={loading} />
      </>
    );
  } else {
    body = (
      <>
        <Header list={data} onRefresh={onRefresh} loading={loading} />
        {error && <ErrorLine error={error} onRetry={onRefresh} />}
        {runError && (
          <p data-testid="todo-run-error" role="alert" className="mb-3 text-[13px] text-(--red)">
            Could not start the run: {runError}
          </p>
        )}
        {data.tasks.length === 0 ? (
          <EmptyState projectName={projectName} list={data} />
        ) : (
          <ul className="list-none m-0 p-0 border border-(--border-subtle) rounded-md">
            {data.tasks.map((t) => (
              <TodoRow
                key={t.id}
                projectName={projectName}
                task={t}
                runBlocked={runBlocked}
                launching={gate.busy}
                onRun={onRun}
                onClose={onClose}
              />
            ))}
          </ul>
        )}
      </>
    );
  }

  return (
    <div data-testid="todo-tab" data-project={projectName} className="text-sm">
      {body}
    </div>
  );
}
