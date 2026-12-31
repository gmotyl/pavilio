import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { copyToClipboard } from "../../lib/clipboard";
import { preferences } from "../../preferences/declarations";
import type { TodoView } from "../../preferences/todo.preferences";
import { usePreference } from "../../preferences/usePreference";
import { RunAgentModal } from "./RunAgentModal";
import { plainRunLine, taskRunLine, todoAskObjective, todoGrillObjective, todoRunObjective } from "./runPrompt";
import { MODE_BUTTON, TodoCard, type RunMode, type TodoCardProps } from "./TodoCard";
import { TodoColumns } from "./TodoColumns";
import { todoistAddUrl } from "./todoistLinks";
import { taskTerminalName } from "./taskTerminalName";
import { getSessions, subscribeSessions } from "../terminal/sessionStore";
import type { SessionMeta } from "../terminal/useTerminalSessions";
import { useLaunchGate } from "./useLaunchGate";
import { useLaunchRun, useShowTerminal } from "./useLaunchRun";
import { useProjectLanguage } from "./useProjectLanguage";
import { useRunAgent } from "./useRunAgent";
import { TODOIST_SETUP_PROMPT } from "./todoPrompt";
import {
  TODO_UNCONFIGURED,
  useClaimTodo,
  useCloseTodo,
  useTodoList,
  useTodoProgress,
  type TodoListResponse,
  type TodoTask,
} from "./useTodoList";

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
          : TODO_UNCONFIGURED}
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
  projectName: string;
  list: OkList;
  view: TodoView;
  onView: (view: TodoView) => void;
  onRefresh: () => void;
  loading: boolean;
}

