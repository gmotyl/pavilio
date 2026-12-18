import { useRef, useState, type DragEvent, type SyntheticEvent } from "react";
import { localISODate } from "../time/dateLocal";
import { RecurrenceDialog } from "./RecurrenceDialog";
import { TodoCard, type TodoCardProps } from "./TodoCard";
import { bucketOf, dropAction, type DueColumn } from "./dueColumns";
import { useMoveTodo, type MoveTodo, type TodoTask } from "./useTodoList";

/** The columns, left to right, with the hint an accepting column shows while a card is dragged. */
const COLUMNS: { column: DueColumn; title: string; hint?: string }[] = [
  { column: "overdue", title: "Overdue" },
  { column: "today", title: "Today", hint: "Drop: due today, time kept" },
  { column: "tomorrow", title: "Tomorrow", hint: "Drop: due tomorrow, time kept" },
  { column: "future", title: "Future" },
  { column: "other", title: "Other", hint: "Drop: remove the date" },
];

/**
 * A press on one of these is a card action, not a card drag. `dragstart` fires at the draggable
 * wrapper, never at the pressed control, so the wrapper decides from where the press began.
 * The title link opts out (draggable=false): a drag from the title moves the card.
 */
const ACTION_SELECTOR = 'button, a[href]:not([draggable="false"]), [role="menu"], [role^="menuitem"]';

/** The drag payload's type: the todo id, as plain text. */
const DRAG_TYPE = "text/plain";

interface Props {
  projectName: string;
  /** The todos in List order; each column keeps that order. */
  tasks: TodoTask[];
  /** Everything a card takes but its todo: the List view passes the same. */
  card: Omit<TodoCardProps, "task" | "projectName">;
}

/** The column's border and fill: none at rest, cues only while a card is dragged (mockup). */
function columnClass(drop: "ok" | "no" | undefined): string {
  if (drop === "ok") return "border-dashed border-(--accent) bg-(--accent-dim)";
  if (drop === "no") return "border-(--border-subtle) bg-(--bg-surface) opacity-55";
  return "border-(--border-subtle) bg-(--bg-surface)";
}

/**
 * The Columns view: todos by due day (Overdue, Today, Tomorrow, Future, Other) and native HTML5
 * drag & drop to reschedule. A drop asks `dropAction` what it means; Today and Tomorrow move the
 * todo, Other removes its date (after asking, for a recurring one), the rest take no drop. The
 * move is optimistic: a refused one puts the card back and leaves an alert on it.
 */
