import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ClipboardList } from "lucide-react";
import MarkdownRenderer from "../markdown/MarkdownRenderer";
import type { TerminalLauncher } from "../../preferences/declarations";
import {
  clearLastSectionFile,
  writeLastSectionFile,
} from "../shell/lastPath";
import {
  usePlansTree,
  fetchPlanFile,
  isOpenSpecSource,
  isInvalidOpenSpecSource,
  type PlanArtifact,
  type PlanFile,
  type LegacyPlanSource,
  type OpenSpecPlanSource,
  type InvalidOpenSpecPlanSource,
} from "./usePlansTree";
import { useFileListControls, filterAndSortFiles } from "./fileListControls";
import { useAutoSelectNewest } from "./useAutoSelectNewest";
import ViewerActions from "./ViewerActions";
import { usePeekTriggerProps } from "./peekTrigger";
import FileListSidebar, { type FileListSource } from "./FileListSidebar";
import FileRow from "./FileRow";
import { RunBanner } from "./RunBanner";
import { useLaunchRun } from "./useLaunchRun";
import { archiveRunLine, taskRunLine } from "./runPrompt";
import { taskListStatus } from "./taskList";
import { relativeToWorkspace } from "./relativeToWorkspace";
import { useDocSpeech, type DocSpeech } from "./docSpeech";
import { PagePlayFromHere } from "../speech/PagePlayFromHere";
import { useWorkspaceRoot } from "./useWorkspaceRoot";
import { taskTerminalName } from "./taskTerminalName";
import { changeRunTitle } from "./changeRunTitle";
import { getSessions } from "../terminal/sessionStore";

interface Props {
  projectName: string;
  /** The project is archived: read-only, so no change offers a run. */
  archived?: boolean;
}

/** Human-readable label for one change artifact row. */
function artifactLabel(a: PlanArtifact): string {
  return a.kind === "spec" ? `spec: ${a.capability ?? "?"}` : a.kind;
}

/** Testid-safe key for one artifact within a (source, change) pair. */
function artifactKey(a: PlanArtifact): string {
  return a.kind === "spec" ? `spec-${a.capability ?? ""}` : a.kind;
}

/**
 * A configured OpenSpec source whose directory is not there. Shows the resolved
 * path because the cause is almost always a wrong `openspec.root` in repos.json
 * (a store root is resolved relative to the project dir, not the workspace).
 */
/**
 * An `openspec` config the server rejected outright (unknown mode, or a root
 * escaping its repository/project). Nothing was read from it, so there is no
 * path to show — only what repos.json asked for and why it was refused.
 */
function InvalidSourceRows({ source }: { source: InvalidOpenSpecPlanSource }) {
  return (
    <p
      className="text-xs px-2 py-1 break-all"
      style={{ color: "var(--text-muted)" }}
      data-testid={`plans-tab-invalid-${source.id}`}
    >
      OpenSpec config rejected: <span style={{ color: "var(--red)" }}>{source.message}</span>
      {source.configuredRoot !== null && (
        <>
          {" — repos.json asks for "}
          <code>{source.configuredRoot}</code>
        </>
      )}
      . A native root must stay inside the repository; a store root is relative to the
      project directory.
    </p>
  );
}

function MissingSourceRows({ source }: { source: OpenSpecPlanSource }) {
  return (
    <p
      className="text-xs px-2 py-1 break-all"
      style={{ color: "var(--text-muted)" }}
      data-testid={`plans-tab-missing-${source.id}`}
    >
      Configured OpenSpec directory not found:{" "}
      <code style={{ color: "var(--red)" }}>{source.openspecDir}</code> — check this
      repo&apos;s <code>openspec.root</code> in repos.json (a store root is relative to
      the project directory).
    </p>
  );
}

