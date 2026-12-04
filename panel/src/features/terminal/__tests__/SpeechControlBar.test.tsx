/**
 * The cell's speech control bar — layout A of
 * `projects/pavilio/mockups/2026-09-14-speech-control-bar-options.html`: one
 * 56px rail carrying autoplay, previous, play/pause, next, the segmented
 * scrubber and the position.
 *
 * The bar is a ROW IN FLOW above the xterm, reserved from mount — not an
 * overlay. `TerminalView` runs `new ResizeObserver(() => inst.fit())` with no
 * coalescing, and `inst.fit()` unconditionally refreshes the terminal AND sends
 * a PTY resize even when nothing changed — the parked
 * `terminal-resize-discipline` change exists because codex already misbehaves
 * across layout changes. Spending the row's height at MOUNT is what keeps that
 * from firing on an arrival: the observed box is settled before the cell has
 * anything to say. The one remaining trigger is the user's own hide toggle,
 * where a fit is the correct response — asserted against the real `fit` and the
 * real resize frame, never by reading the JSX.
 * `TerminalView.speechRow.test.tsx` carries the rest of that contract; what
 * stays here is the bar's own root element.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSpeech } from "../../speech/__tests__/speech.harness";
import type { CellSpeechState, GridSpeech, SpeechUnit } from "../../speech/types";
import { emptyUtteranceQueue, type UtteranceQueue } from "../../speech/utteranceQueue";
import { READY_PULSE_MS } from "../../speech/useReadyPulseWindow";
import type { Utterance } from "../../speech/types";
import { DEFAULT_SPEECH_VOICE, setProjectVoice } from "../../speech/voices";
import { speechPulse } from "../CellSpeakButton";
import { getAnswerPaneState, setAnswerPaneOpen } from "../answerPaneState";
import { refreshSessions } from "../sessionStore";
import { SpeechControlBar } from "../SpeechControlBar";
import { StubResizeObserver } from "../../../test-utils";

/**
 * A terminal instance stand-in whose `fit()` does exactly what the real one
 * does — refresh plus a PTY resize frame — so a test that asserts "no refit"
 * is asserting on the path that actually hurts.
 */
const term = vi.hoisted(() => {
  const fit = vi.fn();
  const sent: string[] = [];
  return { fit, sent };
});

vi.mock("../terminalInstances", () => {
  const holders = new Map<string, HTMLDivElement>();

  return {
    acquireTerminal: (sessionId: string) => {
      let holder = holders.get(sessionId);
      if (!holder) {
        holder = document.createElement("div");
        holder.setAttribute("data-holder", sessionId);
        holders.set(sessionId, holder);
      }
      const ws = {
        readyState: 1,
        send: (frame: string) => term.sent.push(frame),
      };
      return {
        sessionId,
        terminal: { cols: 80, rows: 24, refresh: () => {} },
        fitAddon: {},
        holder,
        ws,
        send: () => {},
        // Mirrors the real `fit`: a refresh AND a resize frame, unconditionally.
        fit: () => {
          term.fit();
          ws.send(JSON.stringify({ type: "resize", cols: 80, rows: 24 }));
        },
        focus: () => {},
        addExitListener: () => () => {},
        reopen: () => {},
        onWsChange: () => () => {},
      };
    },
    releaseTerminal: () => {},
    // The attention LED's dismiss. Present even where no test here lights
    // one: the arrival rule short-circuits on a session that is not on
    // `attention`, so a factory without this export passes for exactly as long
    // as nobody writes a test that does — and then fails as an UNHANDLED error
    // beside a green result, which is the worst shape a failure can take. See
    // `attentionDismiss.test.tsx`, which is where the rule is actually
    // asserted, and `autoplay.integration.test.tsx`, which has always carried
    // it.
    sendDismiss: () => {},
    // `bufferSnapshot` reads the palette off this at module load.
    THEME: new Proxy({}, { get: () => "#000000" }),
    // The real one fits; keeping that faithful is the point of the mock.
    followBottomAcrossResize: (_terminal: unknown, fit: () => void) => fit(),
  };
});

vi.mock("../useMobileReconnect", () => ({ useMobileReconnect: () => {} }));

/**
 * The synthesis cache the bar peeks into, made writable. A `ready` segment
 * means "this unit's audio is in hand, so clicking it starts with no wait",
 * and the cache is filled from two places the bar cannot see — the host's
 * arrival warm and the player's ladder — so the only honest way to drive that
 * state here is to say what is warm. Everything else in `synth` stays real.
 */
const warm = vi.hoisted(() => new Set<string>());
/**
 * Requested, socket open, audio not here yet — the half of "cached" the peek
 * used to swallow into `ready`. Held apart from {@link warm} so a test can walk
 * a unit across the transition the bar exists to show.
 */
const warming = vi.hoisted(() => new Set<string>());
/**
 * Units in hand in ONE voice: text → the voice they were synthesized in. The
 * real cache keys on voice + text, so these read `ready` only to a peek that
 * names the same voice, and `cold` to any other.
 */
const voiced = vi.hoisted(() => new Map<string, string>());
/** Whoever `subscribeSpeechCache` handed an unsubscribe to. */
const cacheListeners = vi.hoisted(() => new Set<() => void>());

vi.mock("../../speech/synth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../speech/synth")>()),
  // Unchanged meaning — the dedupe question, which an in-flight entry answers
  // yes to. Kept faithful so no test here can accidentally pass while the bar
  // is still reading it for readiness.
  isSpeechSynthesized: (text: string) => warm.has(text) || warming.has(text),
  speechCacheState: (text: string, options: { voice?: string } = {}) =>
    voiced.has(text)
      ? voiced.get(text) === options.voice
        ? "ready"
        : "cold"
      : warm.has(text)
        ? "ready"
        : warming.has(text)
          ? "warming"
          : "cold",
  subscribeSpeechCache: (listener: () => void) => {
    cacheListeners.add(listener);
    return () => {
      cacheListeners.delete(listener);
    };
  },
}));

/**
 * The cache announcing that a peek would now answer differently — what the real
 * one fires on an add, a settle and an eviction. Nothing else in these tests
 * publishes: `subscribeProgress` is inert, which is the whole point.
 */
function cacheChanged(): void {
  for (const listener of [...cacheListeners]) listener();
}

/** One unit's synthesis landing, announced. */
function landSynthesis(text: string): void {
  warming.delete(text);
  warm.add(text);
  cacheChanged();
}

// Imported after the mocks so it picks them up.
const { TerminalView } = await import("../TerminalView");

