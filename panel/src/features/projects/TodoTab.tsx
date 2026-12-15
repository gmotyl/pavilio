import { useState } from "react";
import { copyToClipboard } from "../../lib/clipboard";
import { TODOIST_SETUP_PROMPT, useTodo, type TodoListResponse, type TodoTask } from "./useTodo";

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

/** `2026-12-14` (or a datetime on that day) → `Dec 14`; anything unparseable stays as sent. */
function shortDate(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return m && month ? `${month} ${Number(m[3])}` : date;
}

function DueLabel({ due }: { due: TodoTask["due"] }) {
  if (!due) return <span data-testid="todo-due">No date</span>;
  const color = due.isOverdue ? "var(--red)" : due.isToday ? "var(--green)" : undefined;
  return (
    <span data-testid="todo-due" style={color ? { color } : undefined}>
      {due.isToday ? "Today" : shortDate(due.date)}
    </span>
  );
}

function TodoRow({ task }: { task: TodoTask }) {
  const firstLine = task.description.split("\n")[0]?.trim() ?? "";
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
        <div className="flex gap-2.5 mt-0.5 text-xs text-(--text-tertiary)">
          <DueLabel due={task.due} />
          <span data-testid="todo-section">{task.section}</span>
        </div>
      </div>
      {/* At ≤520px the actions take their own line, right-aligned (mockup). */}
      <div data-testid="todo-actions" className="flex flex-none gap-1.5 max-[520px]:w-full max-[520px]:justify-end">
        <button
          type="button"
          data-testid="todo-run"
          className={`${BUTTON} bg-(--accent-dim) border-(--accent) text-(--accent)`}
        >
          ▶ Run
        </button>
        <button type="button" data-testid="todo-close" className={`${BUTTON} text-(--green)`}>
          ✓ Close
        </button>
        <button type="button" data-testid="todo-open" className={BUTTON}>
          Open ↗
        </button>
      </div>
    </li>
  );
}

/** Todoist's search for the write section; the list response carries no section id to link to. */
function sectionSearchUrl(section: string): string {
  return `https://app.todoist.com/app/search/${encodeURIComponent(`#Pavilio & /${section}`)}`;
}

function EmptyState({ projectName, writeSection }: { projectName: string; writeSection: string }) {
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
          href={sectionSearchUrl(writeSection)}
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
  const { data, loading, error, refresh } = useTodo(projectName);
  const onRefresh = () => void refresh();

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
        {data.tasks.length === 0 ? (
          <EmptyState projectName={projectName} writeSection={data.writeSection} />
        ) : (
          <ul className="list-none m-0 p-0 border border-(--border-subtle) rounded-md">
            {data.tasks.map((t) => (
              <TodoRow key={t.id} task={t} />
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
