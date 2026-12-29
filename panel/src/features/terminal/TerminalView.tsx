import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  acquireTerminal,
  followBottomAcrossResize,
  hasExited,
  releaseTerminal,
  type LiveTerminal,
} from "./terminalInstances";
import { composerFieldHasFocus } from "./AnswerComposer";
import { AnswerPane } from "./AnswerPane";
import {
  getAnswerPaneState,
  markSeenUtterances,
  setAnswerPaneOpen,
  useAnswerPaneState,
} from "./answerPaneState";
import { useAnswerWaiting } from "./answerWaiting";
import { BootLegend } from "./BootLegend";
import { captureBufferSnapshot } from "./bufferSnapshot";
import { SpeechControlBar } from "./SpeechControlBar";
import { useMobileReconnect } from "./useMobileReconnect";
import { useSwipeTargetRef } from "./swipeTargets";
import { viewportLooksBlank } from "./viewportBlank";
import { useIsMobile } from "../shell/useIsMobile";
import { usePanelShortcut } from "../shell/usePanelShortcut";
import { getStoredAutoOpenAnswer } from "../speech/autoOpenAnswer";
import { useCellPlayer } from "../speech/CellPlayer";
import { CellDock, DOCK_OVERHANG } from "../speech/PlayerDock";
import { PlayerSlot } from "../speech/PlayerSlot";
import type { GridSpeech } from "../speech/types";
import { utteranceUnderCursor, type UtteranceQueue } from "../speech/utteranceQueue";

interface TerminalViewProps {
  sessionId: string;
  focused?: boolean;
  onExit?: () => void;
  onReady?: (api: TerminalHandle) => void;
  /**
   * The panel's speech host. Passed by every grid cell; absent only where a
   * terminal is shown outside one, which has no cell transport to offer.
   */
  speech?: GridSpeech;
  /**
   * Whether the speech row is shown. On by DEFAULT — it is a standing control,
   * not something to be found — and it is a ROW IN FLOW above the xterm, whose
   * height is therefore reserved from mount. Hiding it hands that height back
   * to the terminal, which is the one place a refit is the correct response.
   */
  speechBarVisible?: boolean;
}

export interface ColoredRun {
  text: string;
  fg?: string;
  bg?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  dim?: boolean;
  strike?: boolean;
}

export type ColoredLine = ColoredRun[];

export interface BufferSnapshot {
  lines: ColoredLine[];
  /** Index of the first line currently visible in the terminal viewport. */
  viewportTopIndex: number;
  /** Index of the last line currently visible in the terminal viewport. */
  viewportBottomIndex: number;
  /** Number of rows per page (= terminal.rows). */
  pageSize: number;
  /** Pixel width of the terminal container at snapshot time. */
  pixelWidth: number;
  /** Pixel font-size used by the terminal. */
  fontSize: number;
  /** Default foreground color from the theme. */
  defaultFg: string;
  /** Default background color from the theme. */
  defaultBg: string;
}

export interface TerminalHandle {
  sessionId: string;
  send: (data: string) => void;
  focus: () => void;
  getBufferSnapshot: () => BufferSnapshot;
}

