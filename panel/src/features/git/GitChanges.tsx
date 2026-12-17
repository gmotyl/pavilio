import { useState, useEffect, useMemo, useRef } from "react";
import {
  GitBranch,
  Upload,
  Check,
  ExternalLink,
  ArrowLeft,
  List,
  FolderTree,
  ChevronRight,
  ChevronDown,
  Folder,
} from "lucide-react";
import FileViewer, { type FileViewerProps } from "../repos/viewer/FileViewer";
import { tooLargeMessage, tooLargeSize } from "../repos/tooLarge";
import { ApiError } from "../../lib/api/client";
import { gitApi } from "../../lib/api/git";
import BranchPicker from "./BranchPicker";
import CopyIconButton from "../shell/CopyIconButton";
import FileChangeList from "./FileChangeList";
import { buildFileTree, countFiles, type TreeNode } from "./file-tree";
import { useGitViewMode, type GitViewMode } from "./useGitViewMode";
import { useGitChanges, type GitFile } from "./useGitChanges";
import PaneResizer from "../shell/PaneResizer";
import useResizablePane from "../shell/useResizablePane";
import { TREE_BOUNDS } from "./repoTree";
import { preferences } from "../../preferences/declarations";

interface GitChangesProps {
  /** Absolute repo path, or undefined for the workspace repo */
  repo?: string;
  /** Repo display name */
  title?: string;
  /** Show commit/push controls */
  showCommit?: boolean;
  /** Controlled view mode from parent */
  viewMode?: GitViewMode;
  /** Callback when view mode changes */
  onViewModeChange?: (mode: GitViewMode) => void;
  /** Filter displayed files by path substring */
  fileFilter?: string;
  /** When set, auto-open the diff for this file path */
  openFile?: string | null;
  /** Text to highlight in the diff view */
  highlight?: string;
  /** When set, called when the user opens or closes a diff (parent can mirror to URL) */
  onOpenFileChange?: (file: string | null) => void;
  /** Called whenever the current branch is loaded or changed (parent can mirror it) */
  onBranchChange?: (branch: string) => void;
  /** Show a copy-to-clipboard icon next to the branch badge */
  showBranchCopy?: boolean;
  /** When true, render a file list alongside the diff instead of replacing it. */
  showListSidebar?: boolean;
  /** When true, render a compact nested view (no branch picker, commit form, worktrees, or sub-sidebar). */
  nested?: boolean;
  /** When true, hide the stage/commit block behind a closed "Advanced" disclosure. */
  advancedCommit?: boolean;
}

export function statusLabel(s: string) {
  if (s === "??") return "U";
  if (s === "M") return "M";
  if (s === "D") return "D";
  if (s === "A") return "A";
  return s;
}

export function statusColor(s: string) {
  if (s === "??") return "var(--green)";
  if (s === "M") return "var(--yellow)";
  if (s === "D") return "var(--red)";
  return "var(--text-tertiary)";
}

/** Porcelain XY status → the viewer's single-letter status. */
const viewerStatus = (s: string | undefined): FileViewerProps["status"] =>
  !s ? null : s.includes("D") ? "D" : s === "??" || s.includes("A") ? "A" : "M";

