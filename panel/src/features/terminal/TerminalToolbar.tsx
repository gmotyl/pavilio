import { useState, useRef, useEffect, useLayoutEffect } from "react";
import {
  Plus,
  Maximize,
  Maximize2,
  Minimize,
  LayoutGrid,
  X,
  ChevronDown,
  FolderGit2,
  RotateCw,
  ListFilter,
} from "lucide-react";
import type { SessionMeta, CreateSessionOpts } from "./useTerminalSessions";
import { nextProjectName, sessionLabel } from "./useTerminalSessions";
import { useProjectColors } from "./useProjectColors";
import { useOsUsers } from "./useOsUsers";
import { useDefaultTerminalUsers } from "./useDefaultTerminalUsers";
import { TerminalActivityLed } from "./TerminalActivityLed";
import { ProjectMark } from "../projects/ProjectMark";
import { nameColor, usePanelTheme } from "../projects/nameColor";
import { TerminalDisconnectedBadge } from "./TerminalDisconnectedBadge";
import { ConfirmCloseTerminalModal } from "./ConfirmCloseTerminalModal";
import { killedOf } from "./bulkCloseTargets";
import { LayoutPresetMenu } from "./LayoutPresetMenu";
import { MinimisedTray } from "./MinimisedTray";
import { useSessionContextMenu } from "./SessionContextMenu";
import type { LayoutPreset } from "./tileLayout";
import type { RepoEntry } from "../projects/useProjects";

interface Props {
  sessions: SessionMeta[];
  focusedId: string | null;
  maximized: boolean;
  currentProject: string;
  repos?: RepoEntry[];
  onFocus: (id: string) => void;
  onCreate: (opts?: CreateSessionOpts) => void;
  /** Kill a session; resolves `false` when the DELETE failed. */
  onDelete: (id: string) => Promise<boolean | void> | void;
  onRename: (id: string, name: string) => void;
  onToggleMaximize: () => void;
  onReorder: (fromId: string, toId: string) => void;
  onReconnect?: () => void;
  /** One-shot: keep only busy and attention terminals in the grid. */
  onAttentionFilter?: () => void;
  onApplyPreset?: (preset: LayoutPreset) => void;
  /** Sessions minimised on this surface, in session order — the tray's contents. */
  minimisedIds?: string[];
  /** Bring a minimised session back into the grid (and focus it). */
  onRestore?: (id: string) => void;
  /** Whether this surface's terminal fullscreen layer is open. */
  fullscreen?: boolean;
  /**
   * Toggle the terminal fullscreen layer. Absent, the control is not rendered:
   * the surface offers no layer (below `md`, or a caller that wires none).
   */
  onToggleFullscreen?: () => void;
}

