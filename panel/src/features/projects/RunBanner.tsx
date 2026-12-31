import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Archive, CheckCircle2, ChevronDown, ChevronRight, Play } from "lucide-react";

import { preferences, type TerminalLauncher } from "../../preferences/declarations";
import { usePreference } from "../../preferences/usePreference";
import { AgentPencil } from "./AgentPencil";
import {
  ObjectiveField,
  ObjectiveOverrideMarker,
  useObjectiveTemplate,
  type ObjectiveFieldHandle,
} from "./ObjectiveField";
import { resolveObjective, runLineParts, takesPrompt } from "./runPrompt";
import type { TaskListStatus } from "./taskList";
import { useLaunchGate, type LaunchGate } from "./useLaunchGate";
import { NO_LAUNCHER_TEXT } from "./useProjectLauncher";
import { useRunAgent } from "./useRunAgent";

/**
 * The banner above a change's `tasks.md`. Once every box is checked it is the
 * DONE banner ({@link DoneBanner}): a check, the count and a full bar, and
 * nothing to run or collapse.
 *
 * While boxes are unchecked it is the run banner: how much is left, which agent a run would start,
 * and the objective it would start with — shown RESOLVED, so what is read is what is sent.
 *
 * Run and Archive each start their own agent ({@link useRunAgent}): the
 * button's override, edited with the pencil joined to it, else the project's
 * default agent, chosen on the project's Overview. `via <agent>`, a link to
 * that Overview, names Run's agent, or Archive's on the done banner.
 *
 * The objective is a saved field ({@link ObjectiveField}): an edit becomes
 * this project's objective when the box loses focus, and a Run while it still
 * has focus saves first and sends what was typed. The workspace default is
 * edited in Settings; the banner writes only the project's override.
 *
 * The launcher's line is drawn around the objective, dimmed and never
 * editable: `command [flag] '` and the rest of its RESOLVED run loop
 * (`resolveRunLoop`), so a list saved before the run loop existed, or one
 * holding PR #131's whole-line defaults, draws what it will send. It belongs
 * to the launcher entry, not to the template, and it redraws when Run's agent
 * changes. A run loop with no `{prompt}` sends no
 * objective, so the field is disabled and says so rather than being dropped
 * silently.
 *
 * An agent can be blocked: its launcher is gone, or its run loop is a whole
 * command line (it starts with the command's own word), which would spawn the
 * CLI inside its own argument. Then a note says why and where to fix it, and
 * that button does nothing; for Run the note takes the wrapper's place and ⌘↵
 * is off too. The other button and both pencils keep working.
 *
 * Collapse is one remembered toggle for every change (`plansBannerExpanded`),
 * and the collapsed row keeps the count, the `via <agent>` label and Run, so a
 * plan that is only being read costs a single row and can still be started
 * from it.
 *
 * Right of Run sits Archive ({@link ArchiveButton}), on the collapsed row too;
 * on the done banner it is the only action, next to the `via <agent>` label. With
 * unchecked tasks the first click only arms it, and a second within
 * {@link ARCHIVE_CONFIRM_MS} archives.
 *
 * This component does not spawn anything. `onRun` receives the launcher of
 * Run's agent and the objective, composes the line and owns the session;
 * `onArchive` receives the launcher of Archive's agent the same way.
 */
export interface RunBannerProps {
  status: TaskListStatus;
  /** The project the Plans tab belongs to: the override's scope and `{project}`. */
  project: string;
  /**
   * The file's path as `{path}` — WORKSPACE-RELATIVE (e.g.
   * `projects/pavilio/plans/openspec/changes/<id>/tasks.md`), because the run
   * opens a new terminal at the workspace root and the agent reads it from
   * there; an absolute path would name the panel owner's tree, which a
   * project's own Linux account may not be able to read. `null` while it is
   * not known yet (the workspace root is still loading): the objective shows
   * the bare `{path}` placeholder and Run stays disabled, so the absolute path
   * never stands in for it.
   */
  path: string | null;
  /**
   * Called with Run's launcher — always one whose run loop resolves
   * ready — and the objective to send. A returned promise disables Run and
   * Archive until it settles, so one click cannot start two sessions.
   */
  onRun: (run: { launcher: TerminalLauncher; objective: string }) => void | Promise<unknown>;
  /**
   * Called with Archive's launcher — always a ready one — to archive the
   * change. A returned promise disables Archive and Run until it settles.
   * Without it no Archive control is drawn (e.g. an already archived change).
   */
  onArchive?: (run: { launcher: TerminalLauncher }) => void | Promise<unknown>;
}

type ButtonAgent = ReturnType<typeof useRunAgent>;

