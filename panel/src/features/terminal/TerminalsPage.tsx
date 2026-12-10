import { useCallback, useEffect, useState, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useAllTerminalSessions } from "./useAllTerminalSessions";
import { ALL_SCOPE } from "./allScope";
import { readTerminalFocus, writeTerminalFocus } from "./useTerminalSessions";
import { useTerminalMaximized } from "./useTerminalMaximized";
import { useTerminalFullscreen } from "./useTerminalFullscreen";
import TerminalsSurface from "./TerminalsSurface";
import { destroyTerminal } from "./terminalInstances";
import type { TerminalHandle } from "./TerminalView";
import { publishStandaloneTerminalFocus } from "./standaloneTerminalFocus";
import { usePanelSpeech } from "../speech/SpeechHostProvider";

export function TerminalsPage() {
  const {
    sessions: allSessions,
    refresh,
    reorder,
    tiles,
    placeTiles,
    applyPreset,
    minimisedIds,
    minimise,
    restore,
    filter,
  } = useAllTerminalSessions({ persist: true });
  const [maximized, toggleMaximized] = useTerminalMaximized("__all__");
  // Persisted under the global scope, so a swipe on a project tab can name the
  // session this page shows when it mounts (written before navigating here).
  const [focusedId, setFocusedId] = useState<string | null>(() =>
    readTerminalFocus(ALL_SCOPE),
  );
  useEffect(() => {
    writeTerminalFocus(ALL_SCOPE, focusedId);
  }, [focusedId]);
  // Told to the speech alerts, whose "looked at" rule reads this page's focus.
  // The reset is mount-only: a per-change cleanup would publish null between
  // two focused cells and make the speaking alert flicker.
  useEffect(() => {
    publishStandaloneTerminalFocus(focusedId);
  }, [focusedId]);
  useEffect(() => () => publishStandaloneTerminalFocus(null), []);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const terminalHandlesRef = useRef<Map<string, TerminalHandle>>(new Map());
  const navigate = useNavigate();
  // The panel's single host, read from context — the same rule
  // ProjectTerminalsSurface follows. Still passed down to the grid explicitly.
  const speech = usePanelSpeech();
  // This surface's own fullscreen layer: local, never persisted, closed by any
  // navigation and dropped with the surface.
  const fullscreen = useTerminalFullscreen();

  // Global-view delete: works for any session regardless of owning project.
  const handleDelete = useCallback(
    async (id: string) => {
      try {
        const res = await fetch(`/api/terminal/sessions/${id}`, {
          method: "DELETE",
        });
        if (!res.ok) {
          console.warn(
            `[terminals-page] DELETE session ${id} returned ${res.status}`,
          );
          return false;
        }
        destroyTerminal(id);
        if (focusedId === id) setFocusedId(null);
        await refresh();
        return true;
      } catch (err) {
        console.warn(`[terminals-page] delete session ${id} failed:`, err);
        return false;
      }
    },
    [refresh, focusedId],
  );

  // Global-view rename: same shape as the per-project update.
  const handleUpdate = useCallback(
    async (id: string, patch: { name?: string }) => {
      try {
        const res = await fetch(`/api/terminal/sessions/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        if (!res.ok) {
          console.warn(
            `[terminals-page] PATCH session ${id} returned ${res.status}`,
          );
          return;
        }
        await refresh();
      } catch (err) {
        console.warn(`[terminals-page] update session ${id} failed:`, err);
      }
    },
    [refresh],
  );

  return (
    <TerminalsSurface
      standalone
      currentProject=""
      repos={undefined}
      sessions={allSessions}
      allSessions={allSessions}
      focusedId={focusedId}
      onFocus={setFocusedId}
      onDeleteSession={handleDelete}
      onUpdateSession={handleUpdate}
      maximized={maximized}
      onToggleMaximize={toggleMaximized}
      drawerOpen={drawerOpen}
      onSetDrawerOpen={setDrawerOpen}
      terminalHandlesRef={terminalHandlesRef}
      onCreateTerminal={() => {
        /* Cross-project view: terminals are created inside a project. */
      }}
      onNavTo={(path) => navigate(path)}
      onReorder={reorder}
      tiles={tiles}
      onPlace={placeTiles}
      onApplyPreset={applyPreset}
      minimisedIds={minimisedIds}
      onMinimise={minimise}
      onRestore={restore}
      onFilter={filter}
      speech={speech}
      fullscreen={fullscreen}
      railInSwipeOrder
      swipe={{ follow: true, sessions: allSessions, minimisedIds }}
    />
  );
}