export function TerminalView({
  sessionId,
  focused = true,
  onExit,
  onReady,
  speech,
  speechBarVisible = true,
}: TerminalViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const instRef = useRef<LiveTerminal | null>(null);
  // Track the current ws as React state so useMobileReconnect gets the
  // fresh reference after inst.reopen() swaps inst.ws. Initialised lazily
  // inside the mount effect below.
  const [ws, setWs] = useState<WebSocket | null>(null);

  // Whether the cell's answer pane is open. It lives in `answerPaneState`, a
  // module-level store keyed by session, NOT in component state: maximize, grid presets, drag and seam
  // resize all remount this view (the grid swaps its body subtree), and the
  // xterm survives that only because `terminalInstances` keeps it outside
  // React — the pane's state has to survive the same way. The store is in
  // memory, so a reload still starts closed. The bar's eye toggles `open`; the
  // pane itself mounts here, as a sibling of the observed container, exactly
  // like the bar. The "Open on new answer" preference is not copied into the
  // store: the arrival effect below reads it from Settings when an answer lands.
  const { open: answerOpen } = useAnswerPaneState(sessionId);

  // Hiding the bar CLOSES the pane rather than merely covering it — a pane
  // without its bar has no eye to close it, and one that came back unasked
  // when the bar returned would be a surprise. Not a user close: the pane is
  // not hidden by choice, so the next answer may open it again.
  //
  // The legend follows for free: it is a derivation over `answerOpen` among
  // other stores (see `legendShown` below), and closing the pane here already
  // makes that derivation false. There is nothing left here to put away
  // separately, and showing the bar again does not bring the legend back on
  // its own — it takes an open, empty pane, which this effect just closed.
  useEffect(() => {
    if (speechBarVisible) return;
    setAnswerPaneOpen(sessionId, false);
  }, [sessionId, speechBarVisible]);

  // Arrival detection. Every utterance id the queue has ever shown this cell
  // is recorded in the store; an id not seen before is a new answer. The first
  // call for a session seeds the set silently — the utterance the server hands
  // a freshly mounted tab is old news, not an answer to the question just
  // asked — and because the set outlives the view, a remount is not an
  // arrival either. Cursor moves (previous / next) and playback introduce no
  // new ids and so open nothing.
  const queue: UtteranceQueue | undefined = speech?.queueFor(sessionId);
  useEffect(() => {
    if (!queue) return;
    // Spread, not nested: `previous` is a list of up to five answers, and a
    // list dropped into this array as one element survives the null filter and
    // maps to `undefined` — which records nothing, and leaves every answer in
    // the history to come back as an arrival the next time it is offered.
    const ids = [...queue.previous, queue.current, ...queue.pending]
      .filter((u) => u !== null)
      .map((u) => u.id);
    const arrived = markSeenUtterances(sessionId, ids).length > 0;
    // The preference is read HERE, at arrival, rather than held as a copy: a
    // change in Settings reaches a cell that already exists. The bar's
    // visibility outranks it, as it outranks the eye. The arrival is still
    // recorded above: it is not held back for the bar's return. A pane the
    // user hid by choice stays hidden until the user shows it again; read at
    // arrival from the store, like the preference.
    if (
      arrived &&
      speechBarVisible &&
      getStoredAutoOpenAnswer() &&
      !getAnswerPaneState(sessionId).hiddenByChoice
    ) {
      setAnswerPaneOpen(sessionId, true);
    }
  }, [sessionId, queue, speechBarVisible]);

  // A pane a launcher press opened is no longer put back the way the press
  // found it once the wait ends: `answerPaneState` keeps no memory of why the
  // pane is open, so an agent that boots, works and finishes without ever
  // speaking — the exit `answerWaiting` calls the silent-agent one — simply
  // leaves the pane sitting open and empty over the terminal, exactly as the
  // eye would have left it. Nothing here closes it any more, and nothing has
  // to: the pane sitting open and empty is exactly the state `legendShown`
  // below reads as "show the legend".
  const { waiting } = useAnswerWaiting(sessionId);

  /**
   * THE LEGEND, as a plain derivation over stores this view already
   * subscribes to — no flag, no arming effect, no dismissal.
   *
   * `open AND NOT waiting AND no answer under the cursor AND the bar is
   * visible.` Every one of the old flag's effects was a proxy for this one
   * fact — *is the pane open with nothing in it?* — and reading the fact
   * directly means there is nothing left to arm, disarm or remember:
   *
   * - **A launcher press** opens the pane and hands the body to the wave in
   *   the very same commit (`LauncherPills`'s `onDelivered` calls
   *   `agentStarting` before `setAnswerPaneOpen`) — `open` and `waiting`
   *   become true together, so the legend never appears at the moment of the
   *   press itself. It can only show up later: if the session goes idle again
   *   with nothing having been said (the next bullet), or via the eye opening
   *   an unspoken cell (the bullet after that).
   * - **A silent boot** ends the wait on idle with no answer having arrived;
   *   `waiting` goes false, `answer` is still null, and the legend is exactly
   *   what the empty pane falls through to.
   * - **The eye**, on a cell with no answer and no wait running, opens the
   *   pane straight onto the same empty state.
   * - **An arriving utterance** moves the cursor onto it, so `answer` stops
   *   being null and the legend and the answer trade places by construction —
   *   no effect has to notice the arrival and turn anything off.
   * - **The eye and Alt+Shift+O** close the pane (`toggleAnswer`); a closed
   *   pane fails `open` and the legend is gone with it.
   * - **Hiding the bar** closes the pane above; showing it again reopens
   *   neither the pane nor the legend, because nothing here reopens it.
   * - **It is shown every time**, on every cell, because there is no
   *   per-browser "already taught" preference left to consult.
   */
  const answer = queue ? utteranceUnderCursor(queue) : null;
  const rootRef = useRef<HTMLDivElement>(null);
  const player = useCellPlayer(rootRef, speechBarVisible);
  // Nor behind the player's dock: the controls the legend names are on the row it replaces.
  const docked = player === "dock";
  const legendShown = answerOpen && !waiting && answer === null && speechBarVisible && !docked;

  // The user's own toggle — the eye, or Alt+Shift+O. `byUser`, so a close
  // hides the pane by choice and an open clears that (see `answerPaneState`).
  const toggleAnswer = useCallback(() => {
    setAnswerPaneOpen(sessionId, !getAnswerPaneState(sessionId).open, { byUser: true });
  }, [sessionId]);

  // Alt+Shift+O toggles the FOCUSED cell's pane. EVERY view registers the
  // window listener, whether or not it has a speech row to toggle, because the
  // key must never reach a shell: on a match each one stops it from reaching a
  // terminal. Stopping it does not silence the other views' listeners on the
  // same `window`, so each decides for itself whether it is the target: the
  // cell holding DOM focus if any cell does (its terminal or its pane),
  // otherwise the grid's focused cell. A target whose speech row is hidden has
  // no pane to show, so the key is swallowed and does nothing. An auto-repeat
  // of the held key is ignored, so holding it does not flicker the pane.
  // The terminal area is a target of the surface's session swipe (mobile).
  const swipeAreaRef = useSwipeTargetRef(sessionId, "area");
  usePanelShortcut("KeyO", (e) => {
    if (e.repeat) return;
    const active = document.activeElement;
    const owner = active?.closest("[data-terminal-view]") ?? null;
    if (owner ? owner !== rootRef.current : !focused) return;
    if (!speech || !speechBarVisible) return;
    toggleAnswer();
  });

  // Latest-refs so changing callbacks don't blow away the mount effect.
  // Parent re-renders (e.g. a session opened, killed or renamed anywhere in
  // the tab — the shared session store republishes and every grid re-renders)
  // create new inline lambdas for onExit/onReady; without this the effect would
  // re-run on each one, detaching the xterm DOM node to the hidden root and
  // back — which silently drops keyboard focus every time.
  const onExitRef = useRef(onExit);
  const onReadyRef = useRef(onReady);
  useEffect(() => {
    onExitRef.current = onExit;
  }, [onExit]);
  useEffect(() => {
    onReadyRef.current = onReady;
  }, [onReady]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const inst = acquireTerminal(sessionId);
    instRef.current = inst;
    container.appendChild(inst.holder);
    setWs(inst.ws);

    const rafId = requestAnimationFrame(() => {
      // Follow the bottom on tab re-entry unless the user was scrolling back.
      followBottomAcrossResize(inst.terminal, inst.fit);
    });

    // After a page refresh, the first fit runs before the PTY has
    // streamed its initial replay bytes; xterm writes them into the
    // buffer but the canvas can stay blank until the next fit. Schedule
    // a second fit so that content shows up without the user having to
    // toggle layout manually.
    const settleTimer = setTimeout(() => {
      followBottomAcrossResize(inst.terminal, inst.fit);
    }, 300);

    const resizeObserver = new ResizeObserver(() => inst.fit());
    resizeObserver.observe(container);

    const removeExit = inst.addExitListener(() => onExitRef.current?.());
    // Subscribe to ws replacement so useMobileReconnect sees the new ws
    // identity after reopen(). The instance pushes the new reference to
    // us synchronously from reopen().
    const removeWsChange = inst.onWsChange((next) => setWs(next));

    onReadyRef.current?.({
      sessionId,
      send: inst.send,
      focus: inst.focus,
      getBufferSnapshot: () => {
        const rect = container.getBoundingClientRect();
        return captureBufferSnapshot(inst.terminal, rect.width, 13);
      },
    });

    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(settleTimer);
      resizeObserver.disconnect();
      removeExit?.();
      removeWsChange?.();
      releaseTerminal(sessionId);
      instRef.current = null;
    };
  }, [sessionId]);

  // The row is in the cell's column, so showing or hiding it genuinely changes
  // the terminal's height — and that is the ONLY thing left that does. So the
  // toggle fits deliberately, through `followBottomAcrossResize`, which keeps
  // the viewport where it was; a hide that scrolled the live prompt out of view
  // is the failure this avoids.
  //
  // This is NOT the only fit a toggle produces in a browser. The uncoalesced
  // `new ResizeObserver(() => inst.fit())` above observes the container, sees it
  // change — a hide grows it, a show shrinks it again — and fires a SECOND,
  // bare `fit()` just after this one, bare meaning it does not follow the
  // bottom. That is accepted, on two grounds: this effect runs first, so the
  // bottom is already followed and the viewport is already right by the time
  // the observer's fit lands; and the observer only fires on a deliberate user
  // toggle, never on an utterance, which is the resize this change exists to
  // remove. Coalescing the observer is deliberately out of this change's scope
  // (see the change's design.md and proposal.md).
  //
  // So "exactly once" is what jsdom can observe — it lays nothing out, so no
  // observer ever fires there — and not a guarantee this code makes in a
  // browser. What this code does guarantee is the DELIBERATE fit: one per
  // toggle, before any observer's, and none at all without a toggle.
  //
  // Skipped on mount: the height is reserved before the first fit runs, so
  // there is nothing to respond to. `lastBarVisible` is a ref rather than a
  // dependency so a re-render that did not toggle anything fits nothing.
  const lastBarVisible = useRef(speechBarVisible);
  useEffect(() => {
    if (lastBarVisible.current === speechBarVisible) return;
    lastBarVisible.current = speechBarVisible;
    const inst = instRef.current;
    if (!inst) return;
    followBottomAcrossResize(inst.terminal, inst.fit);
  }, [speechBarVisible]);

  // Read through a ref so a rotation does not re-run the focus effect below.
  const isMobile = useIsMobile();
  const isMobileRef = useRef(isMobile);
  useEffect(() => {
    isMobileRef.current = isMobile;
  }, [isMobile]);

  useEffect(() => {
    const inst = instRef.current;
    if (!focused || !inst) return;
    // Re-fit + focus when becoming visible (e.g., maximize toggle).
    //
    // On a phone only the re-fit: focusing the xterm's helper textarea opens
    // the on-screen keyboard, and a terminal switch must not do that. The
    // keyboard opens on an explicit ask (the shortcut bar's toggle, the
    // handle's `focus`, `focusTerminal`), which do not pass through here.
    //
    // The focus yields to a reply in progress: when the cell was rebuilt while
    // the user was typing in its composer, the rebuilt composer has reclaimed
    // focus and caret by now (see `composerDrafts`), and taking it here would
    // send the rest of the reply to the shell. Only a composer that really
    // holds focus counts — after a maximize or a remount with the user
    // anywhere else, the terminal takes the keyboard as before.
    const rafId = requestAnimationFrame(() => {
      followBottomAcrossResize(inst.terminal, inst.fit);
      if (isMobileRef.current) return;
      if (composerFieldHasFocus(rootRef.current)) return;
      inst.focus();
    });
    return () => cancelAnimationFrame(rafId);
  }, [focused]);

  const getDims = useCallback(() => {
    const inst = instRef.current;
    if (!inst) return { cols: 80, rows: 24 };
    return { cols: inst.terminal.cols, rows: inst.terminal.rows };
  }, []);

  const reopen = useCallback(() => {
    instRef.current?.reopen();
  }, []);

  /**
   * The cell's PTY write, for the bar's launcher pills.
   *
   * Read off `instRef` at call time rather than captured: the instance is
   * created inside the mount effect and swapped by `reopen()`, so a value
   * closed over at render would be null on the first pass and stale after a
   * reconnect. This is the same `inst.send` the view already hands out through
   * `onReady` — one transport, reached two ways.
   */
  const send = useCallback((data: string): boolean => {
    // No instance is no delivery, and the callers of this — the composer and
    // the launcher pills — have to be able to tell. `?? false` rather than a
    // non-null assertion: the window between mount and the effect that creates
    // the instance is real, and a reply written into it went nowhere.
    return instRef.current?.send(data) ?? false;
  }, []);

  // Read off `instRef` at call time, like `send`.
  const focusTerminal = useCallback((): void => {
    instRef.current?.focus();
  }, []);

  const isViewportBlank = useCallback(() => {
    const inst = instRef.current;
    // No instance yet is not evidence of a blank screen — don't ask for a nudge.
    return inst ? viewportLooksBlank(inst.terminal) : false;
  }, []);

  /**
   * The pool's exit flag, reached the same way `isViewportBlank` is: the hook
   * holds a ws, not a session id, so the cell answers "is this session's
   * process over?" on its behalf. A cleanly exited shell has a CLOSED socket
   * and is not broken — nothing to reconnect, see ADR 0017.
   */
  const sessionHasExited = useCallback(() => hasExited(sessionId), [sessionId]);

  useMobileReconnect({
    ws,
    getDims,
    reopen,
    isViewportBlank,
    hasExited: sessionHasExited,
  });

  return (
    // A COLUMN: the speech row first, the terminal area under it — the
    // observed xterm container plus the answer pane overlaying it.
    //
    // `resizeObserver.observe(container)` above watches the inner div only, and
    // `inst.fit()` — which refreshes the terminal AND sends a PTY resize
    // unconditionally — is the thing that must not be provoked by a control
    // appearing. What buys that is no longer absolute positioning but the row
    // being present FROM MOUNT: the container's height is settled before the
    // cell has anything to say, so a first utterance changes no box. The row is
    // still a SIBLING of the container, never a child, so nothing inside the
    // observed box moves when its contents change.
    <div
      ref={rootRef}
      data-terminal-view=""
      className="w-full h-full relative flex flex-col"
      style={docked ? ({ "--dock-overhang": `${DOCK_OVERHANG}px` } as CSSProperties) : undefined}
    >
      {speech && speechBarVisible ? (
        <SpeechControlBar
          sessionId={sessionId}
          speech={speech}
          answerOpen={answerOpen}
          onToggleAnswer={toggleAnswer}
          send={send}
          player={player}
        />
      ) : speech && docked ? (
        <CellDock cellId={sessionId} rowHidden />
      ) : null}
      {/* THE BOOT LEGEND — a SIBLING of the row above and of the terminal area
          below, which is the entire reason it is mounted here rather than
          inside the pane.

          The pane is absolutely positioned inside the terminal-area wrapper
          and cannot draw one pixel outside that box; both controls the legend
          names — the eye and the transport — are in the row ABOVE that box. A
          legend rendered as pane content would have its leader lines clipped at
          the pane's own top edge, which is exactly where the row begins. At
          this level the cell root's `relative` is what the overlay's `inset: 0`
          resolves against, so the row is inside its coordinate space and a
          leader can arrive on a control in it.

          Gated on the bar the same way the pane is, and for a sharper reason
          than the pane's: with the row hidden the two controls the legend
          points at are not on screen at all, so the callouts would name
          nothing and the leaders would end in the cell's own margin. That gate
          is folded into `legendShown` itself now, rather than repeated here. */}
      {speech && legendShown ? <BootLegend sessionId={sessionId} /> : null}
      {/* THE TERMINAL AREA: the column cell the xterm fills, and the pane's
          positioning context.

          The pane overlays the terminal and nothing else — not the row above
          it, not the cell header above that — and the only honest way to say
          "the terminal area" to an absolutely positioned box is to make it a
          box. So the container gets a positioned wrapper, and the pane's
          `top: 0` is the row's bottom edge by construction. It used to be
          `top: 68px` — the floating bar's 6 + 56 + 6 — measured from the CELL,
          which turned into a 12px gap the moment the row joined the flow.

          The wrapper takes the flex sizing the container used to carry, so the
          terminal's height is unchanged; and the pane stays a SIBLING of the
          observed container rather than becoming a child of it, so the
          uncoalesced `ResizeObserver` above still never sees it appear. */}
      <div ref={swipeAreaRef} data-terminal-area="" className="w-full flex-1 min-h-0 relative">
        <div
          ref={containerRef}
          className="w-full h-full"
          style={{
            opacity: focused ? 1 : 0.82,
            transition: "opacity 150ms ease",
            background: "#1a1b26",
          }}
        />
        {/* The bar's visibility outranks the eye: a pane without its bar has no
            eye to close it, so hiding the bar unmounts the pane too. */}
        {speech && speechBarVisible && answerOpen ? (
          <AnswerPane
            sessionId={sessionId}
            speech={speech}
            // The same `send` the row's pills take — one transport to the PTY,
            // reached from the two places the user can type into this cell
            // without touching the terminal.
            send={send}
            focusTerminal={focusTerminal}
          />
        ) : speech ? (
          // The pane offers the slot itself while it is open, at its composer's top.
          <PlayerSlot sourceKey={sessionId} />
        ) : null}
      </div>
    </div>
  );
}

export default TerminalView;
