import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { LayoutGrid, Maximize, Maximize2, Minimize, Minus, Printer, X } from "lucide-react";
import { TerminalView } from "./TerminalView";
import type { BufferSnapshot, TerminalHandle } from "./TerminalView";
import { sessionLabel, type SessionMeta } from "./useTerminalSessions";
import { useProjectColors } from "./useProjectColors";
import { TerminalActivityLed } from "./TerminalActivityLed";
import { ProjectMark } from "../projects/ProjectMark";
import { PlayerSlotOnScreen } from "../speech/PlayerSlot";
import { notePlayerSlotsMoved } from "../speech/playerSlots";
import { ProjectTabsList } from "../projects/ProjectTabs";
import { useProjectTabs } from "../projects/useProjectTabs";
import { useProjects } from "../projects/useProjects";
import { nameColor, usePanelTheme } from "../projects/nameColor";
import { TerminalDisconnectedBadge } from "./TerminalDisconnectedBadge";
import { ProjectColorPicker } from "./ProjectColorPicker";
import { CellSpeakButton } from "./CellSpeakButton";
import { dismissAttentionOnArrival } from "./attentionArrival";
import { CellSpeechControlsToggle } from "./CellSpeechControlsToggle";
import { ConfirmCloseTerminalModal } from "./ConfirmCloseTerminalModal";
import { killedOf } from "./bulkCloseTargets";
import { useSessionContextMenu } from "./SessionContextMenu";
import { TerminalViewportModal } from "./TerminalViewportModal";
import { visibleSessionId } from "./visibleSession";
import {
  TerminalPlacementOverlay,
  type PlacementOverlayHandle,
} from "./TerminalPlacementOverlay";
import { TerminalSeamHandles } from "./TerminalSeamHandles";
import { TerminalFullscreenLayer } from "./TerminalFullscreenLayer";
import type { GridSpeech } from "../speech/types";
import type { LayoutCommitKind } from "./orderingReducer";
import { GRID, expandPreset, getLayoutPresets, type TileLayout } from "./tileLayout";
import { MOBILE_QUERY } from "../../lib/breakpoints";

/**
 * The cell header's speech wiring is {@link GridSpeech}, owned by
 * `features/speech/types.ts` — the feature that implements it — so the two
 * features do not import each other.
 *
 * It is a **required** prop here and deliberately so: when it was optional a
 * surface that forgot it left every cell `empty`, every callback a no-op, and
 * the whole suite green. The type is only half the guard — vitest transpiles
 * without typechecking — so `features/speech/__tests__/autoplay.integration.test.tsx`
 * mounts the real surfaces and reads the header attributes. The runtime `?.`
 * below is the other half: a cell that somehow arrives without a host degrades
 * to `empty` rather than throwing in the middle of a terminal grid.
 */

interface Props {
  sessions: SessionMeta[];
  focusedId: string | null;
  maximized: boolean;
  onFocus: (id: string) => void;
  /** Kill a session; may resolve `false` when the DELETE failed. */
  onExit: (id: string) => Promise<boolean | void> | void;
  onReady?: (sessionId: string, handle: TerminalHandle) => void;
  onRename?: (id: string, name: string) => void;
  /** The committed tiling. Empty means "no custom shape": the default preset is used. */
  tiles?: TileLayout;
  /**
   * Commit a layout a gesture computed and displayed. `kind` tells the scope which
   * gesture produced it: a placement re-derives the session order from the tiling,
   * a seam resize must not (see ADR 0008's amendment).
   */
  onPlace?: (layout: TileLayout, kind: LayoutCommitKind) => void;
  /** See {@link GridSpeech}. Required: a surface that forgets it is silent. */
  speech: GridSpeech;
  /**
   * Sessions minimised on this surface, never tiled. In the grid they are
   * unmounted and parked in the terminal instance pool — process, socket and
   * activity LED live on; only Max and mobile keep them mounted, hidden.
   */
  minimisedIds?: string[];
  /** Take a session out of the grid (the cell header's minimise). */
  onMinimise?: (id: string) => void;
  /** Flip Max — the same toggle the toolbar's Max/Grid control calls. */
  onToggleMaximize?: () => void;
  /** The session whose cell fullscreen layer is open, if any. */
  fullscreenCellId?: string | null;
  /**
   * Toggle a cell's fullscreen layer. Absent, no cell header carries the
   * control; it is desktop only either way.
   */
  onToggleCellFullscreen?: (id: string) => void;
}

