import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { startTaskRun } from "./startTaskRun";
import { dispatchTerminalFocus, writeTerminalFocus } from "../terminal/useTerminalSessions";
import { useTerminalDrawerVisible } from "../terminal/useTerminalDrawer";
import type { TodoLink } from "../../../shared/api/terminal";

/** What a launch may add to the new session: its name and the todo it runs. */
export interface LaunchOpts {
  name?: string;
  todo?: TodoLink;
}

/**
 * Shows the session `sessionId` of `project`: stores the focus and broadcasts it, so a mounted
 * Terminal view (the drawer included) moves to it; only with the drawer not visible does the
 * panel navigate to the Terminals page to show it.
 */
export function useShowTerminal(): (project: string, sessionId: string) => void {
  const navigate = useNavigate();
  // `useTerminalDrawerVisible` rather than `useTerminalDrawer().visible`: the
  // same flag, but false (not a throw) outside a drawer provider.
  const drawerVisible = useTerminalDrawerVisible();
  return useCallback(
    (project: string, sessionId: string) => {
      // Persist first, then broadcast: a surface the navigation mounts reads the stored focus.
      // A fresh session's create already stored it; an existing one's has to be stored here.
      writeTerminalFocus(project, sessionId);
      dispatchTerminalFocus(project, sessionId);
      if (!drawerVisible) navigate(`/project/${encodeURIComponent(project)}/iterm`);
    },
    [navigate, drawerVisible],
  );
}

/**
 * Starts a session in `project` typing `line` — named and linked to a todo when `opts` says so —
 * then lands where the terminal shows (see `useShowTerminal`). Rejects with the launch error so
 * each caller reports it in its own place.
 */
export function useLaunchRun(project: string): (line: string, opts?: LaunchOpts) => Promise<void> {
  const show = useShowTerminal();
  return useCallback(
    async (line: string, opts?: LaunchOpts) => {
      const sessionId = await startTaskRun({ project, runLine: line, ...opts });
      show(project, sessionId);
    },
    [project, show],
  );
}