/**
 * The project's Overview, where its default agent is chosen. `explicit` skips
 * the resume-where-you-left-off redirect, so the link lands on the Overview.
 */
function overviewLink(project: string) {
  return { to: `/project/${encodeURIComponent(project)}`, state: { explicit: true } };
}

/**
 * Why `agent` cannot start, drawn where it is read, with where to fix it: the
 * pencil, or for a button that follows the default agent also the Overview.
 * `buttons` names what is off, since each button can have an agent of its own.
 * The disabled button points at it through `aria-describedby`, since a disabled
 * button's `title` is neither hovered nor focused.
 */
function BlockedNote({
  id,
  project,
  buttons,
  agent,
}: {
  id: string;
  project: string;
  buttons: readonly string[];
  agent: ButtonAgent;
}) {
  return (
    <div className="run-banner-blocked" data-testid="run-banner-blocked" id={id}>
      {buttons.join(" and ")}: {agent.blocked}
      {/* With no launcher at all there is no other agent to pick. */}
      {agent.blocked !== NO_LAUNCHER_TEXT &&
        ` — pick another agent with ${buttons.length > 1 ? "their pencils" : "its pencil"}`}
      {agent.blocked !== NO_LAUNCHER_TEXT && !agent.override && (
        <>
          , or another default agent in the{" "}
          <Link {...overviewLink(project)} className="run-banner-blocked-link">
            Overview
          </Link>
        </>
      )}
    </div>
  );
}

/** How long an armed Archive waits for its confirming second click. */
const ARCHIVE_CONFIRM_MS = 4_000;

/** A pencil as the right end of its button; the button's CSS leaves its own right corners square. */
const JOINED_PENCIL = "rounded-r-md border border-l-0 px-2";

/** Past this many tasks one segment per task is thinner than the gap between them. */
const MAX_SEGMENTS = 48;

export function RunBanner(props: RunBannerProps) {
  // Decided before any hook: the done banner reads no fold preference, so the
  // remembered collapse never touches it.
  if (props.status.remaining === 0) return <DoneBanner {...props} />;
  return <ActiveRunBanner {...props} />;
}

/** How many of the tasks are done: one segment per task, or one fill past {@link MAX_SEGMENTS}. */
function TaskProgress({ total, done }: { total: number; done: number }) {
  return (
    <div
      className="run-banner-progress"
      role="progressbar"
      aria-label="Tasks done"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
    >
      {total <= MAX_SEGMENTS ? (
        Array.from({ length: total }, (_, index) => (
          <i key={index} data-segment={index < done ? "done" : "open"} />
        ))
      ) : (
        <i className="run-banner-progress-fill" style={{ width: `${(done / total) * 100}%` }} />
      )}
    </div>
  );
}

/**
 * `via <agent>`: the CLI, model and effort `button` starts, linked to the
 * Overview, where the default agent is changed; the title says so when the
 * button has its own. With no launcher offered there is nothing to name, and
 * the blocked note says where to add one.
 */
function AgentLabel({
  project,
  button,
  agent,
}: {
  project: string;
  button: string;
  agent: ButtonAgent;
}) {
  if (!agent.summary) return null;
  const where = "Overview → Project settings";
  return (
    <Link
      {...overviewLink(project)}
      className="run-banner-via"
      data-testid="run-banner-via"
      title={
        agent.override
          ? `${button}'s own agent, changed with its pencil. The link leads to the default agent: ${where}`
          : `Default agent: ${where}`
      }
    >
      via <b>{agent.summary}</b>
    </Link>
  );
}

// Run and Archive share one gate ({@link useLaunchGate}): while either one's returned promise is
// pending both are disabled, so a Run cannot start a second session on a change being archived.

/**
 * The red Archive control. With nothing unchecked one click archives; with
 * unchecked tasks the first click arms it — the label asks to confirm — and a
 * second within {@link ARCHIVE_CONFIRM_MS} archives. The arm lapses after that
 * window and when another file is opened (`path` changes), so a stale arm
 * never archives the wrong change. A blocked agent disables it, with its
 * reason, and so does a launch still starting ({@link useLaunchGate}); the
 * pencil joined to it stays on.
 */
