/**
 * The panel's one speech host.
 *
 * {@link useSpeechHost} owns a single `<audio>` element and a single utterance
 * channel, so "only one thing speaks" is structural *only while the hook runs
 * once*. It used to be called per surface, and the panel mounts two surfaces at
 * the same time: `ProjectView`'s iTerm surface and `TerminalDrawer`'s, which is
 * mounted on Cmd+B over whatever page is showing. Two surfaces meant two hosts,
 * two `<audio>` elements and two independent armed cells — the same utterance
 * echoed twice, two cells talked over each other (barge-in is per-player), the
 * same cell rendered `speaking` in one view and `unheard` in the other, and the
 * one-armed-cell-per-browser invariant held only per surface.
 *
 * So the host is hoisted here, above the routes AND above the drawer, and every
 * surface reads the same value out of context. The surfaces still pass
 * `speech` explicitly down into the grid: the prop is what proves the wiring —
 * a surface that forgets it leaves every cell `empty`, and its suite says so.
 * Letting the grid reach into this context itself would delete that signal.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useInRouterContext, useLocation, useNavigate, type NavigateFunction } from "react-router-dom";
import { preferences } from "../../preferences/declarations";
import { usePreference } from "../../preferences/usePreference";
import { matchProjectFromPath, matchProjectFromViewPath } from "../projects/matchProjectFromPath";
import { isFullscreenLayerActive } from "../shell/Layout/fullscreenLayer";
import { readLastPath } from "../shell/lastPath";
import {
  alertOnAnswer,
  arriveAtCell,
  drawerShowsProject,
  focusedVisibleSessionIdFor,
  returnPathFor,
  type AnswerAlertDeps,
} from "./answerAlert";
import { isDocSpeechKey } from "./docKey";
import { coveredByLayer, playerSlotOf } from "./playerSlots";
import { PlayerContext, type Player } from "./playerParts";
import { playerSource, type PlayerSourcePort } from "./playerSource";
import { SpeechPlayer } from "./SpeechPlayer";
import { useMediaSessionTransport, type TransportArrival } from "./useMediaSessionTransport";
import { useOpenaiVoicesSnapshot } from "./useOpenaiVoices";
import {
  useSpeechHost,
  type AnswerWaitingPort,
  type PageSpeech,
  type SpeechRunEvent,
} from "./useSpeechHost";
import { forgetStopFocus } from "./usePlayerFocus";
import { useSpeechKeys } from "./useSpeechKeys";
import type { GridSpeech, Utterance } from "./types";
import type { VoiceLanguage } from "./voiceLanguage";

/**
 * {@link PageSpeech} as the provider publishes it: the host's pair, plus what
 * only the provider can answer because only it keeps the open-page record.
 */
export interface PanelPageSpeech extends PageSpeech {
  /**
   * Stops the page's run if — and only if — it owns the player: the host's
   * speaking session is this key. A clear's first step, so nothing the run
   * plays or warms lands after it. Ownership, not the key's state: a page's
   * first unit warming in the background reads `preparing` while an answer
   * owns the player, and `onStop` silences whatever plays.
   */
  stopPageRun(key: string): void;
  /**
   * Stops the open page whose run owns the player, if any — a cache wipe's
   * first step, so nothing the run plays or warms lands after it. An answer
   * owning the player keeps speaking. `onStop`, not
   * `stopDocument`: the run's end forgets the page, as every end of a page's run does.
   */
  stopPageRuns(): void;
}

const SpeechHostContext = createContext<GridSpeech | null>(null);
const PageSpeechContext = createContext<PanelPageSpeech | null>(null);
/** Whether a page's key has a run, playing or paused; a new function whenever the answer may differ. */
const PageRunContext = createContext<((key: string) => boolean) | null>(null);
/** The `languageFor` port as the provider was handed it; null without a provider. */
const LanguageForContext = createContext<((key: string) => VoiceLanguage | undefined) | null>(null);

/**
 * Where the focused cell is read from. The provider combines it with the route
 * and the drawer (`focusedVisibleSessionIdFor`) into the cell on screen.
 */
export interface FocusedCellPort {
  /** The project's focused cell. */
  read: (project: string) => string | null;
  /** The standalone `/terminals` page's focused cell. */
  readStandalone: () => string | null;
  /** Calls `onChange` whenever either focus may have changed; returns the unsubscribe. */
  subscribe: (onChange: () => void) => () => void;
}

