import { useCallback, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useProjects } from "../projects/useProjects";
import { useITermShortcuts } from "../projects/useITermShortcuts";
import TerminalsSurface from "./TerminalsSurface";
import { useTerminalSessions } from "./useTerminalSessions";
import type { CreateSessionOpts } from "./useTerminalSessions";
import { createTerminalSession } from "./createTerminalSession";
import { useTerminalMaximized } from "./useTerminalMaximized";
import { useTerminalFullscreen } from "./useTerminalFullscreen";
import { useAllTerminalSessions } from "./useAllTerminalSessions";
import type { TerminalHandle } from "./TerminalView";
import { usePanelSpeech } from "../speech/SpeechHostProvider";

interface Props {
  projectName: string;
  /** Bind iTerm keyboard shortcuts (only for the real iTerm tab, not the drawer). */
  active: boolean;
  /** Fill the parent container height instead of a viewport calc (drawer mode). */
  fill?: boolean;
}

export default function ProjectTerminalsSurface({
  projectName,
  active,
  fill = false,
}: Props) {
  const projects = useProjects();
  const project = projects.find((p) => p.name === projectName);
  const navTo = useNavigate();

  const terminal = useTerminalSessions(projectName);
  const allTerminals = useAllTerminalSessions();
  const { sessions: allSessions } = allTerminals;
  const [maximized, toggleMaximized, setMaximized] =
    useTerminalMaximized(projectName);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const terminalHandlesRef = useRef<Map<string, TerminalHandle>>(new Map());
  // The panel's single host, read from context — never hosted here. This
  // surface is mounted twice at once (ProjectView and the terminal drawer), so
  // hosting it would be two players and two armed cells. Still passed down to
  // the grid explicitly: the prop is what proves this surface is wired.
  const speech = usePanelSpeech();
  // This surface's own fullscreen layer: local, never persisted, closed by any
  // navigation and dropped with the surface.
  const fullscreen = useTerminalFullscreen();

  const createTerminal = useCallback(
    async (opts: CreateSessionOpts = {}) => {
      const targetProject = opts.project ?? projectName ?? "";
      if (!targetProject) return;
      if (targetProject === (projectName || "")) {
        await terminal.createSession(opts);
        return;
      }
      const targetSessions = allSessions.filter(
        (s) => s.project === targetProject,
      );
      const created = await createTerminalSession(
        targetProject,
        targetSessions,
        opts,
      );
      if (created) navTo(`/project/${targetProject}/iterm`);
    },
    [projectName, terminal, navTo, allSessions],
  );

  useITermShortcuts({
    active,
    sessions: terminal.sessions,
    focusedId: terminal.focusedId,
    setFocusedId: terminal.setFocusedId,
    projects,
    navTo,
    maximized,
    setMaximized,
  });

  return (
    <TerminalsSurface
      currentProject={projectName}
      repos={project?.repos}
      sessions={terminal.sessions}
      focusedId={terminal.focusedId}
      onFocus={terminal.setFocusedId}
      onDeleteSession={terminal.deleteSession}
      onUpdateSession={terminal.updateSession}
      allSessions={allTerminals.sessions}
      maximized={maximized}
      onToggleMaximize={toggleMaximized}
      drawerOpen={drawerOpen}
      onSetDrawerOpen={setDrawerOpen}
      terminalHandlesRef={terminalHandlesRef}
      onCreateTerminal={(opts) => {
        void createTerminal(opts || {});
      }}
      onNavTo={navTo}
      onReorder={terminal.reorder}
      tiles={terminal.tiles}
      onPlace={terminal.placeTiles}
      onApplyPreset={terminal.applyPreset}
      minimisedIds={terminal.minimisedIds}
      onMinimise={terminal.minimise}
      onRestore={terminal.restore}
      onFilter={terminal.filter}
      speech={speech}
      fullscreen={fullscreen}
      fill={fill}
      // The swipe order is the global one: every project, minus what the
      // /terminals view has minimised. A swipe here lands there.
      swipe={{
        follow: false,
        sessions: allTerminals.sessions,
        minimisedIds: allTerminals.minimisedIds,
      }}
    />
  );
}