function ArchiveButton({
  project,
  agent,
  unchecked,
  path,
  gate,
  describedBy,
  onArchive,
}: {
  project: string;
  /** Archive's own agent. */
  agent: ButtonAgent;
  unchecked: number;
  path: string | null;
  gate: LaunchGate;
  /** The id of the visible note saying why it is off, when one is drawn. */
  describedBy?: string;
  onArchive: NonNullable<RunBannerProps["onArchive"]>;
}) {
  // The arm remembers the file it was made on: opened elsewhere, it is void
  // on that very render, before the effect below drops it.
  const [armed, setArmed] = useState<{ until: number; path: string | null } | null>(null);
  const isArmed = armed !== null && armed.path === path;

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(null), Math.max(0, armed.until - Date.now()));
    return () => clearTimeout(timer);
  }, [armed]);

  // A changed file drops the arm outright, so going back does not revive it.
  useEffect(() => {
    setArmed(null);
  }, [path]);

  const { launcher, blocked } = agent;
  const canArchive = blocked === null && !gate.busy;

  const click = () => {
    if (!canArchive || !launcher) return;
    if (unchecked > 0 && !(isArmed && Date.now() < armed.until)) {
      setArmed({ until: Date.now() + ARCHIVE_CONFIRM_MS, path });
      return;
    }
    setArmed(null);
    gate.start(() => onArchive({ launcher }));
  };

  return (
    <span className="inline-flex">
      <button
        type="button"
        className="run-banner-archive"
        data-testid="run-banner-archive"
        data-armed={isArmed || undefined}
        disabled={!canArchive}
        title={blocked ?? undefined}
        aria-describedby={describedBy}
        onClick={click}
      >
        <Archive size={11} aria-hidden="true" />
        {isArmed ? `Archive with ${unchecked} unchecked? Confirm` : "Archive"}
      </button>
      <AgentPencil
        project={project}
        button="plan.archive"
        className={`${JOINED_PENCIL} border-(--red)`}
      />
    </span>
  );
}

/**
 * A finished change: the check and the count, and the bar full. It offers no
 * objective, Run or chevron — there is nothing left to run — only the
 * `via <agent>` label, Archive's agent here, and Archive; having no collapse, it is the same whether the run
 * banner was last left open or not.
 */
function DoneBanner({ status, project, path, onArchive }: RunBannerProps) {
  const agent = useRunAgent(project, "plan.archive");
  const gate = useLaunchGate();
  const blockedNote = useId();
  // The done banner has no prompt row, so a blocked agent's reason gets a
  // row of its own under the label rather than only Archive's title.
  const showBlocked = Boolean(onArchive) && agent.blocked !== null;
  const total = status.total;
  return (
    <section className="run-banner" data-done="" role="status" aria-label="Change done">
      <div className="run-banner-top">
        <CheckCircle2
          size={14}
          className="run-banner-done-icon"
          data-testid="run-banner-done-icon"
          aria-hidden="true"
        />
        <span className="run-banner-title">
          All {total} {total === 1 ? "task" : "tasks"} done
        </span>
        {onArchive && (
          <>
            <span className="run-banner-grow" />
            <AgentLabel project={project} button="Archive" agent={agent} />
            <ArchiveButton
              project={project}
              agent={agent}
              unchecked={0}
              path={path}
              gate={gate}
              describedBy={showBlocked ? blockedNote : undefined}
              onArchive={onArchive}
            />
          </>
        )}
      </div>
      {showBlocked && (
        <BlockedNote id={blockedNote} project={project} buttons={["Archive"]} agent={agent} />
      )}
      <TaskProgress total={total} done={total} />
    </section>
  );
}

