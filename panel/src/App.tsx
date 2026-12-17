import { QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { FaviconUpdater } from "./features/favicon/FaviconUpdater";
import { MobileAuthBootstrap } from "./features/mobile-auth/MobileAuthBootstrap";
import AgentSettings from "./features/agents/AgentSettings";
import { Login } from "./features/auth/Login";
import { TerminalsPage } from "./features/terminal/TerminalsPage";
import { ArchivePage } from "./features/projects/ArchivePage";
import { ProjectTimePage } from "./features/time/ProjectTimePage";
import { useAuthStatus } from "./features/auth/useAuthStatus";
import { ActiveFileProvider } from "./features/explorer/useActiveFile";
import GitPanel from "./features/git/GitPanel";
import MarkdownViewer from "./features/markdown/MarkdownViewer";
import Dashboard from "./features/projects/Dashboard";
import ProjectRedirect from "./features/projects/ProjectRedirect";
import ProjectView from "./features/projects/ProjectView";
import QuickFinder from "./features/search/QuickFinder";
import { TerminalDrawerProvider } from "./features/terminal/useTerminalDrawer";
import { BreadcrumbActionsProvider } from "./features/shell/Breadcrumbs";
import { FloatingActionProvider, Layout } from "./features/shell/Layout";
import { useVisualViewport } from "./features/shell/useVisualViewport";
import { useHostModeRoot } from "./features/host-mode/useHostModeRoot";
import AlertHost from "./features/alerts/AlertHost";
import PreferencesReadOnlyAlert from "./features/alerts/PreferencesReadOnlyAlert";
import { TimeTrackingProvider } from "./features/time/TimeTrackingProvider";
import { TerminalSpeechHost } from "./features/terminal/TerminalSpeechHost";
import { Notifier } from "./features/notifications/useNotifier";
import { queryClient } from "./lib/query/queryClient";
import { useRealtimeBridge } from "./lib/query/realtimeBridge";
import { subscribeRealtime } from "./features/realtime/channel";

/**
 * Turns realtime frames into cache invalidations for every tab. Mounted once, behind the auth
 * gate, so the socket is not opened for a login screen.
 */
function RealtimeBridge() {
  useRealtimeBridge(subscribeRealtime);
  return null;
}

function AppShell() {
  const { authRequired, authenticated, loading, recheck } = useAuthStatus();

  if (loading) return null;

  if (authRequired && !authenticated) {
    return <Login onSuccess={recheck} />;
  }

  return (
    <BrowserRouter>
      <RealtimeBridge />
      <ActiveFileProvider>
        <TimeTrackingProvider>
          <BreadcrumbActionsProvider>
            <FloatingActionProvider>
            <TerminalDrawerProvider>
            {/* These two sit OUTSIDE the speech host below, so neither may
                render anything that reads it: `usePanelSpeech` throws without a
                provider above, so a `SessionIndicator` or `ProjectActivityLed`
                in here would crash the panel at mount rather than degrade.
                Both currently draw the provider-free `TerminalActivityLed`;
                keep it that way, or move the surface inside
                `TerminalSpeechHost` first. The provider is not hoisted over
                them because exactly one host may exist for the whole panel —
                see its comment just below. */}
            <QuickFinder />
            <FaviconUpdater />
            {/* One speech host for the whole panel: above the routes AND above
                the drawer Layout mounts, so the two terminals surfaces that can
                be on screen at once share one player and one channel. */}
            <TerminalSpeechHost>
            {/* The favicon's sibling for when the tab is not being looked at:
                same activity channel, same session list. Inside the speech
                host, unlike FaviconUpdater, because the notification previews
                the cell's newest answer, which only the host holds. */}
            <Notifier />
            <Layout>
              <Routes>
                <Route path="/" element={<Dashboard />} />
                <Route
                  path="/project/:name"
                  element={<ProjectRedirect fallback={<ProjectView />} />}
                />
                <Route
                  path="/project/:name/time"
                  element={<ProjectTimePage />}
                />
                <Route
                  path="/project/:name/:section"
                  element={<ProjectView />}
                />
                <Route path="/view/*" element={<MarkdownViewer />} />
                <Route path="/git" element={<GitPanel />} />
                <Route path="/settings" element={<AgentSettings />} />
                <Route path="/terminals" element={<TerminalsPage />} />
                <Route path="/archive" element={<ArchivePage />} />
              </Routes>
            </Layout>
            </TerminalSpeechHost>
            <AlertHost />
            <PreferencesReadOnlyAlert />
            </TerminalDrawerProvider>
          </FloatingActionProvider>
        </BreadcrumbActionsProvider>
        </TimeTrackingProvider>
      </ActiveFileProvider>
    </BrowserRouter>
  );
}

export default function App() {
  useVisualViewport();
  useHostModeRoot();
  return (
    <QueryClientProvider client={queryClient}>
      <MobileAuthBootstrap>
        <AppShell />
      </MobileAuthBootstrap>
    </QueryClientProvider>
  );
}