export function TodoColumns({ projectName, tasks, card }: Props) {
  // Per render, on the same clock `dropAction` reads, so a view left open past midnight
  // re-buckets on its next render.
  const today = localISODate();
  const { mutateAsync: move } = useMoveTodo(projectName);
  const [dragged, setDragged] = useState<TodoTask | null>(null);
  const [over, setOver] = useState<DueColumn | null>(null);
  const [confirm, setConfirm] = useState<TodoTask | null>(null);
  const [moveErrors, setMoveErrors] = useState<Record<string, string>>({});

  const setMoveError = (id: string, message: string | null) =>
    setMoveErrors((all) => {
      if (message === null) {
        if (!(id in all)) return all;
        const { [id]: _gone, ...rest } = all;
        return rest;
      }
      return { ...all, [id]: message };
    });

  const endDrag = () => {
    setDragged(null);
    setOver(null);
  };

  const runMove = (task: TodoTask, write: MoveTodo) => {
    setMoveError(task.id, null);
    move(write).catch((e: unknown) =>
      setMoveError(task.id, `Couldn't move "${task.title}": ${e instanceof Error ? e.message : String(e)}`),
    );
  };

  const accepts = (column: DueColumn) => dragged !== null && dropAction(dragged, column) !== "refuse";

  /** Whether the current press began on a card action; set on press, cleared on release. */
  const pressOnAction = useRef(false);
  const onPress = (e: SyntheticEvent) => {
    pressOnAction.current = e.target instanceof Element && e.target.closest(ACTION_SELECTOR) !== null;
  };
  const onRelease = () => {
    pressOnAction.current = false;
  };

  const onDragStart = (task: TodoTask) => (e: DragEvent<HTMLDivElement>) => {
    if (pressOnAction.current) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.setData(DRAG_TYPE, task.id);
    e.dataTransfer.effectAllowed = "move";
    setMoveError(task.id, null);
    setDragged(task);
  };

  const onDragOver = (column: DueColumn) => (e: DragEvent<HTMLElement>) => {
    if (!accepts(column)) return;
    // Accepting the drop: without preventDefault the browser refuses it.
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (over !== column) setOver(column);
  };

  const onDragLeave = (column: DueColumn) => (e: DragEvent<HTMLElement>) => {
    // Moving onto a child of the column is not leaving it.
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    if (over === column) setOver(null);
  };

  const onDrop = (column: DueColumn) => (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    const id = e.dataTransfer.getData(DRAG_TYPE) || dragged?.id;
    const task = tasks.find((t) => t.id === id);
    // The cues go on drop as well as on drag end: a card moved to another column remounts,
    // and its source element may never fire dragend.
    endDrag();
    if (!task) return;
    const action = dropAction(task, column);
    if (action === "refuse") return;
    if (action === "confirm-recurrence") setConfirm(task);
    else runMove(task, { id: task.id, day: action.day });
  };

  return (
    <>
      <div
        data-testid="todo-columns"
        data-dragging={dragged ? "true" : undefined}
        // Wraps rather than scrolls sideways: one column per row at 390px.
        className="grid grid-cols-[repeat(auto-fit,minmax(230px,1fr))] items-start gap-2.5"
      >
        {COLUMNS.map(({ column, title, hint }) => {
          const inColumn = tasks.filter((t) => bucketOf(t, today) === column);
          const drop = dragged ? (accepts(column) ? "ok" : "no") : undefined;
          return (
            <section
              key={column}
              data-testid={`todo-col-${column}`}
              data-drop={drop}
              data-over={drop === "ok" && over === column ? "true" : undefined}
              aria-label={title}
              onDragOver={onDragOver(column)}
              onDragEnter={onDragOver(column)}
              onDragLeave={onDragLeave(column)}
              onDrop={onDrop(column)}
              className={`flex min-w-0 min-h-[120px] flex-col gap-2 rounded-[10px] border p-2 ${columnClass(drop)}`}
            >
              <h3 className="mx-1 my-0.5 flex justify-between text-[13px] font-semibold text-(--text-secondary)">
                {title}
                <span data-testid="todo-col-count" className="font-normal text-(--text-tertiary)">
                  {inColumn.length}
                </span>
              </h3>
              {drop === "ok" && hint && (
                <p data-testid="todo-col-hint" className="mx-1 my-0 text-[11px] text-(--text-tertiary)">
                  {hint}
                </p>
              )}
              {inColumn.map((t) => (
                <div
                  key={t.id}
                  data-testid="todo-drag"
                  data-id={t.id}
                  draggable
                  onPointerDownCapture={onPress}
                  onMouseDownCapture={onPress}
                  onPointerUpCapture={onRelease}
                  onMouseUpCapture={onRelease}
                  onDragStart={onDragStart(t)}
                  onDragEnd={endDrag}
                  className="flex min-w-0 cursor-grab flex-col gap-1 active:cursor-grabbing"
                >
                  <TodoCard {...card} projectName={projectName} task={t} />
                  {moveErrors[t.id] && (
                    <p data-testid="todo-move-error" role="alert" className="mx-1 my-0 text-xs text-(--red)">
                      {moveErrors[t.id]}
                    </p>
                  )}
                </div>
              ))}
              {drop === "ok" && over === column && (
                <div
                  data-testid="todo-col-ghost"
                  aria-hidden="true"
                  className="h-[46px] rounded-lg border border-dashed border-(--accent) bg-(--accent-dim)"
                />
              )}
            </section>
          );
        })}
      </div>
      {confirm && (
        <RecurrenceDialog
          task={confirm}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const task = confirm;
            setConfirm(null);
            runMove(task, { id: task.id, day: "none", dropRecurrence: true });
          }}
        />
      )}
    </>
  );
}