/** For tests that render the bar and never touch the eye. */
const noop = (): void => {};

/** A live socket: `send` reports delivery, and a stub that returned nothing
 *  would read as a socket that is not OPEN. */
const noSend = (): boolean => true;

const resizeFrames = (): string[] => term.sent.filter((frame) => frame.includes('"resize"'));

const units = (...chars: number[]): SpeechUnit[] =>
  chars.map((count) => {
    const text = "x".repeat(count);

    return { text, chars: count, source: text };
  });

const utterance = (id: string): Utterance => ({
  id,
  sessionId: "cell-a",
  text: "whatever",
  at: 1,
});

const queueWith = (over: Partial<UtteranceQueue> = {}): UtteranceQueue => ({
  ...emptyUtteranceQueue,
  ...over,
});

interface SpeechOverrides {
  state?: CellSpeechState;
  queue?: UtteranceQueue;
  units?: SpeechUnit[];
  progress?: { unitIndex: number; unitTime: number; unitDuration: number | null } | null;
  durations?: ReadonlyMap<number, number>;
  autoplaySessionId?: string | null;
}

/** Shared, because a `useSyncExternalStore` snapshot must be referentially
 *  stable between notifications — a fresh `new Map()` per call is an infinite
 *  render loop, which is exactly what this caught the first time. */
const NO_DURATIONS: ReadonlyMap<number, number> = new Map<number, number>();

function speechWith(over: SpeechOverrides = {}): GridSpeech {
  const durations = over.durations ?? NO_DURATIONS;
  const progress = over.progress ?? null;
  const units_ = over.units ?? [];

  return makeSpeech({
    stateFor: () => over.state ?? "empty",
    queueFor: () => over.queue ?? emptyUtteranceQueue,
    unitsFor: () => units_,
    // Nothing here moves, so the store never notifies: the snapshots below are
    // read once and stay put.
    progressFor: () => progress,
    unitDurationsFor: () => durations,
    speechModeOf: (id: string) => (id === over.autoplaySessionId ? "autoplay" : "off"),
  });
}

/** The rendered width of a segment, as a number of percent. */
function widthOf(sessionId: string, index: number): number {
  const segment = screen.getByTestId(`speech-bar-segment-${sessionId}-${index}`);
  return Number.parseFloat(segment.style.width);
}

/** What a segment says it is: played, playing, ready or cold. */
function segmentAt(sessionId: string, index: number): string | null {
  return screen
    .getByTestId(`speech-bar-segment-${sessionId}-${index}`)
    .getAttribute("data-segment");
}

/** Gives a segment a real box, which jsdom otherwise reports as 0×0. */
function boxFor(element: HTMLElement, left: number, width: number): void {
  element.getBoundingClientRect = () =>
    ({ left, width, right: left + width, top: 0, bottom: 26, height: 26, x: left, y: 0 }) as DOMRect;
}

/** Lets the mount effect's rAF and its 300ms settle timer run. */
async function settleTerminal(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
}