export function TerminalLayoutGrid({
  sessions,
  focusedId,
  maximized,
  onFocus,
  onExit,
  onReady,
  onRename,
  tiles,
  onPlace,
  speech,
  minimisedIds,
  onMinimise,
  onToggleMaximize,
  fullscreenCellId = null,
  onToggleCellFullscreen,
}: Props) {
  const [isMobile, setIsMobile] = useState(
    () => window.matchMedia(MOBILE_QUERY).matches,
  );
  // Imperative, not state: a re-render inside the browser's dragstart dispatch makes
  // Chrome abandon the drag before it starts. See PlacementOverlayHandle.
  const overlayRef = useRef<PlacementOverlayHandle | null>(null);
  const [pendingCloseId, setPendingCloseId] = useState<string | null>(null);
  const pendingSession = sessions.find((s) => s.id === pendingCloseId);
  // The live layout during a seam drag. Held here rather than in the handles so
  // the cells themselves follow the boundary: every intermediate position is a
  // valid tiling, so there is nothing to preview and no overlay is involved.
  const [seamDraft, setSeamDraft] = useState<TileLayout | null>(null);
  const gridWrapRef = useRef<HTMLDivElement | null>(null);
  const [gridBox, setGridBox] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const mq = window.matchMedia(MOBILE_QUERY);
    const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  const count = sessions.length;

  // A seam drag converts pixels to zones, so it needs the grid's box in px. The
  // handles never measure the DOM themselves — their own geometry is pure CSS —
  // so the one measurement the gesture needs is taken here, and only while the
  // tiling is the branch on screen.
  useLayoutEffect(() => {
    const el = gridWrapRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setGridBox((box) =>
        box.width === rect.width && box.height === rect.height
          ? box
          : { width: rect.width, height: rect.height },
      );
    };
    measure();
    // jsdom has no ResizeObserver, and neither do older Safaris; a window resize
    // catches every case that actually changes the grid's box there.
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isMobile, maximized, count]);

  const onSeamDraft = useCallback((layout: TileLayout | null) => {
    setSeamDraft(layout);
  }, []);

  // One write per gesture, and flagged as a resize: the scope keeps the session
  // order it already had rather than re-deriving it from the moved tiling.
  const onSeamResize = useCallback(
    (layout: TileLayout) => {
      onPlace?.(layout, "resize");
    },
    [onPlace],
  );

  // The committed tiling, or the default preset for the visible count when the caller
  // has none stored. The real caller always passes `tiles` (as `[]` when no custom
  // shape exists), so treat empty the same as absent rather than rendering nothing.
  // Minimised sessions are never tiled, so the fallback expands over the rest.
  const visibleIds = sessions
    .map((s) => s.id)
    .filter((id) => !minimisedIds?.includes(id));
  const resolvedTiles: TileLayout =
    seamDraft ??
    (tiles && tiles.length > 0
      ? tiles
      : expandPreset(
          visibleIds,
          getLayoutPresets(visibleIds.length)[0] ?? { label: "", slots: [] },
        ));
  // After the commit that moved the cells; as text, because the fallback above is a new array each time.
  const tiling = JSON.stringify(resolvedTiles);
  useLayoutEffect(notePlayerSlotsMoved, [tiling]);
  const sessionById = new Map(sessions.map((s) => [s.id, s]));
  // A rectangle whose session is not in the list: a restore is bringing it back (the
  // ordering keeps its place while `restorePending`). The gestures would resize or place
  // over that blank place as if it were a terminal, so they are held until it is filled;
  // the tiling itself is untouched, so the place survives for the session it belongs to.
  const holdsAbsent = resolvedTiles.some((tile) => !sessionById.has(tile.sessionId));

  const sessionMenu = useSessionContextMenu({ strip: sessions, kill: onExit });
  const modal = (
    <>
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
        return killedOf(ids, onExit);
      }}
    />
    </>
  );

  if (count === 0) {
    return (
      <>
        <div
          className="flex items-center justify-center h-full"
          style={{ color: "var(--text-muted)" }}
        >
          <div className="text-center space-y-2">
            <div
              className="text-xs uppercase tracking-[0.2em]"
              style={{ color: "var(--text-tertiary)" }}
            >
              No terminals
            </div>
            <div className="text-[13px]">
              Use <span className="font-mono">New Terminal</span> above to start
            </div>
          </div>
        </div>
        {modal}
      </>
    );
  }

  // Each cell sits in its own layer host, always mounted, so lifting it into
  // fullscreen restyles the same DOM instead of re-rendering the cell (and its
  // pooled xterm) somewhere else. Closed, the host is `display: contents` and
  // the cell stays a grid item. Never on a phone, which has no controls.
  const fullscreenId = isMobile ? null : fullscreenCellId;
  // Mobile and Max show one cell. Same pick as the surface's shortcut bar: never a minimised session.
  const visibleId =
    isMobile || maximized
      ? visibleSessionId(
          sessions.filter((s) => visibleIds.includes(s.id)),
          focusedId,
        )
      : null;
  // The one cell that hides the rest, which stay mounted behind it; null while the grid shows all.
  const soleId = fullscreenId ?? visibleId;
  const cell = (session: SessionMeta, style?: React.CSSProperties) => (
    <PlayerSlotOnScreen.Provider key={session.id} value={soleId === null || session.id === soleId}>
      {layeredCell(session, style)}
    </PlayerSlotOnScreen.Provider>
  );
  const layeredCell = (session: SessionMeta, style?: React.CSSProperties) => (
    <TerminalFullscreenLayer open={session.id === fullscreenId} kind="cell">
      <TerminalCell
        session={session}
        focused={session.id === focusedId}
        onFocus={onFocus}
        onExit={onExit}
        onRequestExit={setPendingCloseId}
        onHeaderContextMenu={(e) => sessionMenu.onContextMenu(e, session)}
        onReady={onReady}
        onRename={onRename}
        onDragStart={() => {
          if (!holdsAbsent) overlayRef.current?.begin(session.id);
        }}
        onDragEnd={() => overlayRef.current?.end()}
        // The last visible session cannot leave the grid: an empty grid with
        // live sessions behind it would be a dead end.
        canMinimise={visibleIds.length > 1}
        onMinimise={onMinimise}
        // Mobile always shows one terminal, so there is nothing to maximise.
        showMaximise={!isMobile}
        maximized={maximized}
        onMaximise={() => {
          // In Max the control reads Grid and only turns Max off, keeping focus.
          // Otherwise the pressed cell is the one Max shows — focus it first so
          // the toggle does not maximise whichever cell had focus before.
          if (!maximized) onFocus(session.id);
          onToggleMaximize?.();
        }}
        showFullscreen={!isMobile && !!onToggleCellFullscreen}
        fullscreen={session.id === fullscreenId}
        onToggleFullscreen={() => onToggleCellFullscreen?.(session.id)}
        speech={speech}
        style={{ height: "100%", ...style }}
      />
    </TerminalFullscreenLayer>
  );

  // Mobile OR explicit maximize: render only focused (or first) fullscreen.
  // Keep ALL other sessions mounted (hidden) so their terminal state survives.
  let body: React.ReactNode;
  if (isMobile || maximized) {
    body = (
      <div className="relative w-full h-full">
        {sessions.map((s) => (
          <div
            key={s.id}
            className="absolute inset-0"
            style={{
              visibility: s.id === visibleId ? "visible" : "hidden",
              pointerEvents: s.id === visibleId ? "auto" : "none",
            }}
          >
            {cell(s)}
          </div>
        ))}
      </div>
    );
  } else {
    // One CSS grid of 48x48 zone tracks; each cell is placed by its tile's grid-area.
    // No nested columns and no gutter elements: the tiling carries the whole shape.

    body = (
      <div
        ref={gridWrapRef}
        className="relative h-full w-full"
        // The grid wrapper owns the drag events, not the overlay: nothing under the
        // cursor may change at dragstart, or Chromium abandons the drag on the spot.
        onDragOver={(e) => {
          // Only claim drags of our own. Calling preventDefault unconditionally would
          // make the grid a drop target for anything dragged in from outside the app —
          // a file from the desktop, text from another window — and silently eat it.
          if (!overlayRef.current?.isDragging()) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
          // Plain drag offers the window under the pointer — its centre and its four
          // edge bands — because that is the gesture reached for most often; Shift
          // paints an area anchored on the dragged window; Ctrl is the plain exchange
          // the grid has always had, and still wins when both modifiers are down.
          overlayRef.current?.over(
            e.clientX,
            e.clientY,
            e.ctrlKey ? "swap" : e.shiftKey ? "grow" : "target",
          );
        }}
        onDrop={(e) => {
          if (!overlayRef.current?.isDragging()) return;
          e.preventDefault();
          const next = overlayRef.current?.release() ?? null;
          if (next) onPlace?.(next, "placement");
        }}
      >
        <div
          data-testid="terminal-grid"
          className="h-full w-full grid"
          style={{
            gap: "4px",
            gridTemplateColumns: `repeat(${GRID}, 1fr)`,
            gridTemplateRows: `repeat(${GRID}, 1fr)`,
          }}
        >
          {resolvedTiles.map((tile) => {
            const s = sessionById.get(tile.sessionId);
            if (!s) return null;
            return cell(s, {
              gridColumn: `${tile.x + 1} / span ${tile.w}`,
              gridRow: `${tile.y + 1} / span ${tile.h}`,
              minWidth: 0,
              minHeight: 0,
            });
          })}
        </div>
        {/* One grab strip per seam, over the gutters. Below the overlay in the
            stack so a placement preview paints on top, which costs nothing: the
            overlay never takes pointer events. */}
        {count > 1 && !holdsAbsent && (
          <TerminalSeamHandles
            layout={resolvedTiles}
            onResize={onSeamResize}
            onDraft={onSeamDraft}
            box={gridBox}
          />
        )}
        {/* Always mounted, never hittable — see PlacementOverlayHandle. */}
        <TerminalPlacementOverlay
          ref={overlayRef}
          layout={resolvedTiles}
          nameOf={(id) => sessionById.get(id)?.name ?? id}
          onCancel={() => {}}
        />
      </div>
    );
  }

  return (
    <>
      {body}
      {modal}
    </>
  );
}