function LegacyPlanRows({
  source,
  selectedPath,
  onOpen,
}: {
  source: LegacyPlanSource;
  selectedPath: string | null;
  onOpen: (absolutePath: string) => void;
}) {
  if (source.files.length === 0) {
    return (
      <p className="text-xs px-2 py-1" style={{ color: "var(--text-muted)" }}>
        (no plans)
      </p>
    );
  }
  return (
    <>
      {source.files.map((file) => (
        <FileRow
          key={file.absolutePath}
          testId={`plans-tab-file-${source.id}-${file.filename}`}
          label={file.filename}
          selected={selectedPath === file.absolutePath}
          title={file.absolutePath}
          onSelect={() => onOpen(file.absolutePath)}
        />
      ))}
    </>
  );
}

/** One coordinated change: children keyed by owning source, artifacts under each. */
interface ChangeGroupChild {
  sourceId: string;
  sourceLabel: string;
  artifacts: PlanArtifact[];
}
interface ChangeGroup {
  changeId: string;
  archived: boolean;
  archiveDate: string | null;
  children: ChangeGroupChild[];
}

/**
 * A change directory has no mtime of its own, so a group's date is the newest
 * artifact it contains — across ALL its sources, not just the first child's.
 */
function groupMtime(g: ChangeGroup): number {
  let max = 0;
  for (const c of g.children) for (const a of c.artifacts) if (a.modified > max) max = a.modified;
  return max;
}

function ChangeGroupRows({
  group,
  selectedPath,
  onOpen,
}: {
  group: ChangeGroup;
  selectedPath: string | null;
  onOpen: (absolutePath: string) => void;
}) {
  return (
    <>
      {group.children.map((child) => (
        <div key={child.sourceId} className="mb-1">
          <p
            data-testid={`plans-tab-change-src-${child.sourceId}-${group.changeId}`}
            className="text-[10px] uppercase tracking-widest px-2 pt-1 pb-0.5"
            style={{ color: "var(--text-tertiary)" }}
          >
            {child.sourceLabel}
          </p>
          {child.artifacts.map((a) => (
            <FileRow
              key={a.absolutePath}
              testId={`plans-tab-artifact-${child.sourceId}-${group.changeId}-${artifactKey(a)}`}
              label={artifactLabel(a)}
              selected={selectedPath === a.absolutePath}
              title={a.absolutePath}
              onSelect={() => onOpen(a.absolutePath)}
            />
          ))}
        </div>
      ))}
    </>
  );
}

/** Open-file header: the filename doubles as the hover-peek trigger (see PeekTriggerContext). */
function PlanDetailHeader({
  path,
  relativePath,
  content,
  speech,
}: {
  path: string;
  /** `path` relative to the workspace root, or null while the root is loading. */
  relativePath: string | null;
  /** The open plan's source, or null while it is still loading. */
  content: string | null;
  /** The open plan's speech — PlansTab owns it, as the page's ▶ needs the same key. */
  speech: DocSpeech | undefined;
}) {
  const peek = usePeekTriggerProps();
  return (
    <div
      className="flex items-center gap-2 mb-4 pb-3"
      style={{ borderBottom: "1px solid var(--border-subtle)" }}
    >
      <span
        {...peek}
        data-testid="file-list-peek-trigger"
        className="text-sm font-mono truncate flex-1 cursor-default"
        style={{ color: "var(--text-tertiary)" }}
      >
        {path.split("/").pop()}
      </span>
      <ViewerActions
        absolutePath={path}
        relativePath={relativePath}
        content={content}
        speech={speech}
      />
    </div>
  );
}

/**
 * Plans-only control: reveals archived change groups and the legacy `:archived`
 * source. It is composed into FileListSidebar's `controls` by PlansTab rather
 * than added to useFileListControls, which the five other file-list tabs render.
 * Rendered as a second row beneath the filter/sort bar — that row is already
 * full at the sidebar's width.
 */
function ArchivedToggle({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label
      data-testid="plans-tab-archived-toggle"
      className="flex items-center gap-1.5 mb-2 text-[11px] cursor-pointer select-none"
      style={{ color: "var(--text-muted)" }}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="cursor-pointer"
      />
      archived
    </label>
  );
}