export function TerminalToolbar({
  sessions,
  focusedId,
  maximized,
  currentProject,
  repos,
  onFocus,
  onCreate,
  onDelete,
  onRename,
  onToggleMaximize,
  onReorder,
  onReconnect,
  onAttentionFilter,
  onApplyPreset,
  minimisedIds = NONE,
  onRestore,
  fullscreen = false,
  onToggleFullscreen,
}: Props) {
  const [newOpen, setNewOpen] = useState(false);
  const [repoMenuOpen, setRepoMenuOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [pendingCloseId, setPendingCloseId] = useState<string | null>(null);
  const editInputRef = useRef<HTMLInputElement | null>(null);
  // Entering the rename state selects the whole name. Keyed on `editingId`
  // only: the toolbar re-renders on every session update, and re-selecting
  // then would swallow what the user is typing.
  useLayoutEffect(() => {
    if (editingId) editInputRef.current?.select();
  }, [editingId]);
  const pendingSession = sessions.find((s) => s.id === pendingCloseId);
  const draggedIdRef = useRef<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const { colorFor } = useProjectColors();
  const theme = usePanelTheme();
  const { users } = useOsUsers();
  const { defaultUsers, setDefaultUser } = useDefaultTerminalUsers();
  // Chips are for visible sessions only; minimised ones live in the tray.
  const visible =
    minimisedIds.length === 0
      ? sessions
      : sessions.filter((s) => !minimisedIds.includes(s.id));
  const minimised = sessions.filter((s) => minimisedIds.includes(s.id));
  // Close others / Close all act on the whole strip, the minimised tray included.
  const sessionMenu = useSessionContextMenu({ strip: sessions, kill: onDelete });

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (!rootRef.current) return;
      if (!rootRef.current.contains(e.target as Node)) {
        setNewOpen(false);
        setRepoMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  return (
    <div
      ref={rootRef}
      className="flex items-stretch shrink-0 relative"
      style={{
        borderBottom: "1px solid var(--border-subtle)",
        background: "var(--bg-surface)",
        height: "36px",
      }}
    >
      {/* Split "+ New" button: main click = current project; chevron = project picker */}
      <div
        className="relative flex items-stretch"
        style={{ borderRight: "1px solid var(--border-subtle)" }}
      >
        <button
          type="button"
          data-testid="terminal-toolbar-new"
          onClick={() => onCreate()}
          className="flex items-center gap-1.5 pl-3 pr-2 text-[12px] transition-colors"
          style={{ color: "var(--text-secondary)" }}
          onMouseEnter={(e) =>
            (e.currentTarget.style.background = "var(--bg-hover)")
          }
          onMouseLeave={(e) =>
            (e.currentTarget.style.background = "transparent")
          }
          title={`New terminal in ${currentProject}`}
        >
          <Plus size={13} />
          <span className="font-mono">{currentProject}</span>
        </button>
        <button
          type="button"
          data-testid="terminal-toolbar-new-chevron"
          onClick={() => setNewOpen((o) => !o)}
          className="flex items-center px-1.5 transition-colors"
          style={{
            color: "var(--text-muted)",
            borderLeft: "1px solid var(--border-subtle)",
          }}
          onMouseEnter={(e) =>
            (e.currentTarget.style.background = "var(--bg-hover)")
          }
          onMouseLeave={(e) =>
            (e.currentTarget.style.background = "transparent")
          }
          title="Choose which user to run as"
        >
          <ChevronDown size={12} />
        </button>
        {newOpen && (
          <div
            className="absolute left-0 top-full z-50 mt-[1px] min-w-[200px] rounded-md py-1 shadow-lg"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div
              className="px-3 py-1 text-[10px] tracking-[0.2em] uppercase"
              style={{ color: "var(--text-tertiary)" }}
            >
              Run new terminal as…
            </div>
            {users.map((u) => {
              const isDefault = defaultUsers[currentProject] === u.username;
              return (
                <button
                  key={u.username}
                  data-testid={`terminal-toolbar-new-user-${u.username}`}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDefaultUser(currentProject, u.username).catch((err) =>
                      console.warn(
                        `[terminal] failed to set default user for ${currentProject}`,
                        err,
                      ),
                    );
                    onCreate({ runAsUser: u.username });
                    setNewOpen(false);
                  }}
                  className="flex items-center justify-between w-full text-left px-3 py-1.5 text-[12px] font-mono transition-colors"
                  style={{
                    color: isDefault
                      ? "var(--accent, #f0c674)"
                      : "var(--text-secondary)",
                  }}
                  onMouseEnter={(e) =>
                    (e.currentTarget.style.background = "var(--bg-hover)")
                  }
                  onMouseLeave={(e) =>
                    (e.currentTarget.style.background = "transparent")
                  }
                >
                  <span>{u.username}</span>
                  {isDefault && (
                    <span
                      className="text-[9px] tracking-widest"
                      style={{ color: "var(--text-tertiary)" }}
                    >
                      DEFAULT
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
        {/* Repo picker: only shown when the current project has repos */}
        {repos && repos.length > 0 && (
          <div className="relative flex items-stretch">
            <button
              type="button"
              data-testid="terminal-toolbar-repo-menu"
              onClick={(e) => {
                e.stopPropagation();
                setRepoMenuOpen((v) => !v);
                setNewOpen(false);
              }}
              className="flex items-center px-1.5 transition-colors"
              style={{
                color: "var(--text-muted)",
                borderLeft: "1px solid var(--border-subtle)",
              }}
              onMouseEnter={(e) =>
                (e.currentTarget.style.background = "var(--bg-hover)")
              }
              onMouseLeave={(e) =>
                (e.currentTarget.style.background = "transparent")
              }
              title="New terminal in repo"
            >
              <FolderGit2 size={12} />
            </button>
            {repoMenuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute left-0 top-full z-50 mt-[1px] min-w-[240px] rounded-md py-1 shadow-lg"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div
                  className="px-3 py-1 text-[10px] tracking-[0.2em] uppercase"
                  style={{ color: "var(--text-tertiary)" }}
                >
                  New terminal in repo…
                </div>
                {repos.map((repo) => (
                  <button
                    key={repo.path}
                    data-testid={`terminal-toolbar-new-repo-${repo.path}`}
                    type="button"
                    // A repo whose path is not on this machine cannot host a
                    // terminal: listed for context, but not clickable.
                    disabled={!repo.present}
                    onClick={() => {
                      if (!repo.present) return;
                      setRepoMenuOpen(false);
                      const name = nextProjectName(repo.name, sessions);
                      onCreate({ cwd: repo.path, name });
                    }}
                    className="flex flex-col items-start w-full px-3 py-2 text-left transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    onMouseEnter={(e) => {
                      if (repo.present)
                        e.currentTarget.style.background = "var(--bg-hover)";
                    }}
                    onMouseLeave={(e) =>
                      (e.currentTarget.style.background = "transparent")
                    }
                  >
                    <span
                      className="text-[12px] font-mono"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {repo.name}
                    </span>
                    <span
                      className="text-[10px] font-mono truncate w-full"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {repo.path}
                    </span>
                    {!repo.present && (
                      <span
                        className="text-[10px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        Not on this machine
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Session chips: their natural width first, scrolling only when the strip
          is out of room. What they leave goes to the spacer and the tray. */}
      <div
        className="flex items-stretch overflow-x-auto min-w-0 scrollbar-none"
        style={{ flex: "0 1 auto" }}
      >
        {visible.map((s) => {
          const focused = s.id === focusedId;
          const editing = editingId === s.id;
          const chipColor = colorFor(s.project);
          return (
            <div
              key={s.id}
              data-testid={`terminal-toolbar-chip-${s.id}`}
              className="group relative flex items-center gap-1.5 px-2.5 text-[12px] shrink-0 transition-colors"
              style={{
                borderRight: "1px solid var(--border-subtle)",
                borderLeft: dragOverId === s.id ? "2px solid var(--accent, #f0c674)" : "2px solid transparent",
                background: focused ? "var(--bg-base)" : "transparent",
                borderTop: `1.5px solid ${chipColor}`,
                opacity: focused ? 1 : 0.75,
                color: focused
                  ? "var(--text-primary)"
                  : "var(--text-secondary)",
                cursor: "grab",
              }}
              draggable={!editing}
              onDragStart={(e) => {
                draggedIdRef.current = s.id;
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (s.id !== draggedIdRef.current) setDragOverId(s.id);
              }}
              onDragLeave={() => setDragOverId(null)}
              onDrop={(e) => {
                e.preventDefault();
                if (draggedIdRef.current && draggedIdRef.current !== s.id) {
                  onReorder(draggedIdRef.current, s.id);
                }
                draggedIdRef.current = null;
                setDragOverId(null);
              }}
              onDragEnd={() => {
                draggedIdRef.current = null;
                setDragOverId(null);
              }}
              onClick={() => onFocus(s.id)}
              onContextMenu={(e) => sessionMenu.onContextMenu(e, s)}
              onMouseEnter={(e) => {
                if (!focused)
                  e.currentTarget.style.background = "var(--bg-hover)";
              }}
              onMouseLeave={(e) => {
                if (!focused)
                  e.currentTarget.style.background = "transparent";
              }}
            >
              <TerminalActivityLed sessionId={s.id} />
              {/* Always shown, so a project reads at a glance on /terminals. */}
              <ProjectMark project={s.project} size={20} />
              {editing ? (
                <input
                  ref={editInputRef}
                  autoFocus
                  defaultValue={s.name}
                  className="bg-transparent outline-none text-[12px] min-w-[60px]"
                  style={{ color: "var(--text-primary)" }}
                  onBlur={(e) => {
                    onRename(s.id, e.target.value.trim() || s.name);
                    setEditingId(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter")
                      (e.target as HTMLInputElement).blur();
                    if (e.key === "Escape") setEditingId(null);
                  }}
                  onClick={(e) => e.stopPropagation()}
                />
              ) : (
                <span
                  className="font-mono truncate max-w-[140px]"
                  style={{ color: nameColor(chipColor, theme), fontWeight: focused ? 600 : undefined }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setEditingId(s.id);
                  }}
                  title={`${sessionLabel(s)} — double-click to rename`}
                >
                  {sessionLabel(s)}
                </span>
              )}
              {/* Sits before the close ×, and unlike it is never hover-gated:
                  a warning the user has to hover to find is not a warning. */}
              <TerminalDisconnectedBadge sessionId={s.id} />
              <button
                type="button"
                data-testid={`terminal-toolbar-close-${s.id}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setPendingCloseId(s.id);
                }}
                className="opacity-0 group-hover:opacity-100 p-0.5 rounded transition-all"
                style={{ color: "var(--text-muted)" }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.color = "var(--red, #f7768e)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.color = "var(--text-muted)";
                }}
                title="Kill session"
              >
                <X size={10} />
              </button>
            </div>
          );
        })}
      </div>

      <MinimisedTray sessions={minimised} onRestore={(id) => onRestore?.(id)} />

      {/* Right actions: icon-only, each named and explained by its tooltip. */}
      <div
        className="flex items-stretch shrink-0"
        style={{ borderLeft: "1px solid var(--border-subtle)" }}
      >
        {/* An action, not a toggle — so no pressed/active state. */}
        <button
          type="button"
          data-testid="terminal-toolbar-attention-filter"
          onClick={() => onAttentionFilter?.()}
          disabled={!focusedId}
          aria-label="Attention filter"
          className="flex items-center px-2.5 transition-colors disabled:opacity-40"
          style={{ color: "var(--text-secondary)" }}
          onMouseEnter={(e) => {
            if (focusedId) e.currentTarget.style.background = "var(--bg-hover)";
          }}
          onMouseLeave={(e) =>
            (e.currentTarget.style.background = "transparent")
          }
          title="Keep only busy and attention terminals"
        >
          <ListFilter size={13} />
        </button>
        <button
          type="button"
          data-testid="terminal-toolbar-reconnect"
          onClick={() => onReconnect?.()}
          disabled={!focusedId}
          aria-label="Reconnect"
          className="flex items-center px-2.5 transition-colors disabled:opacity-40"
          style={{ color: "var(--text-secondary)" }}
          onMouseEnter={(e) => {
            if (focusedId) e.currentTarget.style.background = "var(--bg-hover)";
          }}
          onMouseLeave={(e) =>
            (e.currentTarget.style.background = "transparent")
          }
          // Plural since the control fans out: it repairs every disconnected
          // session, and falls back to repainting the focused one.
          title="Reconnect every disconnected terminal (or repaint the focused one)"
        >
          <RotateCw size={13} />
        </button>
        {onToggleFullscreen && (
          // ⛶ enters the layer, ⤡ leaves it — the same pair as the cell header.
          <button
            type="button"
            data-testid="terminal-toolbar-fullscreen"
            onClick={onToggleFullscreen}
            aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen terminal"}
            aria-pressed={fullscreen}
            className={`flex items-center px-2.5 transition-colors${fullscreen ? " is-active" : ""}`}
            style={{ color: "var(--text-secondary)" }}
            onMouseEnter={(e) => (e.currentTarget.style.background = "var(--bg-hover)")}
            onMouseLeave={(e) => (e.currentTarget.style.background = "")}
            title={fullscreen ? "Exit fullscreen" : "Fullscreen: tab strip and grid over the whole panel"}
          >
            {fullscreen ? <Minimize size={13} /> : <Maximize size={13} />}
          </button>
        )}
        <button
          type="button"
          data-testid="terminal-toolbar-maximize"
          onClick={onToggleMaximize}
          disabled={visible.length === 0}
          aria-label={maximized ? "Grid" : "Maximise"}
          aria-pressed={maximized}
          className={`flex items-center px-2.5 transition-colors disabled:opacity-40${maximized ? " is-active" : ""}`}
          style={{ color: "var(--text-secondary)" }}
          onMouseEnter={(e) => {
            if (visible.length > 0)
              e.currentTarget.style.background = "var(--bg-hover)";
          }}
          onMouseLeave={(e) => (e.currentTarget.style.background = "")}
          title={
            maximized
              ? "Back to grid (Esc or Cmd+Shift+Enter)"
              : "Maximise focused (Cmd+Shift+Enter)"
          }
        >
          {/* Four squares in Max — the same icon the shown cell's control uses. */}
          {maximized ? <LayoutGrid size={13} /> : <Maximize2 size={13} />}
        </button>
        <LayoutPresetMenu
          count={visible.length}
          onApply={(preset) => onApplyPreset?.(preset)}
        />
      </div>

      {sessionMenu.element}
      <ConfirmCloseTerminalModal
        session={
          pendingSession
            ? { id: pendingSession.id, name: pendingSession.name, todo: pendingSession.todo }
            : null
        }
        onCancel={() => setPendingCloseId(null)}
        onConfirm={(ids) => {
          setPendingCloseId(null);
          return killedOf(ids, onDelete);
        }}
      />
    </div>
  );
}

const NONE: string[] = [];

export default TerminalToolbar;