/**
 * Everything the provider knows about the terminals comes in here: the speech
 * feature does not import `features/terminal`. `TerminalSpeechHost` is the one
 * component that reads the terminal's stores and builds these.
 */
interface Props {
  children: ReactNode;
  /** The session's project and names at the moment of asking, or undefined. */
  sessionOf: AnswerAlertDeps["sessionOf"];
  /** Calls `onChange` whenever what `sessionOf` answers may have changed; for the player's label. */
  subscribeSessions?: (onChange: () => void) => () => void;
  /** Whether the session is still open, for the idle transport. */
  isSessionOpen: (sessionId: string) => boolean;
  focusedCell: FocusedCellPort;
  /** Whether the terminal drawer is on screen. */
  drawerVisible: boolean;
  /**
   * Whether the terminal drawer was left open on a viewport with room for it,
   * also on a route that cannot show it. Default false.
   */
  drawerReady?: boolean;
  /** What a person working the transport does to the cell: clear its attention LED. */
  onArrival: TransportArrival;
  answerWaiting: AnswerWaitingPort;
  /** Told of every run event; see {@link SpeechRunEvent}. */
  onRunChange?: (event: SpeechRunEvent) => void;
  voiceFor: (sessionId: string) => string;
  /** The project a session belongs to, for its playback rate. */
  projectFor?: (sessionId: string) => string | null | undefined;
  /**
   * The voice language of a session or page key, or `undefined` while a
   * session cannot be placed yet; see `SpeechHostOptions.languageFor`.
   */
  languageFor: (sessionId: string) => VoiceLanguage | undefined;
}

/** What the answer alert and the player's label read off the router, kept current by {@link RouterBridge}. */
interface RouterView {
  navigate: NavigateFunction | null;
  pathname: string;
  search: string;
  hash: string;
}

/**
 * Mirrors the router's navigate and location into the provider's ref. A child
 * rather than hooks in the provider itself, because the provider is also
 * mounted without a router — a surface's own suite — and the router hooks throw
 * there; this is only rendered when a router is above.
 */
function RouterBridge({
  view,
  onRouteChange,
}: {
  view: { current: RouterView };
  onRouteChange: () => void;
}): null {
  const navigate = useNavigate();
  const { pathname, search, hash } = useLocation();
  // In an effect, so a render React throws away never runs the mirror ahead.
  useEffect(() => {
    view.current = { navigate, pathname, search, hash };
    onRouteChange();
  }, [navigate, pathname, search, hash, view, onRouteChange]);
  return null;
}

const NEVER_CHANGES = () => () => {};

/** The address a page's run was started from: the router's pathname plus search. */
type PageStartAddress = { pathname: string; search: string };