/** Does an artifact match the active filter? Searches repo, change, capability, filename. */
function artifactMatches(
  a: PlanArtifact,
  changeId: string,
  sourceLabel: string,
  q: string,
): boolean {
  if (!q) return true;
  const hay = [
    changeId,
    sourceLabel,
    a.capability ?? "",
    a.filename,
    a.kind,
  ]
    .join(" ")
    .toLowerCase();
  return hay.includes(q);
}

export default function PlansTab({ projectName, archived = false }: Props) {
  const { data, loading, error, refresh } = usePlansTree(projectName);
  // Selection lives in the `?file=` URL param (like notes/memo) so the
  // plans tab link built by useProjectTabs can restore the open plan.
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedPath = searchParams.get("file");
  const [fileContent, setFileContent] = useState<string | null>(null);
  const speech = useDocSpeech(selectedPath, fileContent, selectedPath?.endsWith(".md") ?? false);
  const [fileError, setFileError] = useState<string | null>(null);
  // Deliberately NOT persisted: a stored flag would strand the user back in the
  // full history weeks after a single click. A reload or project switch resets it.
  const [showArchived, setShowArchived] = useState(false);

  const setSelectedPath = useCallback(
    (path: string | null) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (path) next.set("file", path);
          else next.delete("file");
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  // Every openable item (legacy plan file or OpenSpec artifact), keyed by path,
  // so the detail pane can resolve basePath for whatever is selected.
  const filesByPath = useMemo(() => {
    const map = new Map<string, { relativeToProjectsDir: string | null }>();
    if (!data) return map;
    for (const source of data.sources) {
      // A rejected config opens nothing — it has neither artifacts nor files.
      if (isInvalidOpenSpecSource(source)) continue;
      if (isOpenSpecSource(source)) {
        for (const change of source.changes) {
          for (const a of change.artifacts) {
            map.set(a.absolutePath, { relativeToProjectsDir: a.relativeToProjectsDir });
          }
        }
      } else {
        for (const f of source.files) {
          map.set(f.absolutePath, { relativeToProjectsDir: f.relativeToProjectsDir });
        }
      }
    }
    return map;
  }, [data]);

  const selectedBasePath = selectedPath
    ? (filesByPath.get(selectedPath)?.relativeToProjectsDir ?? undefined)
    : undefined;

  // The open plan relative to the workspace root — what copy-path copies. A
  // plan in a linked repo outside the workspace comes out as a `../` path.
  const workspaceRoot = useWorkspaceRoot();
  const selectedRelative =
    selectedPath && workspaceRoot ? relativeToWorkspace(selectedPath, workspaceRoot) : null;

  // A change's tasks.md with a checkbox gets the banner — the run banner with
  // work left, the done banner once every box is checked (a status is not by
  // itself runnable). The path it is handed is workspace-relative, the form
  // the objective template names; the run opens at the workspace root, so a
  // linked repo's `../` path resolves there too. Until the root has loaded
  // there is no path, and the banner keeps Run disabled: the absolute path
  // would name the panel owner's tree, so it never stands in.
  const runStatus =
    selectedPath && fileContent !== null ? taskListStatus(selectedPath, fileContent) : null;
  const launchRun = useLaunchRun(projectName);
  // The failed launch's verb and message: Run and Archive share one slot.
  const [runError, setRunError] = useState<{ verb: "run" | "archive"; message: string } | null>(
    null,
  );
  useEffect(() => setRunError(null), [selectedPath]);
  // The selection at settle time: a run started from one tasks.md that fails
  // after the user opened another must not report its error under that one.
  const selectedPathRef = useRef(selectedPath);
  useEffect(() => {
    selectedPathRef.current = selectedPath;
  }, [selectedPath]);
  // Starts the run via the shared hook; a failure is reported under the
  // tasks.md it was started from, not under whichever is open by then.
  const launch = useCallback(
    (line: string, verb: "run" | "archive", name: string) => {
      const startedFrom = selectedPathRef.current;
      return launchRun(line, { name }).then(
        () => setRunError(null),
        (err: unknown) => {
          if (selectedPathRef.current !== startedFrom) return;
          setRunError({ verb, message: err instanceof Error ? err.message : String(err) });
        },
      );
    },
    [launchRun],
  );
  // The banner only exists for an un-archived change's tasks.md (taskListStatus
  // is null under changes/archive/), so its change id is always archivable.
  const changeId = runStatus?.changeId ?? null;
  // The title of the change owning the open tasks.md. A change id may live in
  // several sources, so the record is the one whose artifacts include this very
  // file; until the tree has loaded there is none and the slug stands in.
  const changeTitle = useMemo(() => {
    if (!selectedPath || !data) return null;
    for (const source of data.sources) {
      if (!isOpenSpecSource(source)) continue;
      for (const change of source.changes) {
        if (change.artifacts.some((a) => a.absolutePath === selectedPath)) {
          return change.title ?? null;
        }
      }
    }
    return null;
  }, [data, selectedPath]);
  // The session name for a run of the open change: read at click time, so a
  // session opened since the last render is already counted as taken.
  const sessionName = useCallback(
    (id: string, prefix: string) => {
      const taken = getSessions()
        .filter((s) => s.project === projectName)
        .map((s) => s.name);
      return taskTerminalName(changeRunTitle(id, changeTitle), taken, prefix);
    },
    [projectName, changeTitle],
  );
  const onRun = useCallback(
    ({ launcher, objective }: { launcher: TerminalLauncher; objective: string }) => {
      // Composed here from the launcher's resolved run loop, and refused when
      // it has none ready: the banner already disables Run for a whole-line
      // launcher, and this keeps one from ever reaching a session regardless.
      const runLine = taskRunLine(launcher, objective);
      if (runLine === null || changeId === null) return;
      return launch(runLine, "run", sessionName(changeId, ""));
    },
    [launch, changeId, sessionName],
  );
  const onArchive = useCallback(
    ({ launcher }: { launcher: TerminalLauncher }) => {
      if (changeId === null) return;
      const line = archiveRunLine(launcher, changeId);
      if (line === null) return;
      return launch(line, "archive", sessionName(changeId, "📦 "));
    },
    [launch, changeId, sessionName],
  );

  // Load plan content when selection changes
  useEffect(() => {
    if (!selectedPath) {
      setFileContent(null);
      setFileError(null);
      return;
    }
    let cancelled = false;
    setFileContent(null);
    setFileError(null);
    fetchPlanFile(projectName, selectedPath)
      .then((r) => {
        if (!cancelled) setFileContent(r.content);
      })
      .catch((e) => {
        if (cancelled) return;
        setFileError(e instanceof Error ? e.message : String(e));
        clearLastSectionFile(projectName, "plans");
      });
    return () => {
      cancelled = true;
    };
  }, [projectName, selectedPath]);

  // Persist last-open plan so the tab link can restore it
  useEffect(() => {
    if (!projectName) return;
    if (selectedPath) writeLastSectionFile(projectName, "plans", selectedPath);
    else clearLastSectionFile(projectName, "plans");
  }, [projectName, selectedPath]);

  const onOpen = useCallback(
    (absolutePath: string) => setSelectedPath(absolutePath),
    [setSelectedPath],
  );

  const controls = useFileListControls();
  const q = controls.debouncedQuery.trim().toLowerCase();

  const legacySources = useMemo<LegacyPlanSource[]>(
    () =>
      (data?.sources ?? []).filter(
        (s): s is LegacyPlanSource => !isOpenSpecSource(s) && !isInvalidOpenSpecSource(s),
      ),
    [data],
  );
  const openspecSources = useMemo<OpenSpecPlanSource[]>(
    () => (data?.sources ?? []).filter(isOpenSpecSource),
    [data],
  );
  const invalidSources = useMemo<InvalidOpenSpecPlanSource[]>(
    () => (data?.sources ?? []).filter(isInvalidOpenSpecSource),
    [data],
  );

  // Coordinate the same change id across every OpenSpec source into one group.
  const changeGroups = useMemo<ChangeGroup[]>(() => {
    const byChange = new Map<string, ChangeGroup>();
    for (const src of openspecSources) {
      for (const change of src.changes) {
        let g = byChange.get(change.changeId);
        if (!g) {
          g = { changeId: change.changeId, archived: true, archiveDate: null, children: [] };
          byChange.set(change.changeId, g);
        }
        g.children.push({
          sourceId: src.id,
          sourceLabel: src.label,
          artifacts: change.artifacts,
        });
        // Active in ANY source keeps the coordinated change live — and drops
        // any archive date recorded from another source, so archived=false
        // never carries a stale archiveDate along with it.
        if (change.status === "active") {
          g.archived = false;
          g.archiveDate = null;
        }
        if (g.archived && change.status === "archived" && change.archiveDate && !g.archiveDate) {
          g.archiveDate = change.archiveDate;
        }
      }
    }
    const groups = [...byChange.values()];
    // Active first, then archived — the band split is unconditional; the sort
    // control only breaks ties within a band.
    groups.sort((a, b) => {
      if (a.archived !== b.archived) return a.archived ? 1 : -1;
      const cmp =
        controls.sortKey === "date"
          ? groupMtime(a) - groupMtime(b)
          : a.changeId.localeCompare(b.changeId, undefined, { sensitivity: "base" });
      return controls.sortDir === "desc" ? -cmp : cmp;
    });
    return groups;
  }, [openspecSources, controls.sortKey, controls.sortDir]);

  const sortOpts = {
    getName: (f: PlanFile) => f.filename,
    getMtime: (f: PlanFile) => f.modified,
    query: controls.debouncedQuery,
    sortKey: controls.sortKey,
    sortDir: controls.sortDir,
  };

  // Auto-select the newest openable item (never an archived one).
  const candidates = useMemo(() => {
    const legacy = legacySources
      .filter((s) => !s.id.endsWith(":archived"))
      .flatMap((s) => filterAndSortFiles(s.files, sortOpts))
      .map((f) => ({ key: f.absolutePath, mtime: f.modified }));
    const artifacts = changeGroups
      .filter((g) => !g.archived)
      .flatMap((g) =>
        g.children.flatMap((c) =>
          c.artifacts
            .filter((a) => artifactMatches(a, g.changeId, c.sourceLabel, q))
            .map((a) => ({ key: a.absolutePath, mtime: a.modified })),
        ),
      );
    return [...legacy, ...artifacts];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [legacySources, changeGroups, controls.debouncedQuery, controls.sortKey, controls.sortDir]);
  useAutoSelectNewest({ candidates, selectedPath, onSelect: setSelectedPath });

  if (loading && !data) {
    return (
      <p className="text-sm" style={{ color: "var(--text-muted)" }}>
        Loading plans…
      </p>
    );
  }
  if (error) {
    return (
      <p className="text-sm" style={{ color: "var(--red)" }}>
        Failed to load plans: {error}
      </p>
    );
  }
  if (!data) return null;

  // Archived history is opt-in; filtering here (not in the row renderers) keeps
  // the count badges honest for free.
  const legacyFileSources: FileListSource[] = legacySources
    .filter((s) => showArchived || !s.id.endsWith(":archived"))
    .map((s) => {
      const files = filterAndSortFiles(s.files, sortOpts);
      const isArchived = s.id.endsWith(":archived");
      return {
        id: s.id,
        // Archived's label ("Archived") already comes from the server source.
        label: s.id === "project" ? "plans/ (flat)" : s.label,
        count: files.length,
        // No hint needed: legacySources is only ever "project" or "project:archived"
        // now that the external `.kilo`/`~/.claude/plans` sources have been dropped.
        hint: undefined,
        // History: collapsed by default. Archiving is done by
        // /pavilio-archive-plan, not in the panel.
        defaultOpen: isArchived ? false : undefined,
        rows: (
          <LegacyPlanRows
            source={{ ...s, files }}
            selectedPath={selectedPath}
            onOpen={onOpen}
          />
        ),
      };
    });

  // Misconfigured sources first: an invisible typo is the whole reason they exist.
  const rejectedSources: FileListSource[] = invalidSources.map((s) => ({
    id: s.id,
    label: s.label,
    count: 0,
    hint: "config rejected",
    rows: <InvalidSourceRows source={s} />,
  }));

  const missingSources: FileListSource[] = openspecSources
    .filter((s) => s.missing)
    .map((s) => ({
      id: s.id,
      label: s.label,
      count: 0,
      hint: "not found",
      rows: <MissingSourceRows source={s} />,
    }));

  const changeSources: FileListSource[] = changeGroups
    .filter((g) => showArchived || !g.archived)
    .flatMap((g) => {
      // Apply the filter to each child's artifacts; drop empty children/groups.
      const children = g.children
        .map((c) => ({
          ...c,
          artifacts: c.artifacts.filter((a) =>
            artifactMatches(a, g.changeId, c.sourceLabel, q),
          ),
        }))
        .filter((c) => c.artifacts.length > 0);
      if (children.length === 0) return [];
      const count = children.reduce((n, c) => n + c.artifacts.length, 0);
      return [
        {
          id: `change:${g.changeId}`,
          label: g.changeId,
          count,
          hint: g.archived
            ? g.archiveDate
              ? `archived ${g.archiveDate}`
              : "archived"
            : undefined,
          // Archived changes are history — collapsed by default; active stay open.
          defaultOpen: g.archived ? false : undefined,
          rows: (
            <ChangeGroupRows
              group={{ ...g, children }}
              selectedPath={selectedPath}
              onOpen={onOpen}
            />
          ),
        },
      ];
    });

  const sources: FileListSource[] = [
    ...rejectedSources,
    ...missingSources,
    ...legacyFileSources,
    ...changeSources,
  ];

  return (
    <FileListSidebar
      testId="plans-tab"
      openPath={selectedRelative ?? selectedPath}
      title="Plans"
      icon={<ClipboardList size={16} style={{ color: "var(--accent)" }} />}
      sources={sources}
      controls={
        <>
          {controls.controlsBar}
          <ArchivedToggle checked={showArchived} onChange={setShowArchived} />
        </>
      }
      onRefresh={refresh}
      detail={
        <>
          {!selectedPath && (
            <p className="text-sm" style={{ color: "var(--text-muted)" }}>
              Select a plan to view.
            </p>
          )}
          {selectedPath && (
            <PlanDetailHeader
              path={selectedPath}
              relativePath={selectedRelative}
              content={fileContent}
              speech={speech}
            />
          )}
          {selectedPath && fileError && (
            <p className="text-sm" style={{ color: "var(--red)" }}>
              Failed to load file: {fileError}
            </p>
          )}
          {selectedPath && !fileError && fileContent === null && (
            <p className="text-sm" style={{ color: "var(--text-muted)" }}>
              Loading…
            </p>
          )}
          {runStatus && !archived && (
            <RunBanner
              status={runStatus}
              project={projectName}
              path={selectedRelative}
              onRun={onRun}
              onArchive={onArchive}
            />
          )}
          {runStatus && !archived && runError && (
            <p role="alert" className="text-sm" style={{ color: "var(--red)" }}>
              Could not start the {runError.verb}: {runError.message}
            </p>
          )}
          {fileContent !== null && (
            <PagePlayFromHere docKey={speech?.key} text={speech?.text ?? ""}>
              <MarkdownRenderer content={fileContent} basePath={selectedBasePath} />
            </PagePlayFromHere>
          )}
        </>
      }
    />
  );
}
