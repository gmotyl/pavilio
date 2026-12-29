import { useCallback, useEffect, useMemo, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import {
  Archive as ArchiveIcon,
  ChevronDown,
  ChevronRight,
  FlaskConical,
  FolderOpen,
  GitBranch,
  HelpCircle,
  Inbox,
  Plus,
  RotateCw,
  Settings,
  Smartphone,
  Star,
  Terminal as TerminalIcon,
  Wifi,
  Home as HomeIcon,
} from "lucide-react";
import { HamburgerSlot } from "./SidebarHamburger";
import { SidebarGroupRow } from "./SidebarGroupRow";
import { useSidebarRowMenu } from "./SidebarRowMenu";
import { groupMap, ownFlag } from "./sidebarOrder";
import { orderStarred } from "./starredOrder";
import { dropStyle, useSidebarDrag, type SidebarRowDragProps } from "./useSidebarDrag";
import { useIsMobile } from "./useIsMobile";
import { useSidebarState } from "./useSidebarState";
import { projectHref } from "./projectHref";
import { preferences } from "../../preferences/declarations";
import { readPreference, writePreference } from "../../preferences/store";
import { isPreferenceScope } from "../../preferences/types";
import { usePreference } from "../../preferences/usePreference";
import type { ProjectKind } from "../../../shared/projects/kind";
import GitSummary from "../git/GitSummary";
import { MobileAccessModal } from "../mobile-access/MobileAccessModal";
import { LanAccessModal } from "../lan-access/LanAccessModal";
import { AutoSyncModal } from "../auto-sync/AutoSyncModal";
import { Toggle } from "../mobile-access/MobileAccessModal/Toggle";
import { useMobileAccessStatus } from "../mobile-access/useMobileAccessStatus";
import { useAutoSyncStatus } from "../auto-sync/useAutoSyncStatus";
import { useArchivedProjects } from "../projects/useArchivedProjects";
import { useFavorites } from "../projects/useFavorites";
import { useProjects } from "../projects/useProjects";
import { ProjectMark } from "../projects/ProjectMark";
import { nameColor, usePanelTheme } from "../projects/nameColor";
import NewProjectDialog, { type NewProjectKind } from "../projects/NewProjectDialog";
import { ProjectActivityLed } from "../terminal/ProjectActivityLed";
import { useProjectColors } from "../terminal/useProjectColors";
import { SessionIndicator } from "../terminal/SessionIndicator";
import { useAllTerminalSessions } from "../terminal/useAllTerminalSessions";
import {
  TERMINAL_FOCUS_EVENT,
  dispatchTerminalFocus,
  readTerminalFocus,
  sessionLabel,
  writeTerminalFocus,
  type SessionMeta,
  type TerminalFocusEventDetail,
} from "../terminal/useTerminalSessions";
import { createTerminalSession } from "../terminal/createTerminalSession";
import {
  matchProjectFromPath,
  matchProjectFromViewPath,
} from "../projects/matchProjectFromPath";
import { HostBadge } from "../host-mode/HostBadge";

/** A section heading, optionally a ▾/▸ fold toggle with a count and a new button. */
function SectionHeader({
  icon: Icon,
  label,
  collapse,
  count,
  testId,
  onNew,
}: {
  icon: typeof FolderOpen;
  label: string;
  /** Makes the header a ▾/▸ toggle for its section. */
  collapse?: { collapsed: boolean; onToggle: () => void };
  /** Row count shown after the label; stays visible while collapsed. */
  count?: number;
  testId?: string;
  /** Adds a **new** button at the right end of the header. */
  onNew?: () => void;
}) {
  const newButton = onNew && (
    <button
      type="button"
      data-testid={testId ? `${testId}-new` : undefined}
      onClick={onNew}
      title={`New ${label.toLowerCase()}`}
      className="ml-auto text-[11px] rounded px-1"
      style={{ color: "var(--text-tertiary)" }}
    >
      new
    </button>
  );
  if (collapse) {
    const Chevron = collapse.collapsed ? ChevronRight : ChevronDown;
    return (
      <div className="flex items-center gap-2 mb-2 px-1">
        <button
          type="button"
          data-testid={testId ? `${testId}-toggle` : undefined}
          aria-expanded={!collapse.collapsed}
          onClick={collapse.onToggle}
          className="flex items-center gap-2 text-left"
        >
          <Chevron size={12} style={{ color: "var(--text-tertiary)" }} />
          <Icon size={12} style={{ color: "var(--text-tertiary)" }} />
          <h2
            className="text-[11px] font-semibold uppercase tracking-widest"
            style={{ color: "var(--text-tertiary)" }}
          >
            {label}
          </h2>
          {count !== undefined && (
            <span
              data-testid={testId ? `${testId}-count` : undefined}
              className="text-[11px] tabular-nums"
              style={{ color: "var(--text-muted)" }}
            >
              {count}
            </span>
          )}
        </button>
        {newButton}
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 mb-2 px-1">
      <Icon size={12} style={{ color: "var(--text-tertiary)" }} />
      <h2
        className="text-[11px] font-semibold uppercase tracking-widest"
        style={{ color: "var(--text-tertiary)" }}
      >
        {label}
      </h2>
      {newButton}
    </div>
  );
}

type SidebarProject = {
  name: string;
  kind?: ProjectKind;
  lastActivity?: string | null;
  /**
   * Project group from PROJECT.md; `project` rows and the group wiki (a
   * `knowledge` row) are grouped, a `research` row ignores it.
   */
  group?: string | null;
};

/** A research row older than this many days is dimmed (unless a terminal runs). */
const STALE_AFTER_DAYS = 30;

function kindOf(project: SidebarProject): ProjectKind {
  return project.kind ?? "project";
}

/**
 * A group wiki: a `knowledge` project with a group. It sits in its group,
 * pinned first, not draggable, and is neither the group icon nor counted.
 */
function isGroupWiki(project: SidebarProject): boolean {
  return (
    kindOf(project) === "knowledge" &&
    typeof project.group === "string" &&
    project.group !== ""
  );
}

/**
 * Research order: knowledge first, then research by last activity, newest
 * first, undated last. `YYYY-MM-DD` compares correctly as a string.
 */
function compareResearch(a: SidebarProject, b: SidebarProject): number {
  const ak = kindOf(a) === "knowledge" ? 0 : 1;
  const bk = kindOf(b) === "knowledge" ? 0 : 1;
  if (ak !== bk) return ak - bk;
  const ad = a.lastActivity ?? null;
  const bd = b.lastActivity ?? null;
  if (ad === bd) return 0;
  if (ad === null) return 1;
  if (bd === null) return -1;
  return ad < bd ? 1 : -1;
}

/**
 * Whole days from a `YYYY-MM-DD` date to today, both read as local calendar
 * days so the label does not shift with the time of day. Null for no date or
 * one that does not parse.
 */
function ageInDays(date: string | null | undefined): number | null {
  if (!date) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const then = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((today.getTime() - then.getTime()) / 86_400_000));
}

/**
 * The project's remembered focused session, or null when nothing is stored.
 *
 * The read and the writers below now share ONE pair of functions, exported by
 * `useTerminalSessions` — which is why this could not move before Task 8: a
 * reader that changed key ahead of its writers would highlight nothing. A null
 * or blank project is not a scope, and `readTerminalFocus` answers the declared
 * default for one rather than letting every project share a key.
 */
function readStoredFocus(project: string | null): string | null {
  return readTerminalFocus(project);
}

export default function LeftSidebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const projects = useProjects();
  const { isFavorite, toggle } = useFavorites();
  const { sessions } = useAllTerminalSessions();
  const isMobile = useIsMobile();
  const { colorFor } = useProjectColors();
  const theme = usePanelTheme();
  // Mark tile: 22px on a desktop, 24px on a phone where the row is a tap target.
  const tileSize = isMobile ? 24 : 22;
  // Where a project row's name starts: row inset (4) + chevron (16) + gap (4)
  // + activity slot (10) + gap (4) + tile + gap (4). The session list sits so
  // its rows' content starts there too, net of its 1px guide border and the
  // session button's 6px padding — so the tile size moves both together.
  const sessionListIndent = 42 + tileSize - 7;
  const { archive, archivedNames, restore } = useArchivedProjects();
  const [newKind, setNewKind] = useState<NewProjectKind | null>(null);
  const [mobileAccessOpen, setMobileAccessOpen] = useState(false);
  const [lanAccessOpen, setLanAccessOpen] = useState(false);
  const [autoSyncOpen, setAutoSyncOpen] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  /**
   * Which project the user is standing in, DECODED — because everything it is
   * measured against is decoded: the `project.name` the rows carry, the
   * `detail.project` a focus broadcast names, and the preference scope
   * `readStoredFocus` looks under. Reading the raw segment out of the pathname
   * left this holding `my%20proj` while every one of those held `my proj`, so
   * for a name that needs encoding no session row could light up and the stored
   * focus was read from a scope nothing ever writes. `matchProjectFromPath` is
   * the same decode the active-row highlight below now uses.
   */
  const currentProject = matchProjectFromPath(location.pathname)?.name ?? null;

  // Focused session id (for highlighting individual terminals)
  const [focusedId, setFocusedId] = useState<string | null>(() =>
    readStoredFocus(currentProject),
  );
  useEffect(() => {
    const onFocus = (e: Event) => {
      const detail = (e as CustomEvent<TerminalFocusEventDetail>).detail;
      // Every project keeps its own focused session, so a broadcast from
      // another project's surface must not move this project's highlight.
      //
      // WHY this filter is safe despite being keyed on [currentProject]: a
      // broadcast for a project we are navigating *to*, fired in the same tick
      // as the navigation, is still compared against the *old* currentProject
      // (this effect has not re-subscribed yet) and is dropped. Nothing is lost
      // only because every broadcaster calls `writeTerminalFocus` *before*
      // dispatching (useTerminalSessions.setFocusedId, createTerminalSession,
      // TerminalsSurface, the notification tap, and the sidebar row click
      // below), and the
      // [currentProject] effect underneath re-reads that storage immediately
      // after the switch. A future broadcaster that dispatches without
      // persisting first would have its event silently dropped across a
      // project switch: persist, then dispatch.
      if (detail.project !== currentProject) return;
      setFocusedId(detail.sessionId);
    };
    window.addEventListener(TERMINAL_FOCUS_EVENT, onFocus);
    return () => window.removeEventListener(TERMINAL_FOCUS_EVENT, onFocus);
  }, [currentProject]);
  // Follow the project, not the section: on switching projects adopt the new
  // one's stored focus — which the sidebar row click and every other focus
  // surface write before navigating. Moving within a project keeps whatever
  // the last broadcast set, so the stored value never overwrites a fresher one.
  useEffect(() => {
    setFocusedId(readStoredFocus(currentProject));
  }, [currentProject]);

  // Per-project expand state — hydrated once from the stored preference when
  // projects load
  const [expanded, setExpandedState] = useState<Record<string, boolean>>(
    () => ({}),
  );
  // Hydrate expand state from the stored preference for any projects not yet
  // in state. One preference per project, read directly rather than through
  // `usePreference`: the project list is dynamic, so a hook per project would
  // change in number between renders.
  useEffect(() => {
    if (projects.length === 0) return;
    setExpandedState((prev) => {
      const patch: Record<string, boolean> = {};
      for (const p of projects) {
        if (prev[p.name] !== undefined) continue;
        // An unresolved name is not a scope: `storageKey` throws on a blank
        // one rather than letting every project share `key@`, and this runs
        // inside a state updater during an effect, where that throw is an
        // unhandled render error. Declared default, and nothing written —
        // the same rule every other Task 6 call site follows.
        patch[p.name] = isPreferenceScope(p.name)
          ? readPreference(preferences.projectExpanded, p.name)
          : preferences.projectExpanded.default;
      }
      return Object.keys(patch).length > 0 ? { ...prev, ...patch } : prev;
    });
  }, [projects]);
  // On a phone the global ☰ is the one menu, and it opens on the project the
  // user is standing in: that project expands so its sessions — the focused one
  // highlighted — are one tap away. Not persisted: the in-memory expand flips
  // (and stays flipped after the menu closes), but the stored preference is
  // never written — only a user's own toggle writes it. It fires on opening
  // (or on a project change while open), so a user who folds the project back
  // while the menu stays open keeps it folded. A desktop sidebar does none of this.
  //
  // "Standing in" also covers a file opened from the project (`/view/<p>/…`,
  // e.g. via Quick Finder). That wider reading is kept to this reveal only:
  // `currentProject` also scopes the focused-session highlight and the archive
  // redirect, which stay `/project/…`-only so desktop behaves as before.
  const { expanded: sidebarOpen } = useSidebarState("leftSidebar");
  const mobileMenuOpen = isMobile && sidebarOpen;
  const revealProject =
    currentProject ?? matchProjectFromViewPath(location.pathname);
  useEffect(() => {
    if (!mobileMenuOpen || revealProject === null) return;
    setExpandedState((prev) =>
      prev[revealProject] ? prev : { ...prev, [revealProject]: true },
    );
  }, [mobileMenuOpen, revealProject]);
  const isExpanded = useCallback(
    (name: string) => expanded[name] ?? false,
    [expanded],
  );
  const setExpanded = useCallback((name: string, value: boolean) => {
    setExpandedState((prev) => ({ ...prev, [name]: value }));
    // Same rule on the way out: an unresolved name writes nothing.
    if (!isPreferenceScope(name)) return;
    writePreference(preferences.projectExpanded, value, name);
  }, []);

  const handleCreateTerminal = useCallback(
    async (project: string) => {
      const projectSessions = sessions.filter((s) => s.project === project);
      const created = await createTerminalSession(project, projectSessions);
      if (created) {
        dispatchTerminalFocus(project, created.id);
        setExpanded(project, true);
        // Encoded for the same reason `projectHref` encodes: this is the same
        // `/project/<name>/iterm` destination, and a `#` left raw would end the
        // path at the fragment and hand the router a truncated project name.
        navigate(`/project/${encodeURIComponent(project)}/iterm`);
      } else {
        setCreateError("Could not create terminal");
        setTimeout(() => setCreateError(null), 4000);
      }
    },
    [sessions, navigate, setExpanded],
  );

  const anyModalOpen = mobileAccessOpen || lanAccessOpen || autoSyncOpen;
  const {
    status: mobileStatus,
    refused: accessRefused,
    enable: enableMobile,
    disable: disableMobile,
    enableLan,
    disableLan,
  } = useMobileAccessStatus(true, anyModalOpen ? 2000 : 30000);
  const { status: autoSync, enable: enableSync, disable: disableSync } = useAutoSyncStatus();
  const mobileIsOn = mobileStatus?.tailscale.state === "on";
  const lanIsOn = mobileStatus?.lan.state === "on";
  const lanHasInterface =
    mobileStatus?.lan.state === "on" ||
    (mobileStatus?.lan.state === "off" && mobileStatus.lan.lanIp !== null);

  const onMobileToggle = (next: boolean) => {
    if (next) {
      enableMobile();
      setMobileAccessOpen(true);
    } else {
      disableMobile();
      setMobileAccessOpen(false);
    }
  };

  const onLanToggle = (next: boolean) => {
    if (next) {
      enableLan();
      setLanAccessOpen(true);
    } else {
      disableLan();
      setLanAccessOpen(false);
    }
  };

  const onAutoSyncToggle = (next: boolean) => { if (next) enableSync(); else disableSync(); };

  const [researchCollapsed, setResearchCollapsed] = usePreference(
    preferences.researchSectionCollapsed,
  );
  const [starredCollapsed, setStarredCollapsed] = usePreference(
    preferences.starredCollapsed,
  );
  const [projectsCollapsed, setProjectsCollapsed] = usePreference(
    preferences.projectsCollapsed,
  );

  // Starred keeps every kind; the rest split by kind — `project` into
  // Projects, `research` and `knowledge` into Research, except a group wiki
  // (grouped `knowledge`), which joins its group in Projects. A row with no
  // kind (an older server) is a project.
  const visibleProjects = projects.filter((p) => !archivedNames.has(p.name));
  const starredProjects = visibleProjects.filter((p) => isFavorite(p.name));
  const unstarred = visibleProjects.filter((p) => !isFavorite(p.name));
  // The Projects tree also lists a starred project that has a group, so the
  // group stays whole (count, icon, collapsed dot). An ungrouped starred
  // project lives in Starred only; a starred research project never joins a
  // group (Research and groups ignore it, as before).
  const otherProjects = visibleProjects.filter(
    (p) =>
      (kindOf(p) === "project" || isGroupWiki(p)) &&
      (!isFavorite(p.name) || (typeof p.group === "string" && p.group !== "")),
  );
  const researchProjects = unstarred
    .filter((p) => kindOf(p) !== "project" && !isGroupWiki(p))
    .sort(compareResearch);

  // The same reveal one level up: a project listed under a collapsed Research
  // section is hidden however expanded its own row is, so the menu also opens
  // that section — in memory only, for as long as the menu stays open. The
  // reveal is set only over a section that is actually collapsed, and is
  // decided when the menu opens: `researchCollapsed` is read, not a dep, so
  // a collapse tap with the menu still open does not re-reveal the section.
  const revealIsResearch =
    revealProject !== null &&
    researchProjects.some((p) => p.name === revealProject);
  const [researchRevealed, setResearchRevealed] = useState(false);
  useEffect(() => {
    setResearchRevealed(mobileMenuOpen && revealIsResearch && researchCollapsed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mobileMenuOpen, revealIsResearch]);
  const researchHidden = researchCollapsed && !researchRevealed;

  // Starred and Projects get the same in-memory reveal, decided when the menu
  // opens and never written to the preference.
  const revealInStarred =
    revealProject !== null && starredProjects.some((p) => p.name === revealProject);
  const revealInProjects =
    revealProject !== null && otherProjects.some((p) => p.name === revealProject);
  const [starredRevealed, setStarredRevealed] = useState(false);
  useEffect(() => {
    setStarredRevealed(mobileMenuOpen && revealInStarred && starredCollapsed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mobileMenuOpen, revealInStarred]);
  const [projectsRevealed, setProjectsRevealed] = useState(false);
  useEffect(() => {
    setProjectsRevealed(mobileMenuOpen && revealInProjects && projectsCollapsed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mobileMenuOpen, revealInProjects]);
  // The group holding the current project is revealed the same way, so a
  // collapsed group does not hide it inside an open Projects section.
  const revealGroup =
    revealProject === null
      ? null
      : (otherProjects.find((p) => p.name === revealProject)?.group ?? null);
  const [revealedGroup, setRevealedGroup] = useState<string | null>(null);
  useEffect(() => {
    setRevealedGroup(mobileMenuOpen && revealGroup ? revealGroup : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mobileMenuOpen, revealGroup]);
  const starredHidden = starredCollapsed && !starredRevealed;
  const projectsHidden = projectsCollapsed && !projectsRevealed;
  const toggleStarred = () => {
    setStarredRevealed(false);
    if (starredHidden) setStarredCollapsed(false);
    else if (!starredCollapsed) setStarredCollapsed(true);
  };
  const toggleProjects = () => {
    setProjectsRevealed(false);
    if (projectsHidden) setProjectsCollapsed(false);
    else if (!projectsCollapsed) setProjectsCollapsed(true);
  };
  // Any explicit tap ends the reveal and flips what the user sees, in one tap.
  // The stored preference is written only when it differs from the new state:
  // folding a revealed section stores nothing, as storage already says
  // collapsed.
  const toggleResearch = () => {
    setResearchRevealed(false);
    if (researchHidden) setResearchCollapsed(false);
    else if (!researchCollapsed) setResearchCollapsed(true);
  };

  // The Projects tree: groups and ungrouped projects interleaved in the saved
  // sidebar order. Discovery decides membership, so a group whose members are
  // all archived (or starred, or research) simply has no node.
  const [sidebarOrder, setSidebarOrder] = usePreference(preferences.sidebarOrder);
  const [groupCollapsed, setGroupCollapsed] = usePreference(
    preferences.groupCollapsed,
  );
  const dragProjects = useMemo(
    () =>
      otherProjects.map((p) => ({
        name: String(p.name),
        group: p.group ?? null,
      })),
    [otherProjects],
  );
  const { tree: projectTree, rowProps: dragRowProps } = useSidebarDrag({
    projects: dragProjects,
    order: sidebarOrder,
    setOrder: setSidebarOrder,
    isMobile,
  });
  // Starred has its own order: the same drag, a separate scope, and its own
  // preference. The hook's order is the fully explicit `orderStarred` result, so
  // the tree it merges keeps that order instead of re-sorting newcomers.
  const [starredOrder, setStarredOrder] = usePreference(preferences.starredOrder);
  const orderedStarredNames = useMemo(
    () =>
      orderStarred(
        starredOrder,
        starredProjects.map((p) => String(p.name)),
      ),
    [starredOrder, starredProjects],
  );
  const starredDragProjects = useMemo(
    () => orderedStarredNames.map((name) => ({ name, group: null })),
    [orderedStarredNames],
  );
  const starredDragOrder = useMemo(
    () => ({ top: orderedStarredNames.map((n) => `p:${n}`), groups: groupMap<string[]>() }),
    [orderedStarredNames],
  );
  const { tree: starredTree, rowProps: starredRowProps } = useSidebarDrag({
    projects: starredDragProjects,
    order: starredDragOrder,
    setOrder: (o) => setStarredOrder(o.top.map((k) => k.slice(2))),
    isMobile,
    scope: "starred",
  });
  const starredByName = new Map<string, SidebarProject>(
    starredProjects.map((p) => [String(p.name), p]),
  );
  const toggleGroup = (name: string) => {
    // Folding a revealed group only ends the reveal; storage already says collapsed.
    if (revealedGroup === name && ownFlag(groupCollapsed, name)) {
      setRevealedGroup(null);
      return;
    }
    if (revealedGroup === name) setRevealedGroup(null);
    const next = Object.assign(groupMap<boolean>(), groupCollapsed);
    if (ownFlag(next, name)) delete next[name];
    else next[name] = true;
    setGroupCollapsed(next);
  };
  const rowMenu = useSidebarRowMenu({
    groups: [
      ...new Set(
        projects
          .map((p) => p.group)
          .filter((g): g is string => typeof g === "string" && g !== ""),
      ),
    ],
    order: sidebarOrder,
    setOrder: setSidebarOrder,
    collapsed: groupCollapsed,
    setCollapsed: setGroupCollapsed,
  });

  const sessionsByProject = useMemo(() => {
    const m = new Map<string, SessionMeta[]>();
    for (const s of sessions) {
      const arr = m.get(s.project);
      if (arr) arr.push(s);
      else m.set(s.project, [s]);
    }
    return m;
  }, [sessions]);

  // Keyed by the string form: an unresolved (undefined) name from an older
  // server still gets its row, under the key the merge gave it.
  const projectsByName = new Map<string, SidebarProject>(
    otherProjects.map((p) => [String(p.name), p]),
  );

  const renderProjectRow = (
    project: SidebarProject,
    drag: SidebarRowDragProps = {},
  ) => {
    const projectSessions = sessionsByProject.get(project.name) ?? [];
    const projectSessionIds = projectSessions.map((s) => s.id);
    const expandedNow = isExpanded(project.name);
    const kind = kindOf(project);
    // Only research rows age: knowledge is permanent and projects have their
    // own lifecycle. Past STALE_AFTER_DAYS the row dims as a hint to archive
    // it — unless one of its terminals is running, which means it is in use.
    const age = kind === "research" ? ageInDays(project.lastActivity) : null;
    const dimmed =
      age !== null && age > STALE_AFTER_DAYS && projectSessions.length === 0;
    /**
     * Read the open path the way the router reads it, rather than rebuilding
     * this project's path and comparing the two strings. The rebuilt form has
     * to agree with whatever spelling the href happens to use, and it stopped
     * agreeing the moment the href was percent-encoded: a project named
     * `my proj` is standing at `/project/my%20proj`, which no raw comparison
     * against its name will ever match, and the highlight silently went out for
     * every name with a space, a `+` or a `%` in it. `matchProjectFromPath`
     * decodes the first segment once and is already the file's answer to "which
     * project is this path", so there is one reading of it instead of two.
     *
     * It matches a prefix of the path rather than the whole of it, which is
     * what keeps a deeper route under the project — its terminals, its notes —
     * highlighting the row, while stopping at the segment boundary so a
     * different project whose name merely starts the same never does.
     */
    const isCurrent =
      matchProjectFromPath(location.pathname)?.name === project.name;

    const fav = isFavorite(project.name);
    // An unresolved (blank) name is not a preference scope: no tile and no
    // colour lookup for it.
    const hasName =
      typeof project.name === "string" && project.name.trim() !== "";

    return (
      <li key={project.name}>
        <div
          data-testid={`sidebar-project-row-${project.name}`}
          data-dimmed={dimmed ? "true" : "false"}
          {...drag}
          onContextMenu={
            hasName
              ? (e) =>
                  rowMenu.onProjectContextMenu(
                    e,
                    project.name,
                    typeof project.group === "string" && project.group
                      ? project.group
                      : null,
                    // Every knowledge wiki, the shared one included: its group
                    // is fixed by its card (the server refuses a regroup).
                    { groupWiki: kind === "knowledge" },
                  )
              : undefined
          }
          className="group flex items-center gap-1 rounded-md px-1 py-0.5"
          style={{
            background: isCurrent ? "var(--bg-active)" : "transparent",
            ...(dimmed ? { opacity: 0.55 } : {}),
            ...dropStyle(drag["data-drop"], drag["data-dragging"] === "true"),
          }}
        >
          {/* Starred only: a grip on Projects rows would push them out of line
              with their group rows, which have no leading slot for it. */}
          {drag["data-drag-scope"] === "starred" && (
            <span
              data-drag-grip=""
              aria-hidden="true"
              className="w-2 shrink-0 text-[11px] leading-none opacity-0 group-hover:opacity-100 select-none"
              style={{
                color: "var(--text-tertiary)",
                opacity: drag["data-dragging"] === "true" ? 1 : undefined,
                cursor: "grab",
              }}
            >
              ⋮⋮
            </span>
          )}
          <button
            type="button"
            data-testid={`sidebar-project-expand-${project.name}`}
            onClick={() => setExpanded(project.name, !expandedNow)}
            className="w-4 h-4 flex items-center justify-center shrink-0 rounded hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-tertiary)" }}
            title={expandedNow ? "Collapse" : "Expand"}
            aria-label={
              expandedNow ? "Collapse terminals" : "Expand terminals"
            }
          >
            {expandedNow ? (
              <ChevronDown size={11} />
            ) : (
              <ChevronRight size={11} />
            )}
          </button>
          {/* The slot is always there so the mark tiles align across rows;
              expanded, it stays empty because the session rows below carry
              each state themselves. */}
          <ProjectActivityLed
            sessionIds={expandedNow ? [] : projectSessionIds}
          />
          {hasName && (
            <ProjectMark project={project.name} size={tileSize} kind={kind} />
          )}
          {/* The name wears the project colour on every row; the current one
              is told apart by the active background and the weight alone. */}
          <NavLink
            to={projectHref(project.name, isMobile)}
            draggable={false}
            className="flex-1 truncate text-[13px] py-0.5"
            style={{
              color: hasName
                ? nameColor(colorFor(project.name), theme)
                : "var(--text-secondary)",
              fontWeight: isCurrent ? 600 : undefined,
            }}
          >
            {project.name}
          </NavLink>
          {age !== null && (
            <span
              data-testid={`sidebar-project-age-${project.name}`}
              className="text-[11px] tabular-nums shrink-0"
              style={{ color: "var(--text-muted)" }}
            >
              {age}d
            </span>
          )}
          <button
            type="button"
            data-testid={`sidebar-project-create-terminal-${project.name}`}
            onClick={(e) => {
              e.preventDefault();
              handleCreateTerminal(project.name);
            }}
            className="opacity-0 group-hover:opacity-100 transition-opacity w-5 h-5 flex items-center justify-center rounded shrink-0"
            style={{
              border: "1px solid var(--border-subtle)",
              color: "var(--text-tertiary)",
            }}
            title={`New terminal in ${project.name}`}
            aria-label={`New terminal in ${project.name}`}
          >
            <Plus size={11} />
          </button>
          <button
            type="button"
            data-testid={`sidebar-project-favorite-${project.name}`}
            onClick={(e) => {
              e.preventDefault();
              toggle(project.name);
            }}
            className="opacity-0 group-hover:opacity-100 transition-opacity w-5 h-5 flex items-center justify-center rounded shrink-0"
            style={{
              border: "1px solid var(--border-subtle)",
              color: fav ? "var(--accent)" : "var(--text-tertiary)",
            }}
            title={fav ? "Remove from favorites" : "Add to favorites"}
            aria-label={fav ? "Remove from favorites" : "Add to favorites"}
          >
            <Star size={11} fill={fav ? "var(--accent)" : "none"} />
          </button>
          {/* The knowledge project is shared by every research round and is
              never archived from the sidebar. */}
          {kind !== "knowledge" && (
            <button
              type="button"
              data-testid={`sidebar-project-archive-${project.name}`}
              onClick={(e) => {
                e.preventDefault();
                archive(project.name);
                if (currentProject === project.name) navigate("/");
              }}
              className="opacity-0 group-hover:opacity-100 transition-opacity w-5 h-5 flex items-center justify-center rounded shrink-0"
              style={{
                border: "1px solid var(--border-subtle)",
                color: "var(--text-tertiary)",
              }}
              title={`Archive ${project.name}`}
              aria-label={`Archive ${project.name}`}
            >
              <ArchiveIcon size={11} />
            </button>
          )}
        </div>
        {expandedNow && projectSessions.length > 0 && (
          <ul
            className="mt-0.5 space-y-0.5 border-l"
            style={{
              marginLeft: sessionListIndent,
              borderColor: "var(--border-subtle)",
            }}
          >
            {projectSessions.map((s) => {
              // The highlight tracks the project, not the route: a focused
              // terminal can be on screen in the Cmd+B drawer, which renders
              // only OUTSIDE the terminal section. The old route gate made the
              // drawer's own session the one row that could never light up.
              const isFocused =
                currentProject === project.name && s.id === focusedId;
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    data-testid={`sidebar-session-${s.id}`}
                    onClick={() => {
                      // Persist, then dispatch — see the note on the focus
                      // listener above for why that order is load-bearing.
                      writeTerminalFocus(s.project, s.id);
                      dispatchTerminalFocus(s.project, s.id);
                      // The same destination as the project-name link, from
                      // the same function: the bare project route on a
                      // desktop, where `ProjectRedirect` resolves it via the
                      // Last-open-view bookmark (or falls through to the
                      // default section when there is none), and the terminal
                      // tab on a phone. Tapping a SESSION and landing on notes
                      // was the sharpest form of the problem the phone rule
                      // exists to solve.
                      navigate(projectHref(s.project, isMobile));
                    }}
                    className="w-full flex items-center gap-1.5 px-1.5 py-0.5 rounded text-left"
                    style={{
                      background: isFocused
                        ? "var(--bg-active)"
                        : "transparent",
                      color: isFocused
                        ? "var(--text-primary)"
                        : "var(--text-secondary)",
                    }}
                  >
                    <SessionIndicator sessionId={s.id} />
                    {/* One line, ellipsised; the whole label is on `title=`
                        so the truncation never hides what the row means. */}
                    <span
                      className="font-mono text-[11px] truncate"
                      title={sessionLabel(s)}
                    >
                      {sessionLabel(s)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </li>
    );
  };

  // The hamburger's box is the leading item of the first row, which is always
  // the Home row — Starred and Projects no longer take turns holding it.
  const hamburgerSlot = <HamburgerSlot />;

  return (
    // `pt-10` used to clear the floating toggle that hovered over this column.
    // The hamburger sits in the first header row instead, so the row starts at
    // the padding like every other one.
    //
    // That row is inside this `overflow-auto` box while the button is fixed to
    // the viewport, so the two line up at `scrollTop === 0` and only there:
    // scroll the project list and the button floats over whatever row has
    // risen to the top, exactly as the floating toggle it replaced did. Not a
    // regression, and not fixed by a `sticky` header either — sticky is
    // constrained by its own `<section>`, so the pinned row is pushed off as
    // soon as that section's box scrolls past, and the next header arrives at
    // the top with no slot in it. Pinning it for real means lifting the row out
    // of this scrollport and away from the list it heads, which is a bigger
    // change than the misalignment earns.
    <div className="p-3 overflow-auto h-full flex flex-col gap-5">
      <div className="flex items-center gap-2 px-1" data-testid="sidebar-first-row">
        {hamburgerSlot}
        <NavLink
          to="/"
          end
          data-testid="sidebar-home-link"
          className="flex flex-1 min-w-0 items-center gap-2 rounded-md px-2 py-1 text-[13px] font-semibold"
          style={({ isActive }) => ({
            color: "var(--text-primary)",
            background: isActive ? "var(--bg-active)" : "transparent",
            boxShadow: isActive ? "inset 2px 0 0 var(--accent)" : "none",
          })}
        >
          <HomeIcon size={13} aria-hidden="true" />
          {/* The host pill is the visible label from md up; phones hide it (HostBadge), so
              they see the word. Kept for screen readers everywhere: the name reads "Home <host>". */}
          <span className="md:sr-only">Home</span>{" "}
          <HostBadge />
        </NavLink>
      </div>
      {starredProjects.length > 0 && (
        <section data-testid="sidebar-section-starred">
          <SectionHeader
            icon={Star}
            label="Starred"
            testId="sidebar-section-starred"
            count={starredProjects.length}
            collapse={{
              collapsed: starredHidden,
              onToggle: toggleStarred,
            }}
          />
          {!starredHidden && (
            <ul className="space-y-0.5">
              {starredTree.map((node) => {
                const p = starredByName.get(node.name);
                return p
                  ? renderProjectRow(p, starredRowProps(`p:${node.name}`, null))
                  : null;
              })}
            </ul>
          )}
        </section>
      )}
      <section data-testid="sidebar-section-projects">
        <SectionHeader
          icon={FolderOpen}
          label="Projects"
          testId="sidebar-section-projects"
          count={otherProjects.filter((p) => !isGroupWiki(p)).length}
          collapse={{
            collapsed: projectsHidden,
            onToggle: toggleProjects,
          }}
          onNew={() => setNewKind("project")}
        />
        {!projectsHidden && (
          <ul className="space-y-0.5" data-testid="sidebar-projects-tree">
            {projectTree.map((node) => {
              if (node.kind === "project") {
                const p = projectsByName.get(node.name);
                return p
                  ? renderProjectRow(p, dragRowProps(`p:${node.name}`, null))
                  : null;
              }
              // The group wiki is pinned first and not draggable, so no
              // member can be dropped above it.
              const all = node.members
                .map((m) => projectsByName.get(m))
                .filter((p) => p !== undefined);
              const wikis = all.filter(isGroupWiki);
              const members = [...wikis, ...all.filter((p) => !isGroupWiki(p))];
              return (
                <SidebarGroupRow
                  key={`g:${node.name}`}
                  name={node.name}
                  members={members.map((p) => p.name)}
                  wikis={wikis.map((p) => p.name)}
                  sessionIds={members.flatMap((p) =>
                    (sessionsByProject.get(p.name) ?? []).map((s) => s.id),
                  )}
                  collapsed={ownFlag(groupCollapsed, node.name) && revealedGroup !== node.name}
                  onToggle={() => toggleGroup(node.name)}
                  isMobile={isMobile}
                  dragProps={dragRowProps(`g:${node.name}`, null)}
                  onContextMenu={(e) =>
                    rowMenu.onGroupContextMenu(e, node.name, () =>
                      toggleGroup(node.name),
                    )
                  }
                >
                  {members.map((p) =>
                    isGroupWiki(p)
                      ? renderProjectRow(p)
                      : renderProjectRow(p, dragRowProps(`p:${p.name}`, node.name)),
                  )}
                </SidebarGroupRow>
              );
            })}
          </ul>
        )}
      </section>
      <section data-testid="sidebar-section-research">
        <SectionHeader
          icon={FlaskConical}
          label="Research"
          testId="sidebar-section-research"
          count={researchProjects.length}
          collapse={{
            collapsed: researchHidden,
            onToggle: toggleResearch,
          }}
          onNew={() => setNewKind("research")}
        />
        {!researchHidden && (
          <ul className="space-y-0.5">
            {researchProjects.map((p) => renderProjectRow(p))}
          </ul>
        )}
      </section>
      {/* Footer links, after every project list. The Archive link carries no
          count: one would cost an archive request on every page. */}
      <ul className="space-y-0.5">
        <li>
          <NavLink
            to="/terminals"
            data-testid="sidebar-terminals-link"
            className="flex items-center gap-2 rounded-md px-1.5 py-1 text-[12px]"
            style={({ isActive }) => ({
              color: isActive
                ? "var(--text-primary)"
                : "var(--text-tertiary)",
              background: isActive ? "var(--bg-active)" : "transparent",
            })}
          >
            <TerminalIcon size={12} />
            <span>Terminals</span>
          </NavLink>
        </li>
        <li>
          <NavLink
            to="/archive"
            data-testid="sidebar-archive-link"
            className="flex items-center gap-2 rounded-md px-1.5 py-1 text-[12px]"
            style={({ isActive }) => ({
              color: isActive
                ? "var(--text-primary)"
                : "var(--text-tertiary)",
              background: isActive ? "var(--bg-active)" : "transparent",
            })}
          >
            <Inbox size={12} />
            <span>Archive</span>
          </NavLink>
        </li>
      </ul>

      <section className="mt-auto">
        <SectionHeader icon={GitBranch} label="Git" />
        <GitSummary />
      </section>

      {createError && (
        <div
          className="mx-1 px-2 py-1.5 rounded-md text-[11px]"
          style={{
            background: "var(--bg-elevated)",
            border: "1px solid color-mix(in srgb, var(--red) 40%, transparent)",
            color: "var(--red)",
          }}
        >
          {createError}
        </div>
      )}

      <section className="px-1 pb-3 space-y-0.5">
        <button
          data-testid="sidebar-help"
          onClick={() => navigate("/view/_help/panel-guide.md")}
          className="flex items-center gap-2 w-full text-[12px] px-2 py-1.5 rounded-md transition-colors"
          style={{ color: "var(--text-muted)" }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = "var(--bg-hover)";
            e.currentTarget.style.color = "var(--text-secondary)";
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = "transparent";
            e.currentTarget.style.color = "var(--text-muted)";
          }}
        >
          <HelpCircle size={14} />
          Help & Shortcuts
        </button>
        <button
          data-testid="sidebar-agent-settings"
          onClick={() => navigate("/settings")}
          className="flex items-center gap-2 w-full text-[12px] px-2 py-1.5 rounded-md transition-colors"
          style={{ color: "var(--text-muted)" }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = "var(--bg-hover)";
            e.currentTarget.style.color = "var(--text-secondary)";
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = "transparent";
            e.currentTarget.style.color = "var(--text-muted)";
          }}
        >
          <Settings size={14} />
          Settings
        </button>
        <div
          className="flex items-center gap-2 w-full text-[12px] px-2 py-1.5 rounded-md"
          style={{ color: "var(--text-muted)" }}
        >
          <button
            type="button"
            data-testid="sidebar-mobile-access-open"
            onClick={() => setMobileAccessOpen(true)}
            className="flex items-center gap-2 flex-1 text-left transition-colors"
            style={{ color: "inherit" }}
            onMouseEnter={(e) => {
              e.currentTarget.style.color = "var(--text-secondary)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.color = "var(--text-muted)";
            }}
            title={
              accessRefused
                ? "Managed on the host"
                : mobileIsOn
                  ? "Show QR code"
                  : "Enable to show QR code"
            }
          >
            <Smartphone size={14} />
            <span>Mobile access</span>
          </button>
          <Toggle
            on={mobileIsOn}
            onChange={onMobileToggle}
            label="Mobile access"
            disabled={accessRefused}
          />
        </div>
        <div
          className="flex items-center gap-2 w-full text-[12px] px-2 py-1.5 rounded-md"
          style={{ color: "var(--text-muted)" }}
        >
          <button
            type="button"
            data-testid="sidebar-lan-access-open"
            onClick={() => setLanAccessOpen(true)}
            className="flex items-center gap-2 flex-1 text-left transition-colors"
            style={{ color: "inherit" }}
            onMouseEnter={(e) => {
              e.currentTarget.style.color = "var(--text-secondary)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.color = "var(--text-muted)";
            }}
            title={
              accessRefused
                ? "Managed on the host"
                : lanIsOn
                  ? "Show LAN link"
                  : lanHasInterface
                    ? "Enable to show LAN link"
                    : "No LAN interface detected"
            }
          >
            <Wifi size={14} />
            <span>LAN access</span>
          </button>
          <Toggle
            on={!!lanIsOn}
            onChange={onLanToggle}
            label="LAN access"
            disabled={accessRefused || (!lanIsOn && !lanHasInterface)}
          />
        </div>
        <div
          className="flex items-center gap-2 w-full text-[12px] px-2 py-1.5 rounded-md"
          style={{ color: "var(--text-muted)" }}
        >
          <button
            type="button"
            data-testid="sidebar-auto-sync-open"
            onClick={() => setAutoSyncOpen(true)}
            className="flex items-center gap-2 flex-1 text-left transition-colors"
            style={{ color: "inherit" }}
            onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text-secondary)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-muted)"; }}
            title="Auto-sync notes & progress across machines"
          >
            <RotateCw size={14} />
            <span>Auto-sync</span>
          </button>
          <Toggle on={!!autoSync?.enabled} onChange={onAutoSyncToggle} label="Auto-sync" />
        </div>
      </section>
      {mobileAccessOpen && (
        <MobileAccessModal onClose={() => setMobileAccessOpen(false)} />
      )}
      {lanAccessOpen && (
        <LanAccessModal onClose={() => setLanAccessOpen(false)} />
      )}
      {autoSyncOpen && <AutoSyncModal onClose={() => setAutoSyncOpen(false)} />}
      {newKind && (
        <NewProjectDialog
          initialKind={newKind}
          onClose={() => setNewKind(null)}
          restore={restore}
        />
      )}
      {rowMenu.element}
    </div>
  );
}