/** Mount once, above every terminals surface. See `App.tsx`. */
export function SpeechHostProvider({
  children,
  sessionOf,
  subscribeSessions = NEVER_CHANGES,
  isSessionOpen,
  focusedCell,
  drawerVisible,
  drawerReady = false,
  onArrival,
  answerWaiting,
  onRunChange,
  voiceFor,
  projectFor,
  languageFor,
}: Props) {
  // The answer alert (see `answerAlert.ts`): raised for a live arrival, read at
  // the moment it lands — what is on screen then, the session list then.
  const inRouter = useInRouterContext();
  const routerView = useRef<RouterView>({ navigate: null, pathname: "", search: "", hash: "" });
  // The readers are called from callbacks made once per provider, so they are
  // read through a ref rather than captured; mirrored in an effect, like the
  // router view, so a render React throws away never runs the mirror ahead.
  const portsRef = useRef({ sessionOf, focusedCell });
  useEffect(() => {
    portsRef.current = { sessionOf, focusedCell };
  }, [sessionOf, focusedCell]);
  const drawerVisibleRef = useRef(drawerVisible);
  useEffect(() => {
    drawerVisibleRef.current = drawerVisible;
  }, [drawerVisible]);
  const drawerReadyRef = useRef(drawerReady);
  useEffect(() => {
    drawerReadyRef.current = drawerReady;
  }, [drawerReady]);
  // What the answer alert and the player read to name a cell and to arrive at
  // it: the session list, the drawer and the project's last path at the moment
  // of asking, and the router's navigate.
  const [cellPlumbing] = useState<
    Pick<AnswerAlertDeps, "sessionOf" | "navigate" | "drawerShows" | "returnPath">
  >(() => ({
    sessionOf: (sessionId) => portsRef.current.sessionOf(sessionId),
    navigate: (path) => routerView.current.navigate?.(path),
    drawerShows: (project) =>
      drawerShowsProject(routerView.current.pathname, drawerVisibleRef.current, project),
    returnPath: (project) =>
      returnPathFor(project, readLastPath(project), drawerReadyRef.current),
  }));
  /** The focused cell on screen right now: the project's, the drawer's, or the standalone page's. */
  const readFocusedVisible = useCallback(
    () =>
      focusedVisibleSessionIdFor(
        routerView.current.pathname,
        drawerVisibleRef.current,
        portsRef.current.focusedCell.read,
        portsRef.current.focusedCell.readStandalone,
      ),
    [],
  );
  const onAnswer = useCallback(
    (utterance: Utterance, recovered: boolean) => {
      alertOnAnswer(utterance, recovered, {
        ...cellPlumbing,
        focusedVisibleSessionId: readFocusedVisible,
        documentVisible: () => document.visibilityState === "visible",
      });
    },
    [cellPlumbing, readFocusedVisible],
  );

  // The cell being looked at, for the host's preload order (design D6): the
  // focused cell on screen while the tab is visible — the same rule the
  // answer alert reads — and null for a hidden tab. State, because the host
  // reacts to its change by promoting that cell's queued preloads.
  const [lookedAtSessionId, setLookedAtSessionId] = useState<string | null>(null);
  // The looked-at rule is re-evaluated whenever what is on screen can change:
  // the route (RouterBridge), the drawer, a focus change anywhere, the
  // standalone page's focus, and the tab going hidden/visible.
  // The project the route shows, for the player's "elsewhere" accent; state, so a navigation reaches it.
  const [projectOnScreen, setProjectOnScreen] = useState<string | null>(null);
  const recheckLookedAt = useCallback(() => {
    const { pathname } = routerView.current;
    setProjectOnScreen(matchProjectFromPath(pathname)?.name ?? matchProjectFromViewPath(pathname));
    setLookedAtSessionId(document.visibilityState === "visible" ? readFocusedVisible() : null);
  }, [readFocusedVisible]);
  useEffect(() => {
    // After drawerVisibleRef's own effect has run (effects run in order).
    recheckLookedAt();
  }, [drawerVisible, recheckLookedAt]);
  const subscribeFocus = focusedCell.subscribe;
  useEffect(() => {
    const unsubscribe = subscribeFocus(recheckLookedAt);
    document.addEventListener("visibilitychange", recheckLookedAt);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", recheckLookedAt);
    };
  }, [subscribeFocus, recheckLookedAt]);

  // The pages being spoken right now, by key. A page's key is open from its
  // Play until its run ends, whatever ends it — which is what the idle
  // transport asks, and the terminal's port, which knows only sessions, cannot
  // answer for a page. The host says when: it forgets the page then. Each
  // with the address its run was started from, which is the way back to a page
  // left behind: a project tab's or a pull request's route is not in its key.
  const openPagesRef = useRef<Map<string, PageStartAddress>>(new Map());
  const onPageForgotten = useCallback((key: string): void => {
    openPagesRef.current.delete(key);
  }, []);
  const isKeyOpen = useCallback(
    (sessionId: string): boolean =>
      isDocSpeechKey(sessionId)
        ? openPagesRef.current.has(sessionId)
        : isSessionOpen(sessionId),
    [isSessionOpen],
  );

  const playerPort = useMemo<PlayerSourcePort>(
    () => ({
      sourceFor: (key) =>
        playerSource(key, {
          sessionOf,
          isPageOpen: (page) => openPagesRef.current.has(page),
          projectOnScreen,
        }),
      subscribe: subscribeSessions,
      openSource: (key) => {
        const { navigate, pathname, search, hash } = routerView.current;
        const slot = playerSlotOf(key);
        const covered = coveredByLayer(isFullscreenLayerActive(), slot);
        // A page's run outlives its viewer. One with no slot on screen was left
        // behind, unless this is the very address it was started from; the way
        // back is that address, and playback is not touched.
        const started = slot === null ? openPagesRef.current.get(key) : undefined;
        if (started && (started.pathname !== pathname || started.search !== search)) {
          void navigate?.(started);
          return;
        }
        // Any other page is on this very route, as is a cell of the drawer on screen.
        const project = sessionOf(key)?.project;
        const onThisRoute = project === undefined || cellPlumbing.drawerShows?.(project) === true;
        // A cell in view is only focused: a navigation, even to this very URL, would close its layer.
        const inView = slot !== null && !covered;
        const plumbing = inView ? { ...cellPlumbing, navigate: () => {} } : cellPlumbing;
        if (project !== undefined) arriveAtCell(key, project, plumbing);
        if (!onThisRoute || !covered) return;
        // Every fullscreen layer closes on a navigation, and one to the same URL keeps the page
        // mounted, so its run goes on. The entry's state is dropped: a fullscreen mockup is in it.
        void navigate?.({ pathname, search, hash }, { replace: true });
      },
    }),
    [cellPlumbing, projectOnScreen, sessionOf, subscribeSessions],
  );

  const speech = useSpeechHost({
    onAnswer,
    isSessionOpen: isKeyOpen,
    onRunChange: (event) => {
      if (event.type === "end") forgetStopFocus();
      onRunChange?.(event);
    },
    onPageForgotten,
    voiceFor,
    projectFor,
    languageFor,
    answerWaiting,
    lookedAtSessionId,
  });

  // Here for the same reason the host is: `navigator.mediaSession` is one state
  // machine per DOCUMENT, so a transport mounted per surface would have the two
  // surfaces overwriting each other's action handlers and each clearing them on
  // the other's unmount. One host, one audio element, one transport.
  //
  // The second argument is what the panel does when a person — as opposed to
  // autoplay — works the transport: it clears that cell's attention LED. The
  // hooks are handed it rather than importing it, because the rule reads the
  // terminal's activity channel and writes to the terminal's socket, and
  // `features/speech` does not depend on `features/terminal`
  // (`terminalInstances.ts` already imports `speechTransportKeyFor` from
  // `./useSpeechKeys`). `TerminalSpeechHost` is the one place that sees both
  // features at once, so it hands the rule in as `onArrival`. See
  // `features/terminal/attentionArrival`.
  useMediaSessionTransport(speech, onArrival);

  // And here for the same reason again: one `window` keydown listener, not one
  // per surface, or a single Ctrl+Shift+Space would toggle the transport twice
  // — pause, then resume — and read as a key that does nothing at all.
  useSpeechKeys(speech, onArrival);

  // Page speech, with the open-page record kept beside it so the two cannot
  // drift: every Play and stop a page makes goes through here. Stable for the
  // provider's life — the host's own pair moves with every arrival, and a
  // surface that stops its page in an effect's cleanup must not read that as a
  // reason to stop — so the host's pair is read through a mirror, like the
  // ports above. Synced in a
  // LAYOUT effect, not a passive one: a page calls these from its own effects,
  // and a child's passive effect runs before its parent's, so a passive mirror
  // would hand it the host of the render before.
  const { speakDocument, stopDocument, onStop, speakingSessionId, pausedSessionId } = speech;
  const pageHasRun = useCallback(
    (key: string): boolean => speakingSessionId === key || pausedSessionId === key,
    [speakingSessionId, pausedSessionId],
  );
  const pageHostRef = useRef({ speakDocument, stopDocument, onStop, speakingSessionId });
  useLayoutEffect(() => {
    pageHostRef.current = { speakDocument, stopDocument, onStop, speakingSessionId };
  }, [speakDocument, stopDocument, onStop, speakingSessionId]);
  const [pageSpeech] = useState<PanelPageSpeech>(() => ({
    speakDocument: (input) => {
      // Where it is started from, replacing where it was started from before.
      const { pathname, search } = routerView.current;
      openPagesRef.current.set(input.key, { pathname, search });
      pageHostRef.current.speakDocument(input);
    },
    stopDocument: (key) => {
      pageHostRef.current.stopDocument(key);
      openPagesRef.current.delete(key);
    },
    stopPageRun: (key) => {
      const host = pageHostRef.current;
      if (host.speakingSessionId === key) host.onStop(key);
    },
    stopPageRuns: () => {
      const host = pageHostRef.current;
      const owner = host.speakingSessionId;
      if (owner !== null && openPagesRef.current.has(owner)) host.onStop(owner);
    },
  }));

  const player = useMemo<Player>(
    () => ({
      speech,
      port: playerPort,
      voiceFor,
      onPlayPause: (sourceKey) => {
        // A page has no waiting state to give a body back from.
        if (!isDocSpeechKey(sourceKey)) answerWaiting.transport(sourceKey);
        onArrival(sourceKey);
      },
      onArrival,
    }),
    [speech, playerPort, voiceFor, answerWaiting, onArrival],
  );

  return (
    <SpeechHostContext.Provider value={speech}>
      <PageSpeechContext.Provider value={pageSpeech}>
        <PageRunContext.Provider value={pageHasRun}>
          <LanguageForContext.Provider value={languageFor}>
            {inRouter && <RouterBridge view={routerView} onRouteChange={recheckLookedAt} />}
            <PlayerContext.Provider value={player}>{children}</PlayerContext.Provider>
            <SpeechPlayer player={player} />
          </LanguageForContext.Provider>
        </PageRunContext.Provider>
      </PageSpeechContext.Provider>
    </SpeechHostContext.Provider>
  );
}

