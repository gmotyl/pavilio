import { useCallback, useState } from "react";
import { copyToClipboard } from "../../lib/clipboard";
import { preferences, type StoryLanguage } from "../../preferences/declarations";
import type { TodoView } from "../../preferences/todo.preferences";
import { usePreference } from "../../preferences/usePreference";
import { plainRunLine, taskRunLine, todoAskObjective, todoRunObjective } from "./runPrompt";
import { TodoCard, type RunMode, type TodoCardProps } from "./TodoCard";
import { TodoColumns } from "./TodoColumns";
import { useLaunchGate } from "./useLaunchGate";
import { useLaunchRun } from "./useLaunchRun";
import { launcherBlockedReason, useProjectLauncher } from "./useProjectLauncher";
import { TODOIST_SETUP_PROMPT } from "./todoPrompt";
import { useCloseTodo, useTodoList, useTodoProgress, type TodoListResponse, type TodoTask } from "./useTodoList";

interface Props {
  projectName: string;
}

type OkList = Extract<TodoListResponse, { status: "ok" }>;

const BUTTON =
  "text-[12.5px] px-2.5 py-1 rounded-md border border-(--border-default) bg-(--bg-elevated) " +
  "text-(--text-primary) hover:bg-(--bg-hover) focus-visible:outline-2 focus-visible:outline-(--accent) " +
  "focus-visible:outline-offset-2 cursor-pointer disabled:opacity-50 disabled:cursor-default";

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

const VIEWS: { view: TodoView; label: string }[] = [
  { view: "list", label: "List" },
  { view: "columns", label: "Columns" },
];

interface HeaderProps {
  list: OkList;
  view: TodoView;
  onView: (view: TodoView) => void;
  onRefresh: () => void;
  loading: boolean;
}

function Header({ list, view, onView, onRefresh, loading }: HeaderProps) {
  return (
    <div data-testid="todo-header" className="flex flex-wrap items-center gap-x-2.5 gap-y-2 mb-3">
      <span data-testid="todo-source" className="text-[13px] text-(--text-tertiary)">
        Todoist · <b className="font-semibold text-(--text-primary)">Pavilio</b>
      </span>
      {list.warning && (
        <span data-testid="todo-warning" className="text-xs text-(--yellow)">
          ⚠ {list.warning}
        </span>
      )}
      <span className="flex-1" />
      <div
        role="group"
        aria-label="View"
        data-testid="todo-view"
        className="inline-flex overflow-hidden rounded-md border border-(--border-default)"
      >
        {VIEWS.map((v) => (
          <button
            key={v.view}
            data-testid={`todo-view-${v.view}`}
            type="button"
            aria-pressed={view === v.view}
            className="px-2.5 py-1 text-[13px] cursor-pointer bg-transparent text-(--text-secondary) hover:text-(--text-primary) aria-pressed:bg-(--bg-elevated) aria-pressed:text-(--text-primary) focus-visible:outline-2 focus-visible:outline-(--accent) focus-visible:-outline-offset-2"
            onClick={() => onView(v.view)}
          >
            {v.label}
          </button>
        ))}
      </div>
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
  const { data, loading, error, refresh } = useTodoList(projectName);
  const { mutateAsync: close } = useCloseTodo(projectName);
  const onRefresh = () => void refresh();

  // Run goes the same path as the Plans Run: the project's Agent CLI, its run line, useLaunchRun.
  const projectLauncher = useProjectLauncher(projectName);
  const runBlocked = launcherBlockedReason(projectLauncher);
  const launchRun = useLaunchRun(projectName);
  const [runError, setRunError] = useState<string | null>(null);
  // One Run at a time, as in the Plans banner: while a launch is pending every Run is disabled.
  const gate = useLaunchGate();
  const { launcher } = projectLauncher;
  const launch = (line: string | null) => {
    if (line === null) return;
    setRunError(null);
    gate.start(() =>
      launchRun(line).catch((e: unknown) => setRunError(e instanceof Error ? e.message : String(e))),
    );
  };
  // Both Run modes still send the objective inside the run loop, as the single Run did; the
  // plain-prompt Run comes with the linked task terminals.
  const onRun = (task: TodoTask, _mode: RunMode) => {
    if (launcher) launch(taskRunLine(launcher, todoRunObjective(projectName, task)));
  };
  const onAsk = (task: TodoTask, lang: StoryLanguage) => {
    if (launcher) launch(plainRunLine(launcher, todoAskObjective(projectName, task, lang)));
  };
  // The Ask language is the PR stories one: one choice for both.
  const [askLang, setAskLang] = usePreference(preferences.storyLanguage);
  // List or Columns, stored per machine.
  const [view, setView] = usePreference(preferences.todoView);
  const { mutateAsync: progress } = useTodoProgress(projectName);
  const onClearProgress = (task: TodoTask) => {
    progress({ id: task.id, on: false }).catch((e: unknown) => {
      window.alert(`Couldn't clear in progress on "${task.title}": ${e instanceof Error ? e.message : String(e)}`);
    });
  };
  const onClose = useCallback(
    (task: TodoTask) => {
      close(task.id).catch((e: unknown) => {
        window.alert(`Couldn't close "${task.title}": ${e instanceof Error ? e.message : String(e)}`);
      });
    },
    [close],
  );

  // What every card takes but its todo: the same in both views.
  const card: Omit<TodoCardProps, "task" | "projectName"> = {
    runBlocked,
    launching: gate.busy,
    askLang,
    onRun,
    onAsk,
    onAskLang: setAskLang,
    onClose,
    onClearProgress,
  };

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
        <Header list={data} view={view} onView={setView} onRefresh={onRefresh} loading={loading} />
        {error && <ErrorLine error={error} onRetry={onRefresh} />}
        {runError && (
          <p data-testid="todo-run-error" role="alert" className="mb-3 text-[13px] text-(--red)">
            Could not start the run: {runError}
          </p>
        )}
        {data.tasks.length === 0 ? (
          <EmptyState projectName={projectName} list={data} />
        ) : view === "columns" ? (
          <TodoColumns projectName={projectName} tasks={data.tasks} card={card} />
        ) : (
          <div data-testid="todo-list" className="flex flex-col gap-2">
            {data.tasks.map((t) => (
              <TodoCard key={t.id} {...card} projectName={projectName} task={t} />
            ))}
          </div>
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