export default function GitChanges({
  repo,
  title,
  showCommit = true,
  viewMode: controlledViewMode,
  onViewModeChange,
  fileFilter,
  openFile,
  highlight,
  onOpenFileChange,
  onBranchChange,
  showBranchCopy = false,
  showListSidebar = false,
  nested = false,
  advancedCommit = false,
}: GitChangesProps) {
  const {
    files,
    branch,
    branches,
    selected,
    toggleFile,
    commitMsg,
    setCommitMsg,
    loading,
    checkoutError,
    setCheckoutError,
    actionError,
    stageFiles,
    commit: runCommit,
    checkout: handleCheckout,
    // The /git page re-reads on every visit, as it did before the cache; the Code tab reuses.
  } = useGitChanges(repo, { refetchOnMount: "always" });
  const [activeDiff, setActiveDiff] = useState<string | null>(null);
  const [diffContent, setDiffContent] = useState("");
  const [fileContent, setFileContent] = useState<string | undefined>(undefined);
  // Set when the whole-file read refused the file and the diff can't stand in for it.
  const [notice, setNotice] = useState<string | null>(null);
  const openSeq = useRef(0);
  const [diffLoading, setDiffLoading] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // Above the early returns below, where every hook has to be.
  const tree = useResizablePane(preferences.repoTreePaneWidth, TREE_BOUNDS);

  useEffect(() => {
    onBranchChange?.(branch);
  }, [branch]);

  const openDiff = async (path: string) => {
    const seq = ++openSeq.current;
    setActiveDiff(path);
    onOpenFileChange?.(path);
    setDiffLoading(true);
    const status = files.find((f) => f.path === path)?.status;
    const deleted = viewerStatus(status) === "D";
    type Read = { content?: string; refused?: { status: number; size?: number } };
    const [diff, read] = await Promise.all([
      gitApi
        .diff({ file: path, repo })
        .then((d) => d.diff)
        .catch(() => ""),
      // The whole file feeds Code mode; binary (415) and oversized (413) files fall back to the diff alone.
      deleted
        ? ({} as Read)
        : gitApi
            .file(path, { repo })
            .then((content): Read => ({ content }))
            .catch((e: unknown): Read => {
              if (!(e instanceof ApiError)) return {};
              if (e.status === 413) return { refused: { status: 413, size: tooLargeSize(e.body) } };
              return e.status === 415 ? { refused: { status: 415 } } : {};
            }),
    ]);
    // A later click wins over a slower earlier response.
    if (seq !== openSeq.current) return;
    // An untracked file's "diff" is the file itself read as text: once the read
    // refused it as binary or oversized, that diff is junk (or huge) too.
    const untracked = status === "??";
    const refused = read.refused;
    if (refused && (refused.status === 415 ? !/^Binary files /m.test(diff) : untracked)) {
      setNotice(refused.status === 415 ? `${path} is a binary file and can't be shown.` : tooLargeMessage(refused.size));
      setDiffContent("");
    } else {
      setNotice(null);
      setDiffContent(diff);
    }
    setFileContent(read.content);
    setDiffLoading(false);
  };

  // External trigger to open a specific file diff
  useEffect(() => {
    if (openFile && files.some((f) => f.path === openFile)) {
      if (activeDiff !== openFile) openDiff(openFile);
    } else if (!openFile && activeDiff) {
      setActiveDiff(null);
    }
  }, [openFile, files]);

  const commit = async (push = false) => {
    if (await runCommit(push)) setActiveDiff(null);
  };

  const [localViewMode, setLocalViewMode] = useGitViewMode();
  const viewMode = controlledViewMode ?? localViewMode;
  const setViewMode = onViewModeChange ?? setLocalViewMode;
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(new Set());

  const isDimmed = (path: string) => path.endsWith(".DS_Store");

  const displayFiles = useMemo(
    () =>
      fileFilter
        ? files.filter((f) =>
            f.path.toLowerCase().includes(fileFilter.toLowerCase()),
          )
        : files,
    [files, fileFilter],
  );

  const fileTree = useMemo(() => buildFileTree(displayFiles), [displayFiles]);

  const toggleDir = (path: string) => {
    const next = new Set(collapsedDirs);
    next.has(path) ? next.delete(path) : next.add(path);
    setCollapsedDirs(next);
  };

  const renderTreeNode = (
    node: TreeNode,
    depth: number,
    compact = false,
  ): React.ReactNode[] => {
    const items: React.ReactNode[] = [];
    const indent = compact ? depth * 12 + 8 : depth * 16 + 8;
    // Sort: dirs first, then files
    const dirs = node.children
      .filter((c) => !c.file)
      .sort((a, b) => a.name.localeCompare(b.name));
    const nodeFiles = node.children
      .filter((c) => c.file)
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const dir of dirs) {
      const isCollapsed = collapsedDirs.has(dir.path);
      const fileCount = countFiles(dir);
      items.push(
        <button
          key={`dir-${dir.path}`}
          data-testid={`git-changes-dir-${repo ?? "workspace"}-${dir.path}`}
          onClick={() => toggleDir(dir.path)}
          className="flex items-center gap-1.5 py-1 px-2 rounded-md w-full text-left transition-colors"
          style={{ paddingLeft: `${indent}px` }}
          onMouseEnter={(e) =>
            (e.currentTarget.style.background = "var(--bg-hover)")
          }
          onMouseLeave={(e) =>
            (e.currentTarget.style.background = "transparent")
          }
        >
          {isCollapsed ? (
            <ChevronRight
              size={compact ? 11 : 12}
              style={{ color: "var(--text-muted)" }}
            />
          ) : (
            <ChevronDown
              size={compact ? 11 : 12}
              style={{ color: "var(--text-muted)" }}
            />
          )}
          <Folder
            size={compact ? 12 : 13}
            style={{ color: "var(--accent)", opacity: 0.7 }}
          />
          <span
            className={`${compact ? "text-[12px]" : "text-[13px]"} font-mono${compact ? " truncate" : ""}`}
            style={{ color: "var(--text-secondary)" }}
          >
            {dir.name}
          </span>
          <span
            className={compact ? "text-[10px]" : "text-[11px]"}
            style={{ color: "var(--text-muted)" }}
          >
            {fileCount}
          </span>
        </button>,
      );
      if (!isCollapsed)
        items.push(...renderTreeNode(dir, depth + 1, compact));
    }

    for (const child of nodeFiles) {
      const f = child.file!;
      const isActive = activeDiff === f.path;

      if (compact) {
        items.push(
          <button
            key={f.path}
            data-testid={`git-changes-tree-file-compact-${repo ?? "workspace"}-${f.path}`}
            onClick={() => openDiff(f.path)}
            className={`flex items-center gap-2 w-full px-2 py-1 rounded text-left transition-colors ${isDimmed(f.path) ? "opacity-35" : ""}`}
            style={{
              paddingLeft: `${indent}px`,
              background: isActive ? "var(--bg-active)" : undefined,
            }}
            onMouseEnter={(e) => {
              if (!isActive)
                e.currentTarget.style.background = "var(--bg-hover)";
            }}
            onMouseLeave={(e) => {
              if (!isActive) e.currentTarget.style.background = "transparent";
            }}
          >
            <span
              className="text-[11px] font-mono font-semibold w-4 text-center shrink-0"
              style={{ color: statusColor(f.status) }}
            >
              {statusLabel(f.status)}
            </span>
            <span
              className="text-[12px] font-mono truncate"
              style={{ color: "var(--text-secondary)" }}
            >
              {child.name}
            </span>
          </button>,
        );
        continue;
      }

      items.push(
        <div
          key={f.path}
          className={`flex items-center gap-2 py-1.5 px-2 rounded-md group transition-colors ${isDimmed(f.path) ? "opacity-35" : ""}`}
          style={{
            paddingLeft: `${indent}px`,
            background: isActive ? "var(--bg-active)" : undefined,
          }}
          onMouseEnter={(e) => {
            if (!isActive)
              e.currentTarget.style.background = "var(--bg-hover)";
          }}
          onMouseLeave={(e) => {
            if (!isActive) e.currentTarget.style.background = "transparent";
          }}
        >
          {showCommit && (
            <input
              type="checkbox"
              checked={selected.has(f.path)}
              onChange={() => toggleFile(f.path)}
              className="shrink-0"
            />
          )}
          <span
            className="text-[11px] font-mono font-semibold w-4 text-center shrink-0"
            style={{ color: statusColor(f.status) }}
          >
            {statusLabel(f.status)}
          </span>
          <button
            data-testid={`git-changes-tree-file-${repo ?? "workspace"}-${f.path}`}
            onClick={() => openDiff(f.path)}
            className="text-[13px] font-mono truncate flex-1 text-left"
            style={{ color: "var(--text-secondary)" }}
          >
            {child.name}
          </button>
          {!repo && f.path.startsWith("projects/") && (
            <button
              data-testid={`git-changes-open-file-${f.path}`}
              onClick={(e) => {
                e.stopPropagation();
                window.open(
                  `/view/${f.path.replace(/^projects\//, "")}`,
                  "_self",
                );
              }}
              className="opacity-0 group-hover:opacity-100 transition-opacity p-0.5 rounded"
              style={{ color: "var(--text-tertiary)" }}
              title="Open file"
            >
              <ExternalLink size={13} />
            </button>
          )}
        </div>,
      );
    }
    return items;
  };

  const renderFlatFileRow = (f: GitFile, compact = false) => {
    const isActive = activeDiff === f.path;
    if (compact) {
      return (
        <button
          key={f.path}
          data-testid={`git-changes-flat-file-compact-${repo ?? "workspace"}-${f.path}`}
          onClick={() => openDiff(f.path)}
          className={`flex items-center gap-2 w-full px-2 py-1 rounded text-left transition-colors ${isDimmed(f.path) ? "opacity-35" : ""}`}
          style={{ background: isActive ? "var(--bg-active)" : undefined }}
          onMouseEnter={(e) => {
            if (!isActive)
              e.currentTarget.style.background = "var(--bg-hover)";
          }}
          onMouseLeave={(e) => {
            if (!isActive) e.currentTarget.style.background = "transparent";
          }}
        >
          <span
            className="text-[11px] font-mono font-semibold w-4 text-center shrink-0"
            style={{ color: statusColor(f.status) }}
          >
            {statusLabel(f.status)}
          </span>
          <span
            className="text-[12px] font-mono truncate"
            style={{ color: "var(--text-secondary)" }}
          >
            {f.path}
          </span>
        </button>
      );
    }
    return (
      <div
        key={f.path}
        className={`flex items-center gap-2 py-1.5 px-2 rounded-md group transition-colors ${isDimmed(f.path) ? "opacity-35" : ""}`}
        style={{ background: isActive ? "var(--bg-active)" : undefined }}
        onMouseEnter={(e) => {
          if (!isActive) e.currentTarget.style.background = "var(--bg-hover)";
        }}
        onMouseLeave={(e) => {
          if (!isActive) e.currentTarget.style.background = "transparent";
        }}
      >
        {showCommit && (
          <input
            type="checkbox"
            checked={selected.has(f.path)}
            onChange={() => toggleFile(f.path)}
            className="shrink-0"
          />
        )}
        <span
          className="text-[11px] font-mono font-semibold w-4 text-center shrink-0"
          style={{ color: statusColor(f.status) }}
        >
          {statusLabel(f.status)}
        </span>
        <button
          data-testid={`git-changes-flat-file-${repo ?? "workspace"}-${f.path}`}
          onClick={() => openDiff(f.path)}
          className="text-[13px] font-mono truncate flex-1 text-left"
          style={{ color: "var(--text-secondary)" }}
        >
          {f.path}
        </button>
        {!repo && f.path.startsWith("projects/") && (
          <button
            data-testid={`git-changes-flat-open-file-${f.path}`}
            onClick={(e) => {
              e.stopPropagation();
              window.open(
                `/view/${f.path.replace(/^projects\//, "")}`,
                "_self",
              );
            }}
            className="opacity-0 group-hover:opacity-100 transition-opacity p-0.5 rounded"
            style={{ color: "var(--text-tertiary)" }}
            title="Open file"
          >
            <ExternalLink size={13} />
          </button>
        )}
      </div>
    );
  };

  const renderSidebarList = () => (
    <FileChangeList
      files={displayFiles}
      activeFile={activeDiff}
      onFileClick={openDiff}
      viewMode={viewMode}
      onViewModeChange={setViewMode}
      compact
    />
  );

  // Diff detail view
  if (activeDiff) {
    const diffEl = (
      <div>
        <div className="flex items-center gap-3 mb-4">
          <button
            data-testid={`git-changes-back-${repo ?? "workspace"}`}
            onClick={() => {
              setActiveDiff(null);
              onOpenFileChange?.(null);
            }}
            className="flex items-center gap-1.5 text-sm rounded-md px-2 py-1 transition-colors"
            style={{ color: "var(--text-secondary)" }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = "var(--bg-hover)";
              e.currentTarget.style.color = "var(--text-primary)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = "transparent";
              e.currentTarget.style.color = "var(--text-secondary)";
            }}
          >
            <ArrowLeft size={14} />
            Back
          </button>
        </div>
        {diffLoading ? (
          <p className="text-sm" style={{ color: "var(--text-muted)" }}>
            Loading diff...
          </p>
        ) : notice ? (
          <p className="text-sm" data-testid="git-changes-notice" style={{ color: "var(--text-muted)" }}>
            {notice}
          </p>
        ) : (
          <FileViewer
            key={activeDiff}
            path={activeDiff}
            diff={diffContent}
            content={fileContent}
            status={viewerStatus(files.find((f) => f.path === activeDiff)?.status)}
            uncommitted
            defaultMode="diff"
            highlight={highlight}
          />
        )}
      </div>
    );

    if (showListSidebar && !nested) {
      return (
        <div className="md:flex md:gap-4">
          {/*
            `w-[240px]` is GONE rather than overridden: the hook starts a drag
            from React state, never a measurement, so a width class still in
            the cascade would leave the rendered tree disagreeing with the
            reported one.

            `sticky` survives untouched, and no `relative` joins it. The rail
            is absolutely positioned and the reflex fix — adding `relative` —
            would have REPLACED the sticky; a sticky box is already a
            positioned box, so it is the rail's containing block as it stands.

            The scrolling moved one level in for the rail's sake: an absolute
            child of a scroll container scrolls away with the content, and a
            resize rail that disappears when you scroll the tree is no rail at
            all. The CAP moved in with it, and its number had to change to keep
            the box the height it was — preflight sets `box-sizing:
            border-box`, so `max-h-[calc(100vh-120px)]` on the aside capped the
            BORDER box, and the content it left room for was that minus the
            aside's `p-2` (8px twice) and its 1px border (twice): 18px. The
            inner div has neither, so the cap reads `calc(100vh-138px)` here
            and the tree scrolls exactly where it did.
          */}
          <aside
            data-testid="git-changes-tree"
            className="hidden md:block shrink-0 self-start sticky top-4 rounded-lg p-2"
            style={{
              background: "var(--bg-base)",
              border: "1px solid var(--border-subtle)",
              ...(tree.isMobile ? null : { width: `${tree.width}px` }),
            }}
          >
            <div className="max-h-[calc(100vh-138px)] overflow-y-auto">
              {renderSidebarList()}
            </div>
            {/* The inner edge: the seam with the diff. */}
            <PaneResizer
              name="git-changes"
              edge="right"
              label="Resize the changed-file tree"
              {...tree.handleProps}
            />
          </aside>
          <div className="flex-1 min-w-0">{diffEl}</div>
        </div>
      );
    }
    return diffEl;
  }

  return (
    <div>
      {/* Header */}
      {!nested && (
        <div className="flex items-center gap-3 mb-4">
          <GitBranch
            className="w-4 h-4"
            style={{ color: "var(--text-tertiary)" }}
          />
          {title && <span className="text-sm font-semibold">{title}</span>}
          {branch && (
            <BranchPicker
              branches={branches}
              value={branch}
              onChange={(next) => handleCheckout(next)}
              disabled={!!loading}
              align="left"
              triggerClassName="text-xs px-2 py-0.5 rounded-full font-mono cursor-pointer flex items-center gap-1 transition-colors"
              triggerStyle={{
                background: "var(--bg-elevated)",
                color: "var(--text-secondary)",
              }}
              trigger={<>{loading === "switching" ? "switching..." : branch}</>}
            />
          )}
          {branch && showBranchCopy && (
            <CopyIconButton
              value={branch}
              label="Copy branch"
              data-testid="git-changes-copy-branch"
            />
          )}
          <span className="text-xs" style={{ color: "var(--text-muted)" }}>
            {displayFiles.length}
            {fileFilter && displayFiles.length !== files.length
              ? `/${files.length}`
              : ""}{" "}
            changed
          </span>
          {displayFiles.length > 0 && (
            <div
              className="flex rounded-md overflow-hidden ml-auto"
              style={{ border: "1px solid var(--border-default)" }}
            >
              <button
                data-testid={`git-changes-view-flat-${repo ?? "workspace"}`}
                onClick={() => setViewMode("flat")}
                className="p-1 transition-colors"
                style={{
                  background:
                    viewMode === "flat" ? "var(--bg-active)" : "transparent",
                  color:
                    viewMode === "flat"
                      ? "var(--text-primary)"
                      : "var(--text-tertiary)",
                }}
                title="Flat list"
              >
                <List size={13} />
              </button>
              <button
                data-testid={`git-changes-view-tree-${repo ?? "workspace"}`}
                onClick={() => setViewMode("tree")}
                className="p-1 transition-colors"
                style={{
                  background:
                    viewMode === "tree" ? "var(--bg-active)" : "transparent",
                  color:
                    viewMode === "tree"
                      ? "var(--text-primary)"
                      : "var(--text-tertiary)",
                  borderLeft: "1px solid var(--border-default)",
                }}
                title="Tree view"
              >
                <FolderTree size={13} />
              </button>
            </div>
          )}
        </div>
      )}

      {checkoutError && (() => {
        const wtMatch = checkoutError.match(/already checked out at '([^']+)'/i)
          || checkoutError.match(/is already used by worktree at '([^']+)'/i);
        const wtPath = wtMatch?.[1];
        return (
          <div
            className="mb-4 rounded-lg p-3 text-[12px] font-mono whitespace-pre-wrap"
            style={{
              background: wtPath
                ? "color-mix(in srgb, var(--yellow) 8%, transparent)"
                : "color-mix(in srgb, var(--red) 10%, transparent)",
              border: `1px solid color-mix(in srgb, ${wtPath ? "var(--yellow)" : "var(--red)"} 30%, transparent)`,
              color: wtPath ? "var(--yellow)" : "var(--red)",
            }}
          >
            <div className="flex items-center justify-between mb-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider font-sans">
                {wtPath ? "Branch in use by worktree" : "Checkout failed"}
              </span>
              <button
                data-testid={`git-changes-checkout-error-dismiss-${repo ?? "workspace"}`}
                onClick={() => setCheckoutError("")}
                className="text-[11px] font-sans px-1.5 py-0.5 rounded transition-colors"
                style={{ color: "var(--text-muted)" }}
                onMouseEnter={(e) =>
                  (e.currentTarget.style.color = "var(--text-primary)")
                }
                onMouseLeave={(e) =>
                  (e.currentTarget.style.color = "var(--text-muted)")
                }
              >
                dismiss
              </button>
            </div>
            {wtPath
              ? <span className="font-sans text-[12px]" style={{ color: "var(--text-secondary)" }}>This branch is checked out in a worktree at <span className="font-mono">{wtPath}</span></span>
              : checkoutError}
          </div>
        );
      })()}

      {displayFiles.length === 0 && !fileFilter ? (
        <p className="text-sm" style={{ color: "var(--text-muted)" }}>
          No changes
        </p>
      ) : displayFiles.length === 0 && fileFilter ? (
        <p className="text-sm" style={{ color: "var(--text-muted)" }}>
          No matching files
        </p>
      ) : (
        <>
          {/* File list */}
          <div className="space-y-0.5 mb-4">
            {viewMode === "flat"
              ? displayFiles.map((f) => renderFlatFileRow(f))
              : renderTreeNode(fileTree, 0)}
          </div>

          {/* Stage + Commit — behind a disclosure when advancedCommit is set, because
              manual commits here are how generated code reached two hosts separately. */}
          {!nested && showCommit && advancedCommit && !advancedOpen && (
            <button
              data-testid={`git-changes-advanced-toggle-${repo ?? "workspace"}`}
              onClick={() => setAdvancedOpen(true)}
              className="text-xs px-2 py-1 rounded-md transition-colors"
              style={{ color: "var(--text-muted)", background: "var(--bg-elevated)" }}
            >
              ▸ Advanced: stage &amp; commit
            </button>
          )}
          {!nested && showCommit && (!advancedCommit || advancedOpen) && (
            <>
              <div className="flex gap-2 mb-4">
                <button
                  data-testid={`git-changes-stage-selected-${repo ?? "workspace"}`}
                  onClick={() => stageFiles([...selected])}
                  disabled={selected.size === 0 || !!loading}
                  className="px-3 py-1.5 text-sm rounded-md transition-colors disabled:opacity-30"
                  style={{
                    background: "var(--bg-elevated)",
                    color: "var(--text-secondary)",
                  }}
                >
                  Stage selected ({selected.size})
                </button>
                <button
                  data-testid={`git-changes-stage-all-${repo ?? "workspace"}`}
                  onClick={() => stageFiles(files.map((f) => f.path))}
                  disabled={!!loading}
                  className="px-3 py-1.5 text-sm rounded-md transition-colors disabled:opacity-30"
                  style={{
                    background: "var(--bg-elevated)",
                    color: "var(--text-secondary)",
                  }}
                >
                  Stage all
                </button>
              </div>

              <div
                className="pt-4"
                style={{ borderTop: "1px solid var(--border-subtle)" }}
              >
                <textarea
                  value={commitMsg}
                  onChange={(e) => setCommitMsg(e.target.value)}
                  placeholder="Commit message..."
                  className="w-full rounded-lg p-3 text-sm font-mono resize-none h-20 focus:outline-none transition-colors"
                  style={{
                    background: "var(--bg-base)",
                    border: "1px solid var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                  onFocus={(e) =>
                    (e.currentTarget.style.borderColor = "var(--accent)")
                  }
                  onBlur={(e) =>
                    (e.currentTarget.style.borderColor =
                      "var(--border-default)")
                  }
                />
                <div className="flex items-center gap-2 mt-3">
                  <button
                    data-testid={`git-changes-commit-${repo ?? "workspace"}`}
                    onClick={() => commit(false)}
                    disabled={!commitMsg.trim() || !!loading}
                    className="flex items-center gap-1.5 px-4 py-2 text-sm rounded-md font-medium transition-colors disabled:opacity-30"
                    style={{
                      background: "var(--accent)",
                      color: "var(--bg-base)",
                    }}
                  >
                    <Check className="w-3.5 h-3.5" />
                    Commit
                  </button>
                  <button
                    data-testid={`git-changes-commit-and-push-${repo ?? "workspace"}`}
                    onClick={() => commit(true)}
                    disabled={!commitMsg.trim() || !!loading}
                    className="flex items-center gap-1.5 px-4 py-2 text-sm rounded-md transition-colors disabled:opacity-30"
                    style={{
                      background: "var(--bg-elevated)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Commit & Push
                  </button>
                </div>
                {loading && (
                  <p
                    className="text-xs mt-2"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {loading}...
                  </p>
                )}
              </div>
            </>
          )}
        </>
      )}
      {/* Outside the list: a push rejected after committing the last file still shows. */}
      {actionError && (
        <p role="alert" className="text-xs mt-2" style={{ color: "var(--red)" }}>
          {actionError}
        </p>
      )}
    </div>
  );
}