// Walked at test time, exactly as `CellSpeakButton.test.tsx` walks it:
// `src/features/terminal/__tests__` → `src/index.css`. Comments are stripped
// first — the stylesheet documents every rule, and a comment sitting in front
// of one would otherwise be read as part of its selector list.
const css = readFileSync(join(__dirname, "..", "..", "..", "index.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/**
 * The declarations the stylesheet makes for one exact selector, in cascade
 * order. Flat blocks only; `@keyframes` bodies match as their own inner blocks
 * and are simply never selected, because no frame is spelled `.speech-bar`.
 */
function declarationsOf(selector: string): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [, selectorList, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const matches = selectorList.split(",").some((one) => one.trim() === selector);
    if (!matches) continue;
    for (const declaration of body.split(";")) {
      const at = declaration.indexOf(":");
      if (at === -1) continue;
      merged[declaration.slice(0, at).trim()] = declaration.slice(at + 1).trim();
    }
  }
  return merged;
}

beforeEach(() => {
  // Fake clock, still advancing in real time so `waitFor` polls as before;
  // settleTerminal steps it instead of sleeping.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  warm.clear();
  warming.clear();
  voiced.clear();
  cacheListeners.clear();
  term.fit.mockClear();
  term.sent.length = 0;
  StubResizeObserver.observed.length = 0;
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SpeechControlBar", () => {
  it("renders in every cell without interaction", async () => {
    const speech = speechWith();

    render(
      <>
        <TerminalView sessionId="cell-a" speech={speech} />
        <TerminalView sessionId="cell-b" speech={speech} />
      </>,
    );
    await settleTerminal();

    // No click, no hover, no toggle: the bar is on by default, in both cells.
    expect(screen.getByTestId("speech-bar-cell-a")).toBeInTheDocument();
    expect(screen.getByTestId("speech-bar-cell-b")).toBeInTheDocument();
  });

  it("toggling the row refits deliberately once per toggle, from outside the observed box", async () => {
    const speech = speechWith();
    const view = render(<TerminalView sessionId="cell-a" speech={speech} />);
    await settleTerminal();

    term.fit.mockClear();
    term.sent.length = 0;

    // Hiding the row hands its height back to the terminal, so a fit and a
    // SIGWINCH are what SHOULD happen — once, on the user's own deliberate act,
    // never on an arrival. This is the assertion that used to say "no fit at
    // all"; the overlay it defended is gone.
    //
    // The count is the DELIBERATE fit's. In a browser the uncoalesced
    // `ResizeObserver` in `TerminalView` fires a second, bare fit after this
    // one (see the comment on that effect); jsdom lays nothing out, so no
    // observer fires here and only the deliberate fit is countable. Nothing
    // below claims the browser only fits once.
    view.rerender(<TerminalView sessionId="cell-a" speech={speech} speechBarVisible={false} />);
    await settleTerminal();
    expect(screen.queryByTestId("speech-bar-cell-a")).not.toBeInTheDocument();
    expect(term.fit).toHaveBeenCalledTimes(1);
    expect(resizeFrames()).toHaveLength(1);

    // …and bringing it back is the same act in the other direction.
    view.rerender(<TerminalView sessionId="cell-a" speech={speech} speechBarVisible />);
    await settleTerminal();
    expect(screen.getByTestId("speech-bar-cell-a")).toBeInTheDocument();
    expect(term.fit).toHaveBeenCalledTimes(2);
    expect(resizeFrames()).toHaveLength(2);

    // What has NOT changed: the row is a sibling of the observed container, so
    // no fit is ever provoked from inside the box the observer measures.
    const observedContainer = StubResizeObserver.observed[0];
    expect(observedContainer).toBeDefined();
    expect(observedContainer.contains(screen.getByTestId("speech-bar-cell-a"))).toBe(false);
  });

  // -------------------------------------------------------------------------
  // The row's out-of-flow-ness lived in the stylesheet, and jsdom applies no
  // stylesheet: `getComputedStyle` here reports the user-agent value and would
  // pass whatever `.speech-bar` says. So the claim is asserted ON THE RULE —
  // `src/index.css` is read and its declarations parsed, exactly as
  // `CellSpeakButton.test.tsx` asserts the colour channel. This proves what the
  // stylesheet declares, NOT what a browser paints.
  // -------------------------------------------------------------------------
  it("places the row before the terminal container, not over it", () => {
    const declarations = declarationsOf(".speech-bar");

    // The rule has to exist — an empty object would make every assertion below
    // vacuously true.
    expect(Object.keys(declarations).length).toBeGreaterThan(0);
    // Out of the overlay stack: in flow, and in nobody's stacking order.
    expect(declarations.position).not.toBe("absolute");
    expect(declarations["z-index"]).toBeUndefined();
  });

  // The other half of "in flow": the row draws one hairline for its seam, and
  // with the pane open that seam is not there to draw. Same discipline as the
  // test above — the rule is parsed out of `src/index.css`, because
  // `getComputedStyle` in jsdom reports the user-agent value and would pass
  // over a stylesheet that says nothing at all.
  it("drops the row's hairline while the answer pane is open, and keeps it while it is closed", () => {
    const speech = speechWith();
    const view = render(
      <SpeechControlBar
        sessionId="cell-a"
        answerOpen={false}
        onToggleAnswer={noop}
        send={noSend}
        speech={speech}
      />,
    );

    // Closed, the line is the row's seam against the terminal and it stays.
    const base = declarationsOf(".speech-bar");
    expect(base["border-bottom"]).toMatch(/^1px\s+solid\s+\S/);

    // The state the stylesheet keys on rides on the row, and it FLIPS — a
    // constant here would leave the rule below matching nothing, or matching
    // always.
    expect(screen.getByTestId("speech-bar-cell-a")).toHaveAttribute("data-answer-open", "0");
    view.rerender(
      <SpeechControlBar
        sessionId="cell-a"
        answerOpen
        onToggleAnswer={noop}
        send={noSend}
        speech={speech}
      />,
    );
    const bar = screen.getByTestId("speech-bar-cell-a");
    expect(bar).toHaveAttribute("data-answer-open", "1");

    // The open rule exists, and it REACHES this element: a selector aimed at an
    // attribute nobody renders would pass every assertion below on thin air.
    const OPEN = '.speech-bar[data-answer-open="1"]';
    expect(bar.matches(OPEN)).toBe(true);
    const open = declarationsOf(OPEN);
    expect(Object.keys(open).length).toBeGreaterThan(0);

    // The line goes...
    expect(open["border-bottom-color"]).toBe("transparent");

    // ...and nothing else does. The 1px stays in the box, so opening the pane
    // moves no edge and provokes no fit — see the rule's own note.
    expect(open["border-bottom"]).toBeUndefined();
    expect(open["border-bottom-width"]).toBeUndefined();
    expect(open["border-bottom-style"]).toBeUndefined();
    expect(open.border).toBeUndefined();
  });

  it("underline has one equal-width block per unit", () => {
    const speech = speechWith({
      state: "ready",
      queue: queueWith({ current: utterance("u-1") }),
      // Nothing synthesized, nothing playing, no duration known anywhere.
      units: units(100, 300, 100),
      progress: null,
      durations: new Map<number, number>(),
    });

    render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={speech} />);

    expect(screen.getAllByTestId(/^speech-bar-segment-cell-a-/)).toHaveLength(3);
    // Equal blocks from arrival, whatever the units' lengths (100/300/100).
    expect(widthOf("cell-a", 0)).toBeCloseTo(100 / 3, 1);
    expect(widthOf("cell-a", 1)).toBeCloseTo(100 / 3, 1);
    expect(widthOf("cell-a", 2)).toBeCloseTo(100 / 3, 1);
    // And none of them claims to be in hand.
    expect(screen.getByTestId("speech-bar-segment-cell-a-0")).toHaveAttribute(
      "data-segment",
      "cold",
    );
  });

  it("underline blocks stay equal once durations are known", () => {
    const speech = speechWith({
      state: "speaking",
      queue: queueWith({ current: utterance("u-1") }),
      // Unequal measured durations; the blocks must not follow them.
      units: units(200, 200),
      progress: { unitIndex: 1, unitTime: 1, unitDuration: 3 },
      durations: new Map([
        [0, 1],
        [1, 3],
      ]),
    });

    render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={speech} />);

    expect(widthOf("cell-a", 0)).toBeCloseTo(50, 1);
    expect(widthOf("cell-a", 1)).toBeCloseTo(50, 1);
  });

  it("a unit in the synthesis cache is drawn ready, not cold", () => {
    const all = units(200, 240, 280);
    // Only the middle unit is warm. Nothing has played, so `ready` can only
    // come from the cache — which is the entire reason `isSpeechSynthesized`
    // exists: "clicking this segment starts with no wait".
    warm.add(all[1].text);

    const speech = speechWith({
      state: "ready",
      queue: queueWith({ current: utterance("u-1") }),
      units: all,
      progress: null,
      durations: new Map<number, number>(),
    });

    render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={speech} />);

    expect(segmentAt("cell-a", 0)).toBe("cold");
    expect(segmentAt("cell-a", 1)).toBe("ready");
    expect(segmentAt("cell-a", 2)).toBe("cold");
  });

  it("a unit that has been heard stays played even while it is still warm", () => {
    const all = units(200, 240);
    // Warm AND measured. The run is over, so nothing is playing — the segment
    // must report the stronger fact, which is that it was spoken.
    warm.add(all[0].text);

    const speech = speechWith({
      state: "heard",
      queue: queueWith({ current: utterance("u-1") }),
      units: all,
      progress: null,
      durations: new Map([[0, 3]]),
    });

    render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={speech} />);

    expect(segmentAt("cell-a", 0)).toBe("played");
    expect(segmentAt("cell-a", 1)).toBe("cold");
  });

  /**
   * The ladder, made watchable.
   *
   * `isSpeechSynthesized` answers "is there an entry under this key", and the
   * cache stores the in-flight promise — so it says yes the moment the socket
   * opens. `cascadeWarm` opens three slots in one tick, which made three
   * segments flip to `ready` together and the ladder read as a single step.
   * The states were not wrong about what they measured; they measured the
   * wrong thing.
   */
  describe("warming", () => {
    const barFor = (all: SpeechUnit[], over: SpeechOverrides = {}): GridSpeech =>
      speechWith({
        state: "ready",
        queue: queueWith({ current: utterance("u-1") }),
        units: all,
        progress: null,
        durations: new Map<number, number>(),
        ...over,
      });

    it("a unit whose synthesis is in flight is drawn warming", () => {
      const all = units(200, 240, 280);
      warming.add(all[1].text); // requested, socket open, no audio yet
      warm.add(all[2].text); // landed

      render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor(all)} />);

      expect(segmentAt("cell-a", 0)).toBe("cold");
      expect(segmentAt("cell-a", 1)).toBe("warming");
      expect(segmentAt("cell-a", 2)).toBe("ready");
    });

    it("the bar reads cache state in the session's project voice", async () => {
      const EMMA = "en-US-EmmaMultilingualNeural";
      setProjectVoice("p", EMMA);
      // The session list, loaded through the store's own fetch — which is where
      // `voiceForSession` places the cell in its project.
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({
          ok: true,
          status: 200,
          json: async () => [
            { id: "cell-p", name: "cell-p", project: "p", cwd: "/srv/git/p", pid: 1, createdAt: "" },
          ],
        })),
      );
      try {
        await refreshSessions();
      } finally {
        vi.unstubAllGlobals();
      }
      const all = units(200, 240);
      voiced.set(all[0].text, EMMA); // the host warmed it in the project's voice
      voiced.set(all[1].text, DEFAULT_SPEECH_VOICE); // a default-voice entry: not this cell's

      render(<SpeechControlBar sessionId="cell-p" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor(all)} />);

      expect(segmentAt("cell-p", 0)).toBe("ready");
      expect(segmentAt("cell-p", 1)).toBe("cold");
    });

    it("the bar redraws its cache state when the project's voice changes", async () => {
      const EMMA = "en-US-EmmaMultilingualNeural";
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({
          ok: true,
          status: 200,
          json: async () => [
            { id: "cell-p", name: "cell-p", project: "p", cwd: "/srv/git/p", pid: 1, createdAt: "" },
          ],
        })),
      );
      try {
        await refreshSessions();
      } finally {
        vi.unstubAllGlobals();
      }
      const all = units(200);
      voiced.set(all[0].text, EMMA); // warmed in Emma, which the project does not use yet

      render(<SpeechControlBar sessionId="cell-p" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor(all)} />);
      expect(segmentAt("cell-p", 0)).toBe("cold");

      // The override lands while the bar is mounted — from the Overview, or
      // another tab. Nothing else re-renders the bar, so it must subscribe.
      act(() => setProjectVoice("p", EMMA));

      expect(segmentAt("cell-p", 0)).toBe("ready");
    });

    it("a warming segment settles to ready with no progress tick", () => {
      const all = units(200, 240);
      warming.add(all[0].text);

      render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor(all)} />);
      expect(segmentAt("cell-a", 0)).toBe("warming");

      // The audio lands while the run is paused or stalled. `subscribeProgress`
      // publishes nothing in either state — and `cascadeWarm` keeps warming
      // through a pause, because a pause does not clear `run.active` — so the
      // cache's own notification is the only thing that can move this segment.
      act(() => landSynthesis(all[0].text));

      expect(segmentAt("cell-a", 0)).toBe("ready");
    });

    it("the cascade's window warms together and settles one at a time", () => {
      // Distinct lengths, so distinct texts: the cache is keyed by text, and
      // four identical units would be one entry with one state.
      const all = units(200, 210, 220, 230);
      // Three of the cascade's requests in flight in the same tick.
      for (const unit of all.slice(0, 3)) warming.add(unit.text);

      render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor(all)} />);

      const row = () => all.map((_unit, index) => segmentAt("cell-a", index));
      expect(row()).toEqual(["warming", "warming", "warming", "cold"]);

      // One landing is one step of the ladder, not the whole staircase.
      act(() => landSynthesis(all[0].text));
      expect(row()).toEqual(["ready", "warming", "warming", "cold"]);

      act(() => landSynthesis(all[1].text));
      expect(row()).toEqual(["ready", "ready", "warming", "cold"]);
    });

    it("played still wins over warming", () => {
      const all = units(200, 240);
      // Measured — so it has been through the element — and warming again,
      // which a re-prepare or a neighbouring voice can do. Spoken is the
      // stronger fact.
      warming.add(all[0].text);

      render(
        <SpeechControlBar
          sessionId="cell-a"
          answerOpen={false}
          onToggleAnswer={noop}
          send={noSend}
          speech={barFor(all, { state: "heard", durations: new Map([[0, 3]]) })}
        />,
      );

      expect(segmentAt("cell-a", 0)).toBe("played");
      expect(segmentAt("cell-a", 1)).toBe("cold");
    });

    it("the playing segment still wins over warming", () => {
      const all = units(200, 240, 280);
      // Everything in flight at once, including the unit in the element.
      for (const unit of all) warming.add(unit.text);

      render(
        <SpeechControlBar
          sessionId="cell-a"
          answerOpen={false}
          onToggleAnswer={noop}
          send={noSend}
          speech={barFor(all, {
            state: "speaking",
            progress: { unitIndex: 1, unitTime: 1, unitDuration: 3 },
          })}
        />,
      );

      expect(segmentAt("cell-a", 0)).toBe("played");
      expect(segmentAt("cell-a", 1)).toBe("playing");
      expect(segmentAt("cell-a", 2)).toBe("warming");
    });

    it("a cell with no utterance is still empty and still inert while warming", () => {
      // Nothing to warm, nothing to draw: a cache notification for some other
      // cell must not conjure a scrubber here.
      const speech = speechWith({ state: "empty", queue: emptyUtteranceQueue, units: [] });

      render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={speech} />);
      act(() => cacheChanged());

      expect(screen.queryAllByTestId(/^speech-bar-segment-cell-a-/)).toHaveLength(0);
      // Nor a live transport. The strip is on the row from mount now — the eye
      // beside it has a pane to open before the first answer — but a cell with
      // nothing under the cursor has nothing for the cache notification to
      // wake, so the play control stays disabled and the launchers stay put.
      expect(screen.getByTestId("speech-bar-playpause-cell-a")).toBeDisabled();
      expect(screen.getByTestId("speech-bar-launchers-cell-a")).toBeInTheDocument();
    });
  });

  /**
   * The scrubber is a POINTER affordance, and it says so.
   *
   * It used to carry `role="button"` with `tabIndex={-1}` and a keyboard
   * handler nowhere — a role WAI-ARIA defines as focusable and Enter/Space
   * operable, on an element that was neither. That advertises an action to a
   * screen reader and then does not expose it, which is worse than not
   * advertising it: the announcement is the promise.
   *
   * Making the segments genuinely operable was the other honest option and was
   * rejected on the grid. An answer of fifteen units would put fifteen tab
   * stops inside ONE cell's bar, in a panel that tiles many cells — crossing
   * the grid by keyboard would mean tabbing through every unit of every answer
   * on screen. The function is not lost by dropping the role: `previous` /
   * `next` are real buttons with accessible names, and `Ctrl+Shift+←/→` walks
   * the queue from anywhere (`features/speech/useSpeechKeys`). What the
   * segments add over those is per-unit jumping and a drag-seek, both of which
   * are pointer gestures refining a function the keyboard already reaches.
   *
   * So: no role, no tab stop, and the graphic is hidden from assistive tech
   * rather than announced as a row of phantom buttons. The position readout
   * next to it — "3/7" — stays visible to a screen reader, which is the part
   * that carries information rather than affordance.
   */
  describe("the scrubber is a pointer affordance, not a row of buttons", () => {
    const barWithUnits = () =>
      speechWith({
        state: "ready",
        queue: queueWith({ current: utterance("u-1") }),
        units: units(200, 200, 200),
        progress: null,
        durations: new Map<number, number>(),
      });

    it("no segment claims a role it does not implement", () => {
      render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barWithUnits()} />);

      for (const segment of screen.getAllByTestId(/^speech-bar-segment-cell-a-/)) {
        expect(segment).not.toHaveAttribute("role");
        // Not even -1: a non-interactive graphic has no business in the focus
        // order, programmatic or otherwise.
        expect(segment).not.toHaveAttribute("tabindex");
        expect(segment).not.toHaveAttribute("aria-label");
      }
    });

    it("the segments are not announced at all", () => {
      render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barWithUnits()} />);

      expect(screen.getByTestId("speech-bar-scrubber-cell-a")).toHaveAttribute(
        "aria-hidden",
        "true",
      );
      // Fifteen units would otherwise be fifteen announcements per cell.
      expect(screen.queryAllByRole("button", { name: /^Unit \d/ })).toHaveLength(0);
    });

    it("the transport the scrubber refines is still reachable by keyboard", () => {
      // The trade-off's other half: dropping the role is only honest because
      // the function has a keyboard route. These are real buttons with names,
      // and `useSpeechKeys` binds Ctrl+Shift+←/→ to the same two handlers.
      const speech = speechWith({
        state: "ready",
        queue: queueWith({ previous: [utterance("u-0")], current: utterance("u-1") }),
        units: units(200, 200, 200),
      });

      render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={speech} />);

      const previous = screen.getByRole("button", { name: "Previous answer" });
      const next = screen.getByRole("button", { name: "Next answer" });
      expect(previous).not.toBeDisabled();
      expect(previous.tabIndex).toBe(0);
      expect(next.tabIndex).toBe(0);

      fireEvent.click(previous);
      expect(speech.onPrevious).toHaveBeenCalledWith("cell-a");
    });

    /**
     * The eye: the button that opens the answer pane, standing where the
     * `n/N` readout used to. Its accessible name carries the position, so a
     * screen reader is still told "unit 2 of 3" — from a control it can
     * press, instead of a span it could only hear.
     */
    describe("the eye", () => {
      const speaking = (answerOpen: boolean, onToggleAnswer = noop, progress = true) =>
        render(
          <SpeechControlBar
            sessionId="cell-a"
            answerOpen={answerOpen}
            onToggleAnswer={onToggleAnswer}
            send={noSend}
            speech={speechWith({
              state: "speaking",
              queue: queueWith({ current: utterance("u-1") }),
              units: units(200, 200, 200, 200, 200),
              progress: progress ? { unitIndex: 1, unitTime: 1, unitDuration: 3 } : null,
            })}
          />,
        );

      it("the eye replaces the position readout", () => {
        speaking(false);

        const eye = screen.getByTestId("speech-bar-eye-cell-a");
        expect(eye.tagName).toBe("BUTTON");
        expect(eye).toHaveAttribute("type", "button");
        expect(screen.queryByTestId("speech-bar-position-cell-a")).toBeNull();
        // Announced, unlike the scrubber beside it.
        expect(eye.closest("[aria-hidden='true']")).toBeNull();
      });

      it("the eye's name is stable and carries the position", () => {
        // WAI-ARIA toggle button: the name never changes, `aria-pressed` does.
        // A name that said "Show" or "Hide" on top of it would announce the
        // state twice.
        const closed = speaking(false);
        const shut = screen.getByRole("button", { name: "Answer, unit 2 of 5" });
        expect(shut).toHaveAttribute("title", "Answer, unit 2 of 5");
        expect(shut).toHaveAttribute("aria-pressed", "false");
        closed.unmount();

        const open = speaking(true);
        expect(screen.getByRole("button", { name: "Answer, unit 2 of 5" })).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        open.unmount();

        // No run yet: the position is the first unit, as the readout said.
        speaking(false, noop, false);
        expect(screen.getByRole("button", { name: "Answer, unit 1 of 5" })).toBeInTheDocument();
      });

      it("the eye reports its pressed state", () => {
        const closed = speaking(false);
        const shut = screen.getByTestId("speech-bar-eye-cell-a");
        expect(shut).toHaveAttribute("aria-pressed", "false");
        expect(shut).toHaveAttribute("data-open", "0");
        closed.unmount();

        speaking(true);
        const eye = screen.getByTestId("speech-bar-eye-cell-a");
        expect(eye).toHaveAttribute("aria-pressed", "true");
        expect(eye).toHaveAttribute("data-open", "1");
      });

      it("clicking the eye toggles and does not reach the cell", () => {
        const onToggleAnswer = vi.fn();
        const cellClick = vi.fn();

        // The cell is the bar's parent; a click that escaped the bar root
        // would focus the terminal under it.
        render(
          <div onClick={cellClick}>
            <SpeechControlBar
              sessionId="cell-a"
              answerOpen={false}
              onToggleAnswer={onToggleAnswer}
              send={noSend}
              // `ready`, not the default `empty`: the row carries the
              // launchers before a cell has spoken, and the eye is part of
              // the transport that replaces them.
              speech={speechWith({
                state: "ready",
                queue: queueWith({ current: utterance("u-1") }),
                units: units(200, 200, 200),
              })}
            />
          </div>,
        );

        fireEvent.click(screen.getByTestId("speech-bar-eye-cell-a"));

        expect(onToggleAnswer).toHaveBeenCalledTimes(1);
        expect(cellClick).not.toHaveBeenCalled();
      });
    });
  });

  /**
   * The pulse, repeated — and capped.
   *
   * The bar's play button pulses on `data-pulse="1"` — set for `ready`, the
   * one state that is asking for something, by `speechPulse`. The header speak
   * control used to carry the same answer; it now exists only while the cell
   * speaks (and always pulses then), so the bar is the one place a ready answer
   * is announced, and the derivation is asserted against the function itself.
   *
   * The bar's pulse stands still after ten seconds. It is a large control lying
   * over the terminal, so a pulse there that never stops reads as a nag over
   * the work. So the derivation below is asserted INSIDE the window, and the
   * cap is asserted past it.
   */
  describe("the pulse", () => {
    const ALL_STATES: CellSpeechState[] = [
      "empty",
      "preparing",
      "ready",
      "speaking",
      "stalled",
      "paused",
      "heard",
    ];

    /** `id` is what the window is anchored to: a new one is a new answer. */
    const barFor = (state: CellSpeechState, id = "u-1"): GridSpeech =>
      speechWith({
        state,
        queue: queueWith({ current: utterance(id) }),
        units: units(200, 240),
      });

    const pulseOf = (testId: string): string | null =>
      screen.getByTestId(testId).getAttribute("data-pulse");

    // The cap is a timer, so every case here owns the clock.
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("the play button pulses when an unheard utterance becomes ready", () => {
      render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor("ready")} />);

      expect(pulseOf("speech-bar-playpause-cell-a")).toBe("1");
    });

    it("the play button stops pulsing after ten seconds", () => {
      render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor("ready")} />);

      act(() => {
        vi.advanceTimersByTime(READY_PULSE_MS);
      });

      // Nothing was answered by the ten seconds passing — the derivation still
      // says `ready` is asking — but the bar's copy has gone quiet.
      expect(speechPulse("ready")).toBe("1");
      expect(pulseOf("speech-bar-playpause-cell-a")).toBe("0");
    });

    it("a newer utterance restarts the play button's pulse", () => {
      const view = render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor("ready", "u-1")} />);

      act(() => {
        vi.advanceTimersByTime(READY_PULSE_MS);
      });
      expect(pulseOf("speech-bar-playpause-cell-a")).toBe("0");

      // A second answer takes the cursor: a new arrival, and every arrival gets
      // its own ten seconds.
      view.rerender(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor("ready", "u-2")} />);
      expect(pulseOf("speech-bar-playpause-cell-a")).toBe("1");

      act(() => {
        vi.advanceTimersByTime(READY_PULSE_MS);
      });
      expect(pulseOf("speech-bar-playpause-cell-a")).toBe("0");
    });

    it("speaking and heard never pulse, however long it has been", () => {
      const view = render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor("speaking")} />);
      expect(pulseOf("speech-bar-playpause-cell-a")).toBe("0");

      // The window is open — the bar mounted a moment ago — and it still does
      // not pulse, because the state is not asking for anything.
      act(() => {
        vi.advanceTimersByTime(READY_PULSE_MS * 3);
      });
      expect(pulseOf("speech-bar-playpause-cell-a")).toBe("0");

      // …and once it has been listened to all the way through.
      view.rerender(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor("heard")} />);
      expect(pulseOf("speech-bar-playpause-cell-a")).toBe("0");

      act(() => {
        vi.advanceTimersByTime(READY_PULSE_MS);
      });
      expect(pulseOf("speech-bar-playpause-cell-a")).toBe("0");
    });

    it("the play button follows the shared derivation for the first ten seconds", () => {
      // The criterion is not "it pulses on ready" — it is that, inside the
      // window, the bar computes no rule of its own. Checking every state is
      // how a second rule, computed in the bar, would be caught the first time
      // the two drifted. Past the window they part on purpose, and the case
      // above pins that.
      for (const state of ALL_STATES) {
        const view = render(
          <SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor(state)} />,
        );

        // The button is rendered in every state — disabled, not absent — so
        // the loop has no case to skip: `empty` is asked the same question as
        // the rest.
        expect(pulseOf("speech-bar-playpause-cell-a")).toBe(speechPulse(state));

        // Still the derivation a millisecond before the cap.
        act(() => {
          vi.advanceTimersByTime(READY_PULSE_MS - 1);
        });
        expect(pulseOf("speech-bar-playpause-cell-a")).toBe(speechPulse(state));

        view.unmount();
      }
    });
  });

  it("tapping an underline block does nothing", () => {
    const speech = speechWith({
      state: "speaking",
      queue: queueWith({ current: utterance("u-1") }),
      units: units(200, 200, 200),
      progress: { unitIndex: 1, unitTime: 0.5, unitDuration: 4 },
      durations: new Map([[1, 4]]),
    });

    render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={speech} />);

    // Other blocks and the playing one alike: no jump, and no seek by press or drag.
    for (const index of [0, 1, 2]) {
      const block = screen.getByTestId(`speech-bar-segment-cell-a-${index}`);
      boxFor(block, 100, 200);
      fireEvent.click(block);
      fireEvent.mouseDown(block, { clientX: 150 });
      fireEvent.mouseMove(document, { clientX: 200 });
      fireEvent.mouseUp(document, { clientX: 200 });
    }

    expect(speech.onJumpToUnit).not.toHaveBeenCalled();
    expect(speech.onPause).not.toHaveBeenCalled();
    expect(speech.onResume).not.toHaveBeenCalled();
    expect(speech.onSpeak).not.toHaveBeenCalled();
    // Not clickable to the eye either.
    expect(declarationsOf(".speech-bar-seg").cursor).toBeUndefined();
  });

  it("underline blocks carry the five segment states", () => {
    // Distinct lengths: the stub cache keys on the unit's text.
    const all = units(100, 120, 140, 160, 180);
    warm.add(all[1].text); // ready
    warming.add(all[2].text); // warming
    const speech = speechWith({
      state: "speaking",
      queue: queueWith({ current: utterance("u-1") }),
      units: all,
      progress: { unitIndex: 0, unitTime: 0, unitDuration: 4 },
      // Unit 4 was in the element this run: played. Unit 3 is cold.
      durations: new Map([[4, 2]]),
    });

    render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={speech} />);

    expect([0, 1, 2, 3, 4].map((index) => segmentAt("cell-a", index))).toEqual([
      "playing",
      "ready",
      "warming",
      "cold",
      "played",
    ]);
    // Each state paints the colour the mockup specifies: played/ready soft
    // green, playing full green, warming red, cold dark.
    const colourOf = (state: string): string => {
      const rule = declarationsOf(`.speech-bar-seg[data-segment="${state}"]`);
      return (rule.background ?? rule["background-color"] ?? "").replace(/\s+/g, " ");
    };
    const full = colourOf("playing");
    expect(full).toBe("var(--speech-seg)");
    expect(colourOf("warming")).toBe("var(--red)");
    expect(colourOf("cold")).toBe("#0b0b0d");
    for (const soft of [colourOf("ready"), colourOf("played")]) {
      expect(soft).toMatch(/^color-mix\(.*var\(--speech-seg\).*\)$/);
      expect(soft).not.toBe(full);
    }
    // Soft is a partial mix, not the full colour in disguise.
    expect(colourOf("ready")).toMatch(/var\(--speech-seg\) (?:[1-9]|[1-8]\d|9[0-4])(?:\.\d+)?%/);
    expect(colourOf("played")).toBe(colourOf("ready"));
  });

  it("a fully buffered underline has no gaps between blocks", () => {
    const all = units(200, 200, 200);
    for (const unit of all) warm.add(unit.text);
    const speech = speechWith({
      state: "ready",
      queue: queueWith({ current: utterance("u-1") }),
      units: all,
      progress: null,
      durations: new Map<number, number>(),
    });

    render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={speech} />);

    // Blocks tile the strip exactly...
    const total = [0, 1, 2].reduce((sum, index) => sum + widthOf("cell-a", index), 0);
    expect(total).toBeCloseTo(100, 1);
    // ...and the stylesheet puts nothing between them: no gap, no padding,
    // no radius or outline that would cut the line into dashes. A 4px line.
    const strip = declarationsOf(".speech-bar-scrub");
    expect(strip.gap ?? "0").toMatch(/^0(px)?$/);
    expect(strip.padding ?? "0").toMatch(/^0(px)?( 0(px)?)*$/);
    expect(strip.height).toBe("4px");
    const block = declarationsOf(".speech-bar-seg");
    expect(block["border-radius"] ?? "0").toMatch(/^0(px)?$/);
    expect(block["box-shadow"]).toBeUndefined();
    expect(block.margin).toBeUndefined();
    for (const state of ["ready", "played"]) {
      expect(declarationsOf(`.speech-bar-seg[data-segment="${state}"]`)["box-shadow"]).toBeUndefined();
    }
  });

  it("a cell with no utterance carries the transport, disabled", () => {
    // Twice reversed, and the second reversal is the one that stands.
    //
    // First the transport was rendered with every control disabled; then it
    // was hidden outright, on the grounds that a rail of dead buttons is not a
    // control surface and the launchers were a better use of the width. That
    // second version hid the EYE along with it — and the eye then acquired a
    // pane to open, because a launcher press opens the answer pane on a
    // waiting wave. Hiding it left a pane that Escape could close and nothing
    // could reopen until the cell finally spoke.
    //
    // So the strip is back, and the honest split is: the eye is live, and the
    // transport says *not yet* by being disabled rather than *never* by being
    // absent. `SpeechControlBar.alwaysTransport.test.tsx` carries the whole
    // contract, the pills' half included; what stays here is that an empty
    // cell's rail is present and inert.
    const speech = speechWith({ state: "empty", queue: emptyUtteranceQueue, units: [] });

    render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={speech} />);

    expect(screen.getByTestId("speech-bar-playpause-cell-a")).toBeDisabled();
    expect(screen.getByTestId("speech-bar-previous-cell-a")).toBeDisabled();
    expect(screen.getByTestId("speech-bar-next-cell-a")).toBeDisabled();
    // The scrubber is there and empty — it yields its share of the rail rather
    // than holding a blank strip open, which is what makes room for the pills.
    expect(screen.getByTestId("speech-bar-scrubber-cell-a")).toHaveAttribute("data-empty", "1");
    expect(screen.queryAllByTestId(/^speech-bar-segment-cell-a-/)).toHaveLength(0);
    // The eye IS live, and its name is a sentence rather than "unit 1 of 0".
    expect(screen.getByTestId("speech-bar-eye-cell-a")).not.toBeDisabled();
    expect(screen.getByTestId("speech-bar-eye-cell-a")).toHaveAttribute(
      "aria-label",
      "Answer, nothing spoken yet",
    );
    // The arm switch is unchanged — arming ahead of the first answer is why
    // the row was reachable before it even when nothing else here was.
    expect(screen.getByTestId("speech-bar-autoplay-cell-a")).toBeInTheDocument();
  });
  /**
   * The transport's two ends, read off the shape the history now has.
   *
   * History used to be a single slot, so "is there an answer behind the
   * cursor" was two questions bolted together: is the slot full, and has the
   * cursor not already been spent on it. With a list there is only one
   * question — does the cursor still have a step left to take — and the bar
   * has to ask it exactly the way the reducer answers it. Ask it any other way
   * and the rail either offers a press that does nothing or refuses one that
   * would have worked, and neither is visible to a type checker: `previous` is
   * an array now, so the old `!== null` half is true forever.
   */
  describe("the transport walks the whole history", () => {
    /** Three superseded answers, newest first, behind whatever is current. */
    const history = (): Utterance[] => [utterance("u-3"), utterance("u-2"), utterance("u-1")];

    const barAt = (cursor: number, pending: Utterance[] = []) =>
      speechWith({
        state: "ready",
        queue: queueWith({ previous: history(), current: utterance("u-4"), pending, cursor }),
        units: units(200, 200),
      });

    const railAt = (cursor: number, pending: Utterance[] = []) => {
      const view = render(
        <SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barAt(cursor, pending)} />,
      );
      const rail = {
        previous: screen.getByTestId("speech-bar-previous-cell-a") as HTMLButtonElement,
        next: screen.getByTestId("speech-bar-next-cell-a") as HTMLButtonElement,
        unmount: view.unmount,
      };
      return rail;
    };

    it("offers a previous answer from anywhere but the newest", () => {
      // On `current`, three answers behind it: the ordinary case, and the one
      // the old expression got right.
      const newest = railAt(0);
      expect(newest.previous).not.toBeDisabled();
      newest.unmount();

      // One step back, and two: the old `cursor === "current"` half refused
      // both of these outright, because a one-step history had nowhere left to
      // go. A five-deep one does, and the rail has to say so.
      for (const cursor of [1, 2]) {
        const stepped = railAt(cursor);
        expect(stepped.previous).not.toBeDisabled();
        stepped.unmount();
      }

      // The oldest answer the history holds. There is nothing behind it, the
      // reducer's `previous` arm is a no-op here, and the button agrees.
      const oldest = railAt(3);
      expect(oldest.previous).toBeDisabled();
      oldest.unmount();

      // And a cell with no history at all: the array is non-null and empty,
      // which is exactly what the careless port reads as "yes".
      const alone = render(
        <SpeechControlBar
          sessionId="cell-a"
          answerOpen={false}
          onToggleAnswer={noop}
          send={noSend}
          speech={speechWith({ state: "ready", queue: queueWith({ current: utterance("u-1") }), units: units(200, 200) })}
        />,
      );
      expect(screen.getByTestId("speech-bar-previous-cell-a")).toBeDisabled();
      alone.unmount();
    });

    it("offers next from anywhere in the history, and from current only with something waiting", () => {
      // Anywhere in the history, next means "come back", and there is always
      // somewhere to come back to.
      for (const cursor of [1, 2, 3]) {
        const stepped = railAt(cursor);
        expect(stepped.next).not.toBeDisabled();
        stepped.unmount();
      }

      // On `current` with nothing waiting there is no forward step at all.
      const newest = railAt(0);
      expect(newest.next).toBeDisabled();
      newest.unmount();

      // With an answer waiting behind it, there is.
      const waiting = railAt(0, [utterance("u-5")]);
      expect(waiting.next).not.toBeDisabled();
      waiting.unmount();
    });
  });

  // Pressing play means the user wants to READ the answers, so a press that
  // starts or resumes playback opens the answer pane through the same store
  // the eye writes. A press that pauses touches nothing.
  describe("play opens the answer pane", () => {
    const barIn = (state: CellSpeechState): GridSpeech =>
      speechWith({
        state,
        queue: queueWith({ current: utterance("u-1") }),
        units: units(200, 240),
      });

    const press = (state: CellSpeechState) => {
      render(
        <SpeechControlBar
          sessionId="cell-a"
          answerOpen={false}
          onToggleAnswer={noop}
          send={noSend}
          speech={barIn(state)}
        />,
      );
      fireEvent.click(screen.getByTestId("speech-bar-playpause-cell-a"));
    };

    afterEach(() => {
      setAnswerPaneOpen("cell-a", false);
    });

    it("opens a hidden pane when play starts an idle cell", () => {
      setAnswerPaneOpen("cell-a", false, { byUser: true });
      press("ready");
      expect(getAnswerPaneState("cell-a")).toEqual({ open: true, hiddenByChoice: false });
    });

    it("opens a hidden pane when play resumes a paused cell", () => {
      setAnswerPaneOpen("cell-a", false);
      press("paused");
      expect(getAnswerPaneState("cell-a").open).toBe(true);
    });

    it("does not open the pane when the press pauses", () => {
      setAnswerPaneOpen("cell-a", false);
      press("speaking");
      expect(getAnswerPaneState("cell-a").open).toBe(false);
    });

    it("leaves an already open pane open (no toggle)", () => {
      setAnswerPaneOpen("cell-a", true);
      press("ready");
      expect(getAnswerPaneState("cell-a").open).toBe(true);
      // A pause press on an open pane does not close it either.
      fireEvent.click(screen.getByTestId("speech-bar-playpause-cell-a"));
      expect(getAnswerPaneState("cell-a").open).toBe(true);
    });
  });

  // Stepping back means the user wants to READ an earlier answer, so the bar's
  // Previous button shows a hidden pane the way play does. Only the button:
  // the host's step (and the chord, swipe and media keys that share it) is
  // untouched, and Next leaves the pane alone.
  describe("previous shows the answer pane", () => {
    /** One answer behind `current` and one waiting, so Previous and Next are both live. */
    const steppable = (): GridSpeech =>
      speechWith({
        state: "ready",
        queue: queueWith({
          previous: [utterance("u-1")],
          current: utterance("u-2"),
          pending: [utterance("u-3")],
        }),
        units: units(200, 240),
      });

    const mount = (speech: GridSpeech) =>
      render(
        <SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={speech} />,
      );

    afterEach(() => {
      setAnswerPaneOpen("cell-a", false);
    });

    it("Previous opens a pane hidden by choice and still steps back", () => {
      setAnswerPaneOpen("cell-a", false, { byUser: true });
      const speech = steppable();
      mount(speech);
      fireEvent.click(screen.getByTestId("speech-bar-previous-cell-a"));
      expect(getAnswerPaneState("cell-a")).toEqual({ open: true, hiddenByChoice: false });
      expect(speech.onPrevious).toHaveBeenCalledTimes(1);
      expect(speech.onPrevious).toHaveBeenCalledWith("cell-a");
    });

    it("Previous keeps an open pane open", () => {
      setAnswerPaneOpen("cell-a", true);
      const speech = steppable();
      mount(speech);
      fireEvent.click(screen.getByTestId("speech-bar-previous-cell-a"));
      expect(getAnswerPaneState("cell-a").open).toBe(true);
      expect(speech.onPrevious).toHaveBeenCalledWith("cell-a");
    });

    it("Next leaves a hidden pane hidden", () => {
      setAnswerPaneOpen("cell-a", false, { byUser: true });
      const speech = steppable();
      mount(speech);
      fireEvent.click(screen.getByTestId("speech-bar-next-cell-a"));
      expect(speech.onNext).toHaveBeenCalledWith("cell-a");
      expect(getAnswerPaneState("cell-a")).toEqual({ open: false, hiddenByChoice: true });
    });

    it("a disabled Previous opens nothing", () => {
      setAnswerPaneOpen("cell-a", false, { byUser: true });
      // No history: the button is disabled, so a click never reaches the handler.
      const speech = speechWith({
        state: "ready",
        queue: queueWith({ current: utterance("u-1") }),
        units: units(200, 240),
      });
      mount(speech);
      const previous = screen.getByTestId("speech-bar-previous-cell-a");
      expect(previous).toBeDisabled();
      fireEvent.click(previous);
      expect(speech.onPrevious).not.toHaveBeenCalled();
      expect(getAnswerPaneState("cell-a")).toEqual({ open: false, hiddenByChoice: true });
    });
  });
});