function ActiveRunBanner({ status, project, path, onRun, onArchive }: RunBannerProps) {
  const [expanded, setExpanded] = usePreference(preferences.plansBannerExpanded);
  const template = useObjectiveTemplate(project);
  const vars = { change: status.changeId, path: path ?? "{path}", project };
  const resolved = resolveObjective(template, vars);
  // Mounted only while expanded; collapsed, the stored objective is sent.
  const field = useRef<ObjectiveFieldHandle>(null);

  const runAgent = useRunAgent(project, "plan.run");
  const archiveAgent = useRunAgent(project, "plan.archive");
  const { launcher, state } = runAgent;
  const ready = state?.kind === "ready" ? state : null;
  const blocked = runAgent.blocked !== null;

  const gate = useLaunchGate();
  const noPromptNote = useId();
  const runNoteId = useId();
  const archiveNoteId = useId();
  // Both on the default agent are blocked for one reason, so one note serves both.
  const sharedNote = Boolean(onArchive) && !runAgent.override && !archiveAgent.override;
  const runNote = blocked && (
    <BlockedNote
      id={runNoteId}
      project={project}
      buttons={sharedNote ? ["Run", "Archive"] : ["Run"]}
      agent={runAgent}
    />
  );
  const archiveBlocked = Boolean(onArchive) && archiveAgent.blocked !== null;
  const archiveNote = archiveBlocked && !sharedNote && (
    <BlockedNote id={archiveNoteId} project={project} buttons={["Archive"]} agent={archiveAgent} />
  );
  // A run loop with nowhere to put the objective sends it nowhere, so the
  // field neither gates Run nor pretends to be part of the line.
  const usesObjective = ready ? takesPrompt(ready.runLoop) : true;
  // A blank edit is not blank to send: saving it clears the override, and the
  // workspace default is what runs. So only the stored objective gates Run.
  const canRun =
    Boolean(ready) && path !== null && (!usesObjective || resolved.trim() !== "") && !gate.busy;

  const run = () => {
    if (!canRun || !launcher) return;
    // Save a focused edit first, and send what it resolves to — not this
    // render's `resolved`, which predates the save.
    const objective = field.current?.commit() ?? resolved;
    if (usesObjective && objective.trim() === "") return;
    gate.start(() => onRun({ launcher, objective }));
  };

  const done = status.total - status.remaining;
  const title = expanded
    ? `${status.remaining} of ${status.total} tasks left`
    : `${status.remaining} of ${status.total} left`;

  const chevron = (
    <button
      type="button"
      className="run-banner-chevron"
      data-testid="run-banner-chevron"
      aria-label={expanded ? "Collapse run banner" : "Expand run banner"}
      aria-expanded={expanded}
      onClick={() => setExpanded((open) => !open)}
    >
      {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
    </button>
  );

  const controls = (
    <>
      <AgentLabel project={project} button="Run" agent={runAgent} />
      <span className="inline-flex">
        <button
          type="button"
          className="run-banner-run"
          data-testid="run-banner-run"
          disabled={!canRun}
          title={runAgent.blocked ?? undefined}
          aria-describedby={blocked ? runNoteId : undefined}
          onClick={run}
        >
          <Play size={11} aria-hidden="true" />
          Run
        </button>
        <AgentPencil
          project={project}
          button="plan.run"
          className={`${JOINED_PENCIL} border-(--accent)`}
        />
      </span>
      {onArchive && (
        <ArchiveButton
          project={project}
          agent={archiveAgent}
          unchecked={status.remaining}
          path={path}
          gate={gate}
          describedBy={archiveBlocked ? (sharedNote ? runNoteId : archiveNoteId) : undefined}
          onArchive={onArchive}
        />
      )}
    </>
  );

  if (!expanded) {
    return (
      <section className="run-banner" data-collapsed="" aria-label="Run this change">
        {chevron}
        <span className="run-banner-title">{title}</span>
        <span className="run-banner-grow" />
        {controls}
        {/* No prompt row when collapsed, so a blocked agent's reason wraps
            onto a line of its own, still the target of its button. */}
        {runNote}
        {archiveNote}
      </section>
    );
  }

  const wrapper =
    ready && launcher
      ? runLineParts(launcher.command, ready.promptFlag, ready.runLoop)
      : { before: "", after: "" };

  return (
    <section className="run-banner" aria-label="Run this change">
      <div className="run-banner-top">
        {chevron}
        <span className="run-banner-title">{title}</span>
        <span className="run-banner-grow" />
        {controls}
      </div>
      {archiveNote}
      <div className="run-banner-prompt" data-testid="run-banner-prompt">
        {/* A blocked agent draws no line, since none is sent. What is wrong,
            and where to fix it, stands instead. */}
        {runNote}
        {/* The launcher's, not the template's: drawn, never editable, and
            hidden from assistive tech, which reads the field by its name. */}
        {!blocked && (
          <span
            className="run-banner-wrap"
            data-testid="run-banner-wrapper-before"
            aria-hidden="true"
          >
            {wrapper.before}
          </span>
        )}
        <ObjectiveField
          ref={field}
          vars={vars}
          onSubmit={run}
          disabled={!usesObjective}
          describedBy={usesObjective ? undefined : noPromptNote}
        />
        {!blocked && (
          <span
            className="run-banner-wrap"
            data-testid="run-banner-wrapper-after"
            aria-hidden="true"
          >
            {wrapper.after}
          </span>
        )}
      </div>
      {!usesObjective && (
        <div className="run-banner-note" id={noPromptNote}>
          This launcher's run loop takes no prompt
        </div>
      )}
      <TaskProgress total={status.total} done={done} />
      <div className="run-banner-foot" data-testid="run-banner-foot">
        {/* A disabled objective is neither editable nor reached by ⌘↵; a
            blocked agent's objective is still saved, but runs nowhere. */}
        <span>
          {blocked
            ? "saved for this project"
            : usesObjective
              ? "saved for this project · ⌘↵ to run · opens a new terminal"
              : "opens a new terminal"}
        </span>
        <ObjectiveOverrideMarker project={project} />
      </div>
    </section>
  );
}