/**
 * The panel's speech host. Throws rather than falling back to a private host:
 * a silent fallback is exactly the bug this provider exists to remove, and it
 * would come back the moment a surface is mounted somewhere new.
 */
export function usePanelSpeech(): GridSpeech {
  const speech = useContext(SpeechHostContext);

  if (!speech) {
    throw new Error(
      "usePanelSpeech: no <SpeechHostProvider> above this surface. The panel has " +
        "exactly one speech host; mount the provider above the routes and the " +
        "terminal drawer rather than hosting a second one here.",
    );
  }

  return speech;
}

/**
 * Page speech from the panel's one host. Throws without a provider, for the
 * same reason {@link usePanelSpeech} does.
 */
export function usePageSpeech(): PanelPageSpeech {
  const pageSpeech = useContext(PageSpeechContext);

  if (!pageSpeech) {
    throw new Error(
      "usePageSpeech: no <SpeechHostProvider> above this page. The panel has " +
        "exactly one speech host; a page speaks through it rather than hosting " +
        "a second one here.",
    );
  }

  return pageSpeech;
}

/**
 * Whether the page has a run, playing or paused: the voice is its key's, held
 * or not. What unfolds a page's row and turns its Play into Stop, read from the
 * host rather than kept by the toolbar, because the run outlives the viewer
 * that started it. A hook of its own, not a reader on {@link PanelPageSpeech}:
 * that object is stable for the provider's life, so it could not re-render a
 * toolbar when the run starts or ends. Throws without a provider, for the same
 * reason {@link usePanelSpeech} does.
 */