function Header({ projectName, list, view, onView, onRefresh, loading }: HeaderProps) {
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
      <a
        data-testid="todo-add"
        href={todoistAddUrl(projectName, list.writeSection)}
        className={`${BUTTON} bg-transparent no-underline`}
        aria-label="Add todo in Todoist"
        title="Add todo in Todoist"
      >
        +
      </a>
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

/** The tab's live sessions, from the shared session store (every project). */
function useLiveSessions(): SessionMeta[] {
  const [sessions, setSessions] = useState<SessionMeta[]>(getSessions);
  useEffect(() => subscribeSessions(setSessions), []);
  return sessions;
}

/**
 * Where focus goes when the agent window closes: the todo's Run caret, else (disabled by a pending
 * launch) the card's first link. Looked up at close, as the card may have been rendered anew in
 * another column or view by then.
 */
function cardFocus(tab: RefObject<HTMLElement | null>, taskId: string): RefObject<HTMLElement | null> {
  return {
    get current() {
      const cards = tab.current?.querySelectorAll<HTMLElement>("[data-task-id]") ?? [];
      const card = [...cards].find((c) => c.dataset.taskId === taskId);
      return (
        card?.querySelector<HTMLElement>('button[aria-haspopup="menu"]:enabled') ??
        card?.querySelector<HTMLElement>("a[href]") ??
        null
      );
    },
  };
}

/** The project's Todo tab: its todos from Todoist by the pavilio-todo convention. */
export function TodoTab({ projectName }: Props) {
  const { data, loading, error, refresh } = useTodoList(projectName);
  const { mutateAsync: close } = useCloseTodo(projectName);
  const { claim, claiming } = useClaimTodo(projectName);
  const onRefresh = () => void refresh();

  // Each Run menu item starts its own agent, on the same path as the Plans Run. Resolved here
  // once, not per card.
  const agents = {
    plain: useRunAgent(projectName, MODE_BUTTON.plain),
    goal: useRunAgent(projectName, MODE_BUTTON.goal),
    grill: useRunAgent(projectName, MODE_BUTTON.grill),
    ask: useRunAgent(projectName, MODE_BUTTON.ask),
  };
  // The open agent window. The tab renders it, as a card's menu closes under it.
  const tabRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<{
    project: string;
    mode: RunMode;
    returnFocus: RefObject<HTMLElement | null>;
  } | null>(null);
  const closeEditing = useCallback(() => setEditing(null), []);
  // It edits one project's agent, so it does not follow a switch to another.
  if (editing && editing.project !== projectName) setEditing(null);
  const launchRun = useLaunchRun(projectName);
  const showTerminal = useShowTerminal();
  const sessions = useLiveSessions();
  const [runError, setRunError] = useState<string | null>(null);
  // Per todo: a run that started but could not mark its todo in progress.
  const [cardAlerts, setCardAlerts] = useState<Record<string, string>>({});
  const setCardAlert = (id: string, message: string | null) =>
    setCardAlerts((all) => {
      if (message === null) {
        if (!(id in all)) return all;
        const { [id]: _gone, ...rest } = all;
        return rest;
      }
      return { ...all, [id]: message };
    });
  // One Run at a time, as in the Plans banner: while a launch is pending every Run is disabled.
  const gate = useLaunchGate();
  const { mutateAsync: progress } = useTodoProgress(projectName);
  /**
   * Starts a task terminal for `task` typing `line`: named after the todo (`prefix` for Grill and Ask),
   * linked to it, focused, and the todo then marked in progress. A label write that fails leaves
   * the terminal running and says so on the card.
   */
  const launchTask = (task: TodoTask, line: string | null, prefix = "") => {
    if (line === null) return;
    setRunError(null);
    setCardAlert(task.id, null);
    const taken = sessions.filter((s) => s.project === projectName).map((s) => s.name);
    const name = taskTerminalName(task.title, taken, prefix);
    gate.start(() =>
      launchRun(line, { name, todo: { project: projectName, taskId: task.id } }).then(
        () => {
          // Not awaited: the next launch need not wait for Todoist.
          progress({ id: task.id, on: true }).catch((e: unknown) =>
            setCardAlert(
              task.id,
              `The run started, but "${task.title}" is not marked in progress: ${e instanceof Error ? e.message : String(e)}`,
            ),
          );
        },
        (e: unknown) => setRunError(e instanceof Error ? e.message : String(e)),
      ),
    );
  };
  // Every todo prompt answers in the Project language.
  const { lang } = useProjectLanguage(projectName);
  const onRun = (task: TodoTask, mode: RunMode) => {
    const { launcher, blocked } = agents[mode];
    if (!launcher || blocked !== null) return;
    switch (mode) {
      case "goal":
        return launchTask(task, taskRunLine(launcher, todoRunObjective(projectName, task, lang)));
      case "grill":
        return launchTask(task, plainRunLine(launcher, todoGrillObjective(projectName, task, lang)), "🔥 ");
      case "ask":
        return launchTask(task, plainRunLine(launcher, todoAskObjective(projectName, task, lang)), "💡 ");
      default:
        return launchTask(task, plainRunLine(launcher, todoRunObjective(projectName, task, lang)));
    }
  };
  // The todo's live task terminal: the store's list, so the spinner follows it opening and closing.
  const liveSessionOf = (task: TodoTask) =>
    sessions.find((s) => s.todo?.project === projectName && s.todo.taskId === task.id);
  // The spinning Run: the todo's live task terminal, when one is open, is shown; nothing starts.
  const onShowRunning = (task: TodoTask) => {
    const live = liveSessionOf(task);
    if (!live) return false;
    showTerminal(live.project, live.id);
    return true;
  };
  // List or Columns, stored per machine.
  const [view, setView] = usePreference(preferences.todoView);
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
  const onClaim = (task: TodoTask) => {
    claim(task.id).catch((e: unknown) => {
      window.alert(`Couldn't add "${task.title}" to ${projectName}: ${e instanceof Error ? e.message : String(e)}`);
    });
  };

  // What every card takes but its todo: the same in both views.
  const card: Omit<TodoCardProps, "task" | "projectName"> = {
    agents,
    launching: gate.busy,
    onRun,
    onEditAgent: (task, mode) =>
      setEditing({ project: projectName, mode, returnFocus: cardFocus(tabRef, task.id) }),
    onClose,
    onClearProgress,
    runningOf: (task) => liveSessionOf(task) !== undefined,
    onShowRunning,
    alertOf: (task) => cardAlerts[task.id] ?? null,
    onClaim,
    claimingOf: (task) => claiming.includes(task.id),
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
        <Header projectName={projectName} list={data} view={view} onView={setView} onRefresh={onRefresh} loading={loading} />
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
    <div ref={tabRef} data-testid="todo-tab" data-project={projectName} className="text-sm">
      {body}
      {editing && (
        <RunAgentModal
          project={editing.project}
          button={MODE_BUTTON[editing.mode]}
          onClose={closeEditing}
          returnFocus={editing.returnFocus}
        />
      )}
    </div>
  );
}