/**
 * The open tabs menu of the header's project tile. Mounted only while open, so
 * the projects list it reads `hasRepos` / `hasWiki` from is fetched per open,
 * not once per cell. A terminal session belongs to a live project, hence
 * `archived: false`. No tab is marked active (with no `section` the hook
 * would mark Overview), since the user is on a terminal, not a project tab.
 */
function ProjectTileTabs({
  project,
  anchor,
  onClose,
}: {
  project: string;
  anchor: DOMRect;
  onClose: () => void;
}) {
  const projects = useProjects();
  // The list starts empty and fills on its first fetch. Every live session's
  // project is in it, so empty means "not loaded yet": render no list until
  // then, rather than one whose Code / Wiki rows pop in under the finger.
  const loaded = projects.length > 0;
  const entry = projects.find((p) => p.name === project);
  const { tabs } = useProjectTabs({
    projectName: project,
    section: undefined,
    hasRepos: (entry?.repos?.length ?? 0) > 0,
    hasWiki: entry?.hasWiki ?? false,
    archived: false,
  });

  // Escape closes the menu — the backdrop click alone does not cover keyboard use.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // React events bubble through the portal to the React ancestors: the cell,
  // whose click focuses it, and the draggable header, whose contextmenu opens
  // the session menu and whose dragstart starts a placement drag — keep them
  // here. Stop only: the browser's own link menu and link drag still work.
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  const top = anchor.bottom + 2;

  // Portalled and `fixed`: the cell clips its overflow, and a cell in
  // fullscreen sits in a z-[90] layer the menu has to clear.
  return createPortal(
    <div
      onClick={stop}
      onMouseDown={stop}
      onContextMenu={stop}
      onDragStart={stop}
    >
      <div
        data-testid="terminal-cell-project-tabs-backdrop"
        className="fixed inset-0 z-[95]"
        onClick={onClose}
      />
      {loaded && (
        <div
          role="menu"
          aria-label={`${project} tabs`}
          className="fixed z-[96] min-w-[140px] overflow-y-auto rounded-md py-1 shadow-lg"
          style={{
            top,
            // Only the space below the anchor; the rest scrolls.
            maxHeight: `calc(100vh - ${top + 8}px)`,
            left: anchor.left,
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <ProjectTabsList
            tabs={tabs.map((t) => ({ ...t, active: false }))}
            onPick={onClose}
          />
        </div>
      )}
    </div>,
    document.body,
  );
}

interface CellProps {
  session: SessionMeta;
  focused: boolean;
  onFocus: (id: string) => void;
  onExit: (id: string) => void;
  onRequestExit: (id: string) => void;
  onHeaderContextMenu: (e: React.MouseEvent) => void;
  onReady?: (id: string, handle: TerminalHandle) => void;
  onRename?: (id: string, name: string) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  canMinimise: boolean;
  onMinimise?: (id: string) => void;
  showMaximise: boolean;
  maximized: boolean;
  onMaximise: () => void;
  showFullscreen: boolean;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  speech: GridSpeech;
  style?: React.CSSProperties;
}

function TerminalCell({
  session,
  focused,
  onFocus,
  onExit,
  onRequestExit,
  onHeaderContextMenu,
  onReady,
  onRename,
  onDragStart,
  onDragEnd,
  canMinimise,
  onMinimise,
  showMaximise,
  maximized,
  onMaximise,
  showFullscreen,
  fullscreen,
  onToggleFullscreen,
  speech,
  style,
}: CellProps) {
  const { colorFor } = useProjectColors();
  const accentColor = colorFor(session.project);
  // The project tile's tabs menu: the tile's rect while open, null when closed.
  const tileRef = useRef<HTMLButtonElement>(null);
  const [tabsAnchor, setTabsAnchor] = useState<DOMRect | null>(null);
  const closeTabs = useCallback(() => setTabsAnchor(null), []);
  const theme = usePanelTheme();
  const headerBg = `color-mix(in srgb, ${accentColor} 22%, rgb(15,16,20))`;
  const handleRef = useRef<TerminalHandle | null>(null);
  const [snapshot, setSnapshot] = useState<BufferSnapshot | null>(null);
  const [editingName, setEditingName] = useState(false);
  /**
   * The user's standing answer for THIS cell's speech row, or `null` while they
   * have not given one. `null` means shown: the row is a standing part of the
   * cell, not something to be found.
   *
   * It used to wait for the cell's first utterance — a bar over a cell that had
   * never spoken was a transport for nothing, and it landed over the top row,
   * which on a fresh terminal is where the prompt is. Both halves of that are
   * gone. The row is now IN FLOW, so it covers nothing; and its height has to
   * be spent at mount or the first utterance would resize the terminal, which
   * is the whole point of `speech-surface-in-flow`. The emptiness the old rule
   * answered is answered inside the row instead, by what it renders.
   *
   * So nothing about the SESSION is read here any more — only the user's own
   * choice, which is a boolean from the moment they make one and outranks
   * everything in both directions from then on.
   *
   * Owned here because the two components that care sit on opposite sides of
   * the cell: the header icon toggles it and `TerminalView` renders it.
   *
   * Deliberately NOT persisted and NOT in the speech host: it is a view
   * preference of one cell in one surface, while the armed cell is one value
   * per browser. The panel mounts the same cell in two surfaces at once when
   * the drawer is open, and each may reasonably show its own row.
   */
  const [barChoice, setBarChoice] = useState<boolean | null>(null);
  const speechBarVisible = barChoice ?? true;
  // Escape and Enter both end the edit by unmounting the input, which can
  // fire a blur on the way out. Commit exactly once: whichever key handled
  // it raises this flag and the blur that follows is ignored.
  const blurHandledRef = useRef(false);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  /**
   * The colour picker that rides the rename state, controlled from here so the
   * name field's Escape can close it before cancelling anything. It belongs to
   * one edit: every way of leaving the edit resets it.
   */
  const [pickerOpen, setPickerOpen] = useState(false);
  /** The rename edit group (name field + colour picker). */
  const groupRef = useRef<HTMLDivElement | null>(null);

  /**
   * The picker's own close requests (outside `mousedown`, trigger toggle).
   * Closing unmounts the popover, and a focused hex field with it, before the
   * browser moves focus — browsers fire no blur for a removed element, so the
   * group would never see focus leave and the edit would stay open with focus
   * on `body`. Hand focus back to the name field first: the browser's default
   * focus move that follows the `mousedown` then leaves *from* the name field,
   * and the group's `focusout` commits (or, for a click on the name field
   * itself, nothing happens and the edit stays).
   */
  const onPickerOpenChange = useCallback((next: boolean) => {
    if (!next) {
      // Any focused element inside the edit group other than the name field
      // (e.g. the hex field) is about to vanish with the popover.
      const active = document.activeElement;
      const input = nameInputRef.current;
      if (input && active && active !== input && groupRef.current?.contains(active)) {
        input.focus();
      }
    }
    setPickerOpen(next);
  }, []);

  // Entering the rename state selects the whole name, so typing replaces it.
  // Keyed on `editingName` alone: returning focus from the colour picker only
  // calls `focus()`, which keeps the caret and a half-typed name intact.
  useLayoutEffect(() => {
    if (editingName) nameInputRef.current?.select();
  }, [editingName]);

  const cancelRename = useCallback(() => {
    blurHandledRef.current = true;
    setPickerOpen(false);
    setEditingName(false);
  }, []);

  const commitRename = useCallback(
    (value: string) => {
      setPickerOpen(false);
      setEditingName(false);
      const next = value.trim();
      if (next && next !== session.name) onRename?.(session.id, next);
    },
    [onRename, session.id, session.name],
  );

  const openViewport = useCallback(() => {
    const snap = handleRef.current?.getBufferSnapshot();
    if (snap) setSnapshot(snap);
  }, []);

  // Cmd+U (Mac) / Ctrl+U (Windows/Linux) toggles the viewport reader for
  // the focused cell. Capture phase so we beat xterm's own keydown handler
  // and the browser's View Source default. Only the focused cell registers
  // the listener — all other cells stay silent so the shortcut is unambiguous.
  useEffect(() => {
    if (!focused) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "u") return;
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.shiftKey || e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
      setSnapshot((cur) => (cur ? null : handleRef.current?.getBufferSnapshot() ?? null));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [focused]);

  return (
    <div
      // Read by `focusedTerminalSurface`: focus on this cell's xterm or header
      // makes it the surface's focused cell (the Alt+Shift+C target).
      data-terminal-cell={session.id}
      className="relative w-full overflow-hidden rounded-md group flex flex-col"
      style={{
        height: "100%",
        ...style,
        cursor: "pointer",
        outline: focused
          ? `1.5px solid ${accentColor}`
          : "1px solid var(--border-subtle)",
        outlineOffset: focused ? "-1.5px" : "-1px",
        transition: "outline-color 150ms, outline-width 150ms",
      }}
      onClick={() => onFocus(session.id)}
      onDragEnd={onDragEnd}
    >
      {/* Cell header — the whole row is a drag handle for swapping cells */}
      <div
        data-terminal-cell-header=""
        className="flex items-center gap-1.5 shrink-0"
        // A definite height (mockup S's 30px) so the mark below can be a
        // fixed square: `aspect-ratio` on a stretched item in an auto-height
        // row resolves to a sliver in a real browser.
        style={{ background: headerBg, cursor: "grab", height: 30, padding: "0 8px" }}
        title="Drag to place this terminal"
        onContextMenu={onHeaderContextMenu}
        draggable
        onDragStart={(e) => {
          // jsdom's DragEvent constructor is missing, so tests dispatch drag events
          // without a dataTransfer — guard rather than assume it is present.
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = "move";
            // Firefox refuses to start a drag with an empty payload.
            e.dataTransfer.setData("text/plain", session.id);
          }
          onDragStart();
        }}
      >
        {/* A square the header's full height, flush with the cell's left edge:
            the negative margin undoes the header's left padding, the tile
            drops its radius and frame, and an inset shadow draws the right
            divider. 30px tile, 16px glyph and 4px of right margin before the
            LED, as mockup S. */}
        {/* The tile is a button opening the project's tabs. It cancels
            `dragstart` (HTML5 drag starts from the nearest draggable
            ancestor, the header) and keeps its press from focusing the cell. */}
        <button
          ref={tileRef}
          type="button"
          data-testid={`terminal-cell-project-tabs-${session.id}`}
          aria-label={`Open ${session.project} tabs`}
          aria-haspopup="menu"
          aria-expanded={tabsAnchor !== null}
          title={`${session.project} tabs`}
          // Layout-neutral: the mark inside keeps its own flush-left margins.
          className="flex shrink-0 p-0 bg-transparent border-0"
          style={{ cursor: "pointer" }}
          onDragStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            setTabsAnchor((cur) =>
              cur ? null : (tileRef.current?.getBoundingClientRect() ?? null),
            );
          }}
        >
          <ProjectMark
            project={session.project}
            size={30}
            style={{
              fontSize: 16,
              margin: "0 4px 0 -8px",
              borderRadius: 0,
              border: "none",
              boxShadow: `inset -1px 0 0 color-mix(in srgb, ${accentColor} 38%, transparent)`,
            }}
          />
        </button>
        {tabsAnchor && (
          <ProjectTileTabs
            project={session.project}
            anchor={tabsAnchor}
            onClose={closeTabs}
          />
        )}
        <TerminalActivityLed sessionId={session.id} />
        {editingName ? (
          // The edit group: the name field and the colour picker are one edit,
          // so focus moving between them (the picker's hex field takes focus)
          // must not end it. The commit-on-blur therefore lives here, on the
          // group's `focusout`, and only fires when focus leaves the group.
          <div
            ref={groupRef}
            className="flex items-center gap-1.5 flex-1 min-w-0"
            onBlur={(e) => {
              if (blurHandledRef.current) {
                blurHandledRef.current = false;
                return;
              }
              const next = e.relatedTarget as Node | null;
              if (next && e.currentTarget.contains(next)) return;
              commitRename(nameInputRef.current?.value ?? session.name);
            }}
            // Layered Escape, from anywhere in the group that is not the
            // popover (it handles and stops its own): an open picker closes
            // first and the edit stays; a closed one cancels the edit.
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              if (pickerOpen) {
                setPickerOpen(false);
                nameInputRef.current?.focus();
              } else {
                cancelRename();
              }
            }}
          >
            <input
              ref={nameInputRef}
              autoFocus
              defaultValue={session.name}
              data-testid={`terminal-cell-name-input-${session.id}`}
              aria-label={`Rename ${session.name}`}
              className="text-[10.5px] font-mono tracking-wide truncate flex-1 bg-transparent outline-none min-w-0"
              style={{ color: "var(--text-primary)", letterSpacing: "0.08em" }}
              onClick={(e) => e.stopPropagation()}
              // The header is `draggable`, so mouse-selecting the text here
              // would start a cell drag instead of a selection. HTML5 drag is
              // initiated from the nearest draggable ancestor, so only
              // cancelling `dragstart` stops it — the same guard the colour
              // picker's hex field needs.
              onDragStart={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              // Escape is the group's (see above); Enter stays here, since on
              // the picker's buttons Enter means "press this button".
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  blurHandledRef.current = true;
                  commitRename(e.currentTarget.value);
                }
              }}
            />
            {/* Colour is a property of the project, not of this cell — the
                picker names the project so that is not a surprise. It rides
                the rename state rather than standing in every header: a
                project's colour is chosen once and then left alone, and the
                width it used to hold is now the speak and autoplay controls'.
                The picker swallows its own click and dragstart, which is what
                keeps it from focusing the cell or starting a header drag. */}
            <ProjectColorPicker
              project={session.project}
              testId={`terminal-cell-color-${session.id}`}
              open={pickerOpen}
              onOpenChange={onPickerOpenChange}
              // Called before the popover closes, so the hex field's focusout
              // already points back into the group and commits nothing.
              onDismiss={() => nameInputRef.current?.focus()}
            />
          </div>
        ) : (
          // The header LABELS the session — the title a process publishes
          // while the panel's generated name still stands, the chosen name
          // once there is one. The editor below still edits the NAME, which is
          // why it reads `session.name` and this reads `sessionLabel`.
          // Reads "<project> · <session>": the project in its own colour and
          // bold (mockup S `.who`), then the session label.
          <span
            className="text-[10.5px] font-mono tracking-wide truncate flex-1"
            style={{ color: "var(--text-secondary)", letterSpacing: "0.08em" }}
            title={`${sessionLabel(session)} — double-click to rename`}
            onDoubleClick={(e) => {
              e.stopPropagation();
              blurHandledRef.current = false;
              setPickerOpen(false);
              setEditingName(true);
            }}
          >
            <span
              data-testid={`terminal-cell-project-${session.id}`}
              style={{ color: nameColor(accentColor, theme), fontWeight: 600 }}
            >
              {session.project}
            </span>
            {" · "}
            <span>{sessionLabel(session)}</span>
          </span>
        )}
        <div className="flex gap-0.5">
          {/* Leads the control group. Renders nothing while the socket is
              healthy, so the group's usual width is unchanged. */}
          <TerminalDisconnectedBadge sessionId={session.id} />
          {/* Speak · speech-controls lead the group: they change per utterance,
              the rest are static. The speak control renders only while the
              cell is speaking (mockup S), and nothing — not even a gap —
              otherwise; the disclosure beside it never needed a speech host —
              it shows and hides the bar and reports nothing about arming, so
              the armed session is not among its props. */}
          {/*
              The arrival is wired HERE rather than inside `CellSpeakButton`,
              which is presentational by design and imports nothing that talks
              to a socket — see its own header, and `CellSpeechControlsToggle`,
              which makes the same promise. This wrapper is already where the
              header's intents are joined to the panel, so it is also where a
              press is joined to "the user has arrived at this cell".

              The press is a pause — the only intent the control has left — and
              the rule is keyed on the press rather than on the direction. See
              `attentionArrival`, which is the same rule the bar's play control
              and the keyboard and OS transports call.
          */}
          <CellSpeakButton
            sessionId={session.id}
            state={speech?.stateFor(session.id) ?? "empty"}
            onPause={(id) => {
              dismissAttentionOnArrival(id);
              speech?.onPause(id);
            }}
          />
          <CellSpeechControlsToggle
            sessionId={session.id}
            barVisible={speechBarVisible}
            // The intent is "not what I am looking at", so the boolean written
            // here comes from what is on screen now — `barChoice` may still be
            // `null`, and negating that would say nothing.
            onToggleBar={() => setBarChoice(!speechBarVisible)}
          />
          {/* The cell reader is a printer: an eye read as the answer pane's. */}
          <CellIconButton
            testId={`terminal-cell-reader-${session.id}`}
            title={`View viewport text (read aloud / print) — ${navigator.platform.includes("Mac") ? "⌘" : "Ctrl+"}U`}
            onClick={(e) => {
              e.stopPropagation();
              openViewport();
            }}
          >
            <Printer size={11} />
          </CellIconButton>
          {/* Desktop only, as in the mockup: sets the window controls apart
              from the speech and reader ones. Decorative, so hidden from AT. */}
          {showMaximise && (
            <span
              data-testid={`terminal-cell-separator-${session.id}`}
              aria-hidden="true"
              className="mx-0.5 shrink-0"
              style={{ width: 1, height: 14, background: "var(--border-subtle)" }}
            />
          )}
          {/* Minimise and maximise stop the click short of the cell: neither is
              an arrival at this cell (maximise focuses it on purpose). */}
          <CellIconButton
            testId={`terminal-cell-minimise-${session.id}`}
            title="Minimise"
            ariaLabel="Minimise"
            disabled={!canMinimise}
            onClick={(e) => {
              e.stopPropagation();
              onMinimise?.(session.id);
            }}
          >
            <Minus size={11} />
          </CellIconButton>
          {showMaximise && (
            // Same icon pair as the toolbar's Max/Grid control: four squares in Max.
            <CellIconButton
              testId={`terminal-cell-maximise-${session.id}`}
              title={maximized ? "Back to grid" : "Maximise"}
              ariaLabel={maximized ? "Grid" : "Maximise"}
              active={maximized}
              onClick={(e) => {
                e.stopPropagation();
                onMaximise();
              }}
            >
              {maximized ? <LayoutGrid size={11} /> : <Maximize2 size={11} />}
            </CellIconButton>
          )}
          {showFullscreen && (
            // ⛶ lifts this cell into the fullscreen layer; inside it, ⤡ leaves.
            // Not an arrival either, so the cell click stops here too.
            <CellIconButton
              testId={`terminal-cell-fullscreen-${session.id}`}
              title={fullscreen ? "Exit fullscreen" : "Fullscreen: this cell over the whole panel"}
              ariaLabel={fullscreen ? "Exit fullscreen" : "Fullscreen"}
              pressed={fullscreen}
              active={fullscreen}
              onClick={(e) => {
                e.stopPropagation();
                onToggleFullscreen();
              }}
            >
              {fullscreen ? <Minimize size={11} /> : <Maximize size={11} />}
            </CellIconButton>
          )}
          <CellIconButton
            testId={`terminal-cell-kill-${session.id}`}
            title="Kill session"
            onClick={(e) => {
              e.stopPropagation();
              onRequestExit(session.id);
            }}
            hoverColor="var(--red, #f7768e)"
          >
            <X size={11} />
          </CellIconButton>
        </div>
      </div>
      {/* Terminal area + inactive-dim / hover glow overlays */}
      <div className="relative flex-1 min-h-0">
        <TerminalView
          sessionId={session.id}
          focused={focused}
          // The speech row lives inside the view, directly below this header
          // and above the xterm. Its height is reserved from mount, so the
          // terminal is never refit — nor the PTY resized — by an arrival.
          speech={speech}
          speechBarVisible={speechBarVisible}
          onExit={() => onExit(session.id)}
          onReady={(h) => {
            handleRef.current = h;
            onReady?.(session.id, h);
          }}
        />
        {!focused && (
          <div
            className="absolute inset-0 pointer-events-none transition-opacity group-hover:opacity-0"
            style={{ background: "rgba(0,0,0,0.28)" }}
          />
        )}
        <div
          className="absolute inset-0 pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity"
          style={{
            background: focused
              ? "transparent"
              : "radial-gradient(ellipse at top, rgba(240,198,116,0.04) 0%, transparent 60%)",
          }}
        />
      </div>
      <TerminalViewportModal
        sessionName={session.name}
        snapshot={snapshot}
        onClose={() => setSnapshot(null)}
      />
    </div>
  );
}

function CellIconButton({
  children,
  onClick,
  title,
  hoverColor,
  testId,
  ariaLabel,
  disabled,
  pressed,
  active,
}: {
  children: React.ReactNode;
  onClick: (e: React.MouseEvent) => void;
  title: string;
  hoverColor?: string;
  testId?: string;
  ariaLabel?: string;
  disabled?: boolean;
  /** A toggle's state, as `aria-pressed`; absent for plain buttons. */
  pressed?: boolean;
  /** A toggle that is on: tinted via `is-active`. */
  active?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={ariaLabel}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
      // The class is shared with the colour picker's trigger (asserted by the
      // header tests), so the disabled look is inline rather than a class.
      className={`p-1 rounded transition-colors${active ? " is-active" : ""}`}
      style={{
        color: "var(--text-muted)",
        ...(disabled ? { opacity: 0.4, cursor: "default" } : {}),
      }}
      onMouseEnter={(e) => {
        if (disabled) return;
        e.currentTarget.style.color = hoverColor || "var(--text-primary)";
        e.currentTarget.style.background = "rgba(255,255,255,0.06)";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.color = "var(--text-muted)";
        e.currentTarget.style.background = "";
      }}
    >
      {children}
    </button>
  );
}

export default TerminalLayoutGrid;