export function usePageHasRun(key: string): boolean {
  const pageHasRun = useContext(PageRunContext);

  if (!pageHasRun) {
    throw new Error("usePageHasRun: no <SpeechHostProvider> above this page.");
  }

  return pageHasRun(key);
}

const NO_PAGE_RUNS = (): void => {};

/**
 * {@link PanelPageSpeech.stopPageRuns} for Settings, the one caller that does
 * not throw without a provider: Settings is not a speaking surface, and with
 * no host above it there is no page run to stop. (Its suites mount it bare.)
 */
export function useStopPageRuns(): () => void {
  return useContext(PageSpeechContext)?.stopPageRuns ?? NO_PAGE_RUNS;
}

/**
 * The panel's host for a page's Play-from-here layer, or null without a
 * provider. Not a fallback host: the layer only READS the playing unit from it
 * (a press goes through the page's toolbar, which does require the host), so
 * with no host above it there is simply nothing playing to pin. Viewers are
 * mounted bare in many suites.
 */
export function usePanelSpeechIfMounted(): GridSpeech | null {
  return useContext(SpeechHostContext);
}

/**
 * The voice language port the host prepares with — the provider's
 * `languageFor` — for a surface that prepares a page itself (the toolbar's
 * `pageHasSpeech`, play-from-here's units), so it prepares the page as the host
 * will. Without a provider (viewers mounted bare in many suites) every key is
 * English, `prepare`'s default; so is a key the port cannot answer yet, as the
 * host's provisional preparation is (a page's key always has an answer).
 *
 * The caller reads the port during render, so this hook subscribes to
 * everything the answer depends on — the engine, the default and per-project
 * voices, the cascade order, and the live OmniVoice list (which lands after a
 * reload and turns a saved openai voice from "unknown" into a known locale) —
 * as `useVoiceChanges` does. A voice changed in Settings or
 * on the project card then re-renders a mounted page, which re-prepares its
 * units in the new language. The values are discarded: subscribing IS the point.
 */
export function useLanguageFor(): (key: string) => VoiceLanguage {
  usePreference(preferences.speechEngine);
  usePreference(preferences.speechVoice);
  usePreference(preferences.speechVoiceByProject);
  usePreference(preferences.speechCascadeOrder);
  useOpenaiVoicesSnapshot();
  const port = useContext(LanguageForContext);
  return useCallback((key: string): VoiceLanguage => port?.(key) ?? "en", [port]);
}

export default SpeechHostProvider;
