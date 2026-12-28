/**
 * The pane's waiting state: what the body shows between the moment a draft is
 * sent and the moment the reply — or the silence that stands for one — comes
 * back.
 *
 * Everything is asserted through `AnswerPane` and, where the criterion is about
 * the transport, through a `SpeechControlBar` mounted beside it: the two are
 * siblings in `TerminalView`'s speech surface, the press happens on the bar and
 * the consequence shows in the pane, so a harness holding only one of them
 * could not see the criterion at all.
 *
 * ## Why the speech host is a proxy
 *
 * "Entering the waiting state touches nothing on the speech host" is a negative
 * claim, and a negative claim asserted as a list of methods only ever covers
 * the methods whoever wrote the list thought of. So the host here is wrapped:
 * while it is armed, reading ANY member that is not one of the render-time
 * readers throws. A future `speech.onWhatever` that the waiting path calls
 * fails this test without anybody remembering to add it.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import type { CellSpeechState, GridSpeech, SpeechUnit, Utterance } from "../../speech/types";
import { prepare } from "../../speech/prepare";
import { type UtteranceQueue } from "../../speech/utteranceQueue";
import { AnswerPane } from "../AnswerPane";
import { SpeechControlBar } from "../SpeechControlBar";
import { __resetAnswerWaitingForTests, isAnswerHeld } from "../answerWaiting";
import { fakeOnNext, fakeOnPrevious } from "../../speech/__tests__/fakeTransportHost";
import { __resetPtySubmitForTests } from "../ptySubmit";
import { _applyEventForTests, _resetForTests } from "../useTerminalActivityChannel";
import { installMatchMedia, StubResizeObserver } from "../../../test-utils";
import { readySpeech } from "./answerPane.harness";

// The activity channel opens a WebSocket at import time and re-arms a 2s
// reconnect timer whenever that socket closes. jsdom would really try to dial
// `ws://localhost/ws/terminal-activity`, fail, and leave that timer in the
// file — which is precisely the pollution the "no timer" test is about. A
// socket that never closes keeps the module honest and the timer table empty.
vi.hoisted(() => {
  class QuietSocket {
    onopen: unknown = null;
    onmessage: unknown = null;
    onclose: unknown = null;
    onerror: unknown = null;
    close(): void {}
    send(): void {}
  }
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = QuietSocket;
});


// mermaid's rendering stack is browser-only and no answer here holds a fence.
vi.mock("../../markdown/MermaidDiagram", async () => (await import("./answerPane.mocks")).mermaidMock());


const SESSION = "cell-a";

const ANSWER =
  "The first answer explains why the migration has to finish before any traffic is switched over.";
const NEXT_ANSWER =
  "The second answer arrives while the pane is still waiting, and is what the reader asked for.";

/**
 * The members the pane and the bar read while they render. Everything else on
 * the host is a command — something that enqueues, plays, stops, seeks or arms
 * — and the waiting state must reach none of them.
 */
const READERS = new Set([
  "stateFor",
  "queueFor",
  // The `heard` set the unread count is derived from. A reader like every
  // other one here: the pane asks it while it renders and never writes to it.
  "heardFor",
  "unitsFor",
  "hasSectionFor",
  "subscribeProgress",
  "progressFor",
  "runRangeFor",
  "unitDurationsFor",
  "speechModeOf",
]);

const utterance = (id: string, text: string): Utterance => ({
  id,
  sessionId: SESSION,
  text,
  at: 1,
});

const queueOf = (u: Utterance): UtteranceQueue => ({
  previous: [],
  current: u,
  pending: [],
  cursor: 0,
});

/** Nothing has been played — referentially stable, like every other snapshot. */
const NOTHING_HEARD: ReadonlySet<string> = new Set<string>();

function waitingSpeech(
  queueFor: () => UtteranceQueue,
  heardFor: () => ReadonlySet<string> = () => NOTHING_HEARD,
): GridSpeech {
  return readySpeech({
    queueFor,
    heardFor,
    // A spy alone is no longer a faithful host: the hold moved into
    // `onPrevious`/`onNext` so that the chord and the media keys take it too.
    // See `fakeTransportHost.ts`.
    onPrevious: vi.fn((sessionId: string) => fakeOnPrevious(sessionId)),
    onNext: vi.fn((sessionId: string) => {
      const queue = queueFor();
      fakeOnNext(sessionId, isAnswerHeld(sessionId), queue.cursor, queue.pending.length);
    }),
  });
}

/**
 * The same host, wrapped so that — once armed — reading any member outside
 * {@link READERS} throws. See the note at the top of the file.
 */
function armable(host: GridSpeech) {
  let armed = false;
  const speech = new Proxy(host, {
    get(target, property, receiver) {
      if (armed && typeof property === "string" && !READERS.has(property)) {
        throw new Error(`entering the waiting state reached speech.${property}`);
      }
      return Reflect.get(target, property, receiver);
    },
  }) as GridSpeech;
  return {
    speech,
    arm: (): void => {
      armed = true;
    },
  };
}

/** Every command on a host, found by shape rather than by a list kept by hand. */
const commandsOf = (host: GridSpeech): Mock[] =>
  (Object.keys(host) as (keyof GridSpeech)[])
    .filter((key) => typeof host[key] === "function" && !READERS.has(key))
    .map((key) => host[key] as unknown as Mock);

/** A live socket: the write landed. `send` reports delivery now, and a stub
 *  that returned nothing would read as a socket that is not OPEN. */
const send = vi.fn((_data: string) => true);

/** The pane alone — every criterion but the transport one. */
const paneTree = (speech: GridSpeech) => (
  <MemoryRouter>
    <AnswerPane
      sessionId={SESSION}
      speech={speech}
      send={send}
    />
  </MemoryRouter>
);

/** The speech surface as the cell has it: the row, then the pane under it. */
const surfaceTree = (speech: GridSpeech) => (
  <MemoryRouter>
    <SpeechControlBar
      sessionId={SESSION}
      speech={speech}
      answerOpen
      onToggleAnswer={() => {}}
      send={send}
    />
    <AnswerPane
      sessionId={SESSION}
      speech={speech}
      send={send}
    />
  </MemoryRouter>
);

/**
 * The same cell with its pane closed — the eye pressed, the row left behind.
 * `TerminalView` mounts the pane only inside the bar's own condition, so this
 * is the one shape the surface can take that the two trees above cannot show:
 * the bar without the pane, never the pane without the bar.
 */
const barOnlyTree = (speech: GridSpeech) => (
  <MemoryRouter>
    <SpeechControlBar
      sessionId={SESSION}
      speech={speech}
      answerOpen={false}
      onToggleAnswer={() => {}}
      send={send}
    />
  </MemoryRouter>
);

/** This cell's surface, and a second cell's row beside it. */
const twoCellTree = (speech: GridSpeech, other: string) => (
  <MemoryRouter>
    <SpeechControlBar
      sessionId={SESSION}
      speech={speech}
      answerOpen
      onToggleAnswer={() => {}}
      send={send}
    />
    <AnswerPane
      sessionId={SESSION}
      speech={speech}
      send={send}
    />
    <SpeechControlBar
      sessionId={other}
      speech={speech}
      answerOpen={false}
      onToggleAnswer={() => {}}
      send={send}
    />
  </MemoryRouter>
);

const body = (): HTMLElement => screen.getByTestId(`answer-pane-body-${SESSION}`);

const waiting = (): HTMLElement | null => screen.queryByTestId(`answer-pane-waiting-${SESSION}`);

const field = (): HTMLTextAreaElement =>
  screen.getByTestId(`answer-pane-composer-${SESSION}`) as HTMLTextAreaElement;

const playButton = (): HTMLElement => screen.getByTestId(`speech-bar-playpause-${SESSION}`);

const previousButton = (): HTMLElement => screen.getByTestId(`speech-bar-previous-${SESSION}`);

/** The debounce window these tests run under, pinned on the boot document. */
const DEBOUNCE = 3000;

/**
 * An activity broadcast landing while the panel is mounted, followed — for a
 * busy one — by the debounce window it opens. Wrapped in `act` because it is
 * the realtime channel's own listener that reaches React here, and then the
 * timer's: the waiting store subscribes to those, not to anything a render
 * did, and only a flush turns either into the DOM these tests read.
 *
 * The window is elapsed here because `busy` is *the PTY emitted output* and
 * the agent's trigger now waits it out before it may take the body. Every
 * criterion in this file is about an ESTABLISHED busy spell; the window itself
 * is pinned in `answerWaiting.store.test.ts`.
 */
const activity = (state: "idle" | "busy" | "attention", at: number): void => {
  act(() => {
    _applyEventForTests({ sessionId: SESSION, state, at });
  });
  if (state === "busy") {
    act(() => {
      vi.advanceTimersByTime(DEBOUNCE);
    });
  }
};

/** Type a reply and press Enter — the one gesture that starts a wait. */
function sendReply(text = "ship it"): void {
  fireEvent.change(field(), { target: { value: text } });
  fireEvent.keyDown(field(), { key: "Enter" });
}

beforeEach(() => {
  send.mockClear();
  _resetForTests();
  __resetAnswerWaitingForTests();
  __resetPtySubmitForTests();
  // The debounce on the agent's trigger is a clock, so the whole file runs on
  // a controlled one, and on a window the file states rather than whatever the
  // server-side default happens to be.
  vi.useFakeTimers();
  (globalThis as { __PAVILIO_TUNING__?: unknown }).__PAVILIO_TUNING__ = {
    answerWaveDebounceMs: DEBOUNCE,
  };
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  installMatchMedia();
});

afterEach(() => {
  _resetForTests();
  __resetAnswerWaitingForTests();
  __resetPtySubmitForTests();
  vi.useRealTimers();
  delete (globalThis as { __PAVILIO_TUNING__?: unknown }).__PAVILIO_TUNING__;
});

describe("the answer pane while a reply is pending", () => {
  it("shows the waiting state after a send", () => {
    render(paneTree(waitingSpeech(() => queueOf(utterance("u-1", ANSWER)))));
    expect(within(body()).getByText(ANSWER)).toBeInTheDocument();

    sendReply();

    // The draft reached the PTY — its body now, its submitting return on a
    // later turn (`ptySubmit`) — and the body stopped showing the answer that
    // is now the question's predecessor rather than its reply.
    expect(send).toHaveBeenCalledWith("ship it");
    expect(waiting()).toBeInTheDocument();
    expect(within(body()).queryByText(ANSWER)).toBeNull();
  });

  /**
   * The sentence names the AGENT, not a reply. The state has three triggers —
   * a composer send, a launcher press and the session going busy on its own —
   * and only the first of them is a reply to anybody: an agent that went to
   * work by itself is answering no one, and a launcher press asked no
   * question. So the label is asserted on the send trigger AND on the busy
   * one, because the old wording was true of the first and false of the
   * second.
   */
  it("the waiting state reads Waiting for agent", () => {
    const sent = render(surfaceTree(waitingSpeech(() => queueOf(utterance("u-1", ANSWER)))));

    sendReply();
    expect(within(waiting() as HTMLElement).getByText("Waiting for agent")).toBeInTheDocument();

    sent.unmount();
    __resetAnswerWaitingForTests();
    _resetForTests();

    render(surfaceTree(waitingSpeech(() => queueOf(utterance("u-1", ANSWER)))));
    activity("busy", 2);

    expect(within(waiting() as HTMLElement).getByText("Waiting for agent")).toBeInTheDocument();
  });

  it("touches nothing on the speech host when it starts waiting", () => {
    const host = waitingSpeech(() => queueOf(utterance("u-1", ANSWER)));
    const { speech, arm } = armable(host);
    render(paneTree(speech));

    arm();
    sendReply();

    // It got there — otherwise the rest of this test would pass on a pane that
    // never entered the state at all.
    expect(waiting()).toBeInTheDocument();
    const commands = commandsOf(host);
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) expect(command).not.toHaveBeenCalled();
  });

  it("returns to the answer when the transport is used, keeping a pending mark", () => {
    render(surfaceTree(waitingSpeech(() => queueOf(utterance("u-1", ANSWER)))));

    sendReply();
    expect(waiting()).toBeInTheDocument();

    fireEvent.click(playButton());

    // The text is legible again, and the play button still says a reply is on
    // its way — the wait shrank, it did not end.
    expect(waiting()).toBeNull();
    expect(within(body()).getByText(ANSWER)).toBeInTheDocument();
    expect(playButton()).toHaveAttribute("data-pending", "1");
  });

  it("notices the reply even when it lands with the pane closed", () => {
    let queue = queueOf(utterance("u-1", ANSWER));
    const speech = waitingSpeech(() => queue);
    const { rerender } = render(surfaceTree(speech));

    sendReply();
    expect(waiting()).toBeInTheDocument();
    expect(playButton()).toHaveAttribute("data-pending", "1");

    // The eye closes the pane. The row stays — and so does the wait, because
    // nothing has happened yet.
    rerender(barOnlyTree(speech));
    expect(waiting()).toBeNull();
    expect(playButton()).toHaveAttribute("data-pending", "1");

    // ...and only NOW the reply lands, with nobody watching.
    queue = queueOf(utterance("u-2", NEXT_ANSWER));
    rerender(barOnlyTree(speech));

    // The mark is out: the answer is in the queue, not still on its way. A mark
    // that needed the pane to be reopened before it could notice would be
    // saying the opposite of the truth for as long as the agent stayed busy.
    expect(playButton()).toHaveAttribute("data-pending", "0");

    // And reopening shows the reply rather than a wait that outlived it.
    rerender(surfaceTree(speech));
    expect(waiting()).toBeNull();
    expect(within(body()).getByText(NEXT_ANSWER)).toBeInTheDocument();
  });

  it("keeps waiting when the same activity state is broadcast again", () => {
    // Nothing seeded: an unknown session reads `idle`, which is the state the
    // wait begins in. A server re-broadcast of that same `idle` is a reading,
    // not a transition, and an agent that has not started yet has certainly not
    // finished.
    render(paneTree(waitingSpeech(() => queueOf(utterance("u-1", ANSWER)))));

    sendReply();
    expect(waiting()).toBeInTheDocument();

    activity("idle", 2);

    expect(waiting()).toBeInTheDocument();
    expect(within(body()).queryByText(ANSWER)).toBeNull();
  });

  it("ignores an answer that arrives for another cell", () => {
    const OTHER = "cell-b";
    let otherId = "v-1";
    const speech: GridSpeech = {
      ...waitingSpeech(() => queueOf(utterance("u-1", ANSWER))),
      queueFor: (sessionId: string) =>
        sessionId === OTHER
          ? queueOf({ id: otherId, sessionId: OTHER, text: NEXT_ANSWER, at: 1 })
          : queueOf(utterance("u-1", ANSWER)),
    };
    const { rerender } = render(twoCellTree(speech, OTHER));

    sendReply();
    expect(waiting()).toBeInTheDocument();

    // A new answer in the OTHER cell. The wait is keyed by session, so this one
    // is somebody else's reply.
    otherId = "v-2";
    rerender(twoCellTree(speech, OTHER));

    expect(waiting()).toBeInTheDocument();
    expect(playButton()).toHaveAttribute("data-pending", "1");
  });
});

/**
 * The waiting animation. Its colour (the scrubber's playing segment's), its
 * crest heights and what reduced motion leaves of it are measured in real
 * Chromium by `AnswerPane.surface.layout.test.tsx`; the accessibility tree is
 * what is left here.
 */
const wave = (): HTMLElement => screen.getByTestId(`answer-pane-wave-${SESSION}`);

/** The crests: the children of the wave row inside the halo. */
const crestsIn = (ornament: Element | null | undefined): Element[] =>
  Array.from(ornament?.firstElementChild?.children ?? []);

describe("the waiting animation", () => {
  beforeEach(() => {
    render(paneTree(waitingSpeech(() => queueOf(utterance("u-1", ANSWER)))));
    sendReply();
    expect(waiting()).toBeInTheDocument();
  });

  it("hides the decorative wave from assistive technology and names the state in text", () => {
    // The wave is decoration. The state is a sentence.
    expect(wave()).toHaveAttribute("aria-hidden", "true");
    expect(wave().textContent).toBe("");

    // Not vacuous: there is a subtree in there, and no part of it claims a
    // name or a role of its own — the same treatment the scrubber's segments
    // get in `SpeechControlBar.test.tsx`.
    const decoration = [wave(), ...Array.from(wave().querySelectorAll("*"))];
    expect(decoration.length).toBeGreaterThan(1);
    for (const element of decoration) {
      expect(element).not.toHaveAttribute("role");
      expect(element).not.toHaveAttribute("aria-label");
      expect(element).not.toHaveAttribute("title");
    }

    // What a screen reader is left with is the label, and the label is the
    // whole of the state's name.
    const status = screen.getByRole("status");
    expect(status).toBe(waiting());
    expect(status.textContent?.trim()).toMatch(/waiting for agent/i);
    expect(within(status).getByText(/waiting for agent/i).closest("[aria-hidden]")).toBeNull();
    // That the label is laid out and visible is measured in the layout test.
    expect(crestsIn(wave()).length).toBeGreaterThan(2);
  });
});

/**
 * The marks on the blocks, across the handover.
 *
 * `AnswerPane.test.tsx` owns the mapping itself; the one thing only this file
 * can see is whether the marks are still drawn on the answer that comes back
 * AFTER a wait. The text column is unmounted while the body waits, so the
 * marking pass has to run again when the column returns — and the new text
 * arrives one render BEFORE it does, on the commit that still shows the wave.
 * An effect keyed on the text alone has already spent that change by then.
 *
 * Real `prepare()` units, cached per answer so the host hands back the same
 * array on every render: a fresh array each time would re-run the marking
 * effect on every commit and this test would pass over the defect it is for.
 */
const unitsByText = new Map<string, readonly SpeechUnit[]>();

const unitsOf = (text: string): readonly SpeechUnit[] => {
  const cached = unitsByText.get(text);
  if (cached) return cached;
  const units = prepare(text).units;
  unitsByText.set(text, units);
  return units;
};

/** A unit is playing, so the pinned ▶ is part of what has to come back. */
const PROGRESS = Object.freeze({ unitIndex: 0, unitTime: 0, unitDuration: null });

/** The same host with the voice's own units behind it. */
function spokenSpeech(queueFor: () => UtteranceQueue): GridSpeech {
  return {
    ...waitingSpeech(queueFor),
    unitsFor: () => unitsOf(queueFor().current?.text ?? ""),
    progressFor: () => PROGRESS,
  };
}

/** The answer's blocks that carry a Play-from-here mark. */
const markedBlocks = (): HTMLElement[] => {
  const prose = body().querySelector(".prose");
  if (!(prose instanceof HTMLElement)) throw new Error("no .prose in the body");
  return Array.from(prose.querySelectorAll<HTMLElement>("[data-speak-unit]"));
};

/** The ▶ pinned beside the playing unit, or null. */
const pinnedPlay = (): HTMLElement | null => screen.queryByTestId("play-from-here-pinned");

describe("the marks on the answer that comes back", () => {
  it("re-marks the blocks once the reply replaces the wait", () => {
    let queue = queueOf(utterance("u-1", ANSWER));
    const speech = spokenSpeech(() => queue);
    const { rerender } = render(surfaceTree(speech));

    // Marked to begin with — without this the assertion below would be about a
    // pane that never marked anything in the first place.
    const before = markedBlocks();
    expect(before).toHaveLength(1);
    expect(pinnedPlay()).not.toBeNull();

    sendReply();
    expect(waiting()).toBeInTheDocument();

    queue = queueOf(utterance("u-2", NEXT_ANSWER));
    rerender(surfaceTree(speech));

    expect(waiting()).toBeNull();
    expect(within(body()).getByText(NEXT_ANSWER)).toBeInTheDocument();

    // The reply's block carries the whole affordance again: the unit it starts
    // the voice at, the ▶ beside it that reads from there, and the pinned ▶
    // that says it is the one being read.
    const after = markedBlocks();
    expect(after).toHaveLength(1);
    expect(after[0]).toHaveAttribute("data-speak-unit", "0");
    const index = after[0].getAttribute("data-speak-index");
    expect(body().querySelector(`button.play-from-here[data-speak-index="${index}"]`)).not.toBeNull();
    expect(pinnedPlay()).not.toBeNull();
  });
});

/**
 * The count of what has not been played, and the way back out of a hold.
 *
 * Both live on the waiting state's own surface, and both are derivations —
 * `unplayedSinceLastPlayed` over the `heard` set the channel already keeps,
 * and the hold `answerWaiting` already owns. Nothing here records a new fact, which is
 * why the fixtures can say what the cell holds and what has been heard and the
 * assertions can be about what is on screen.
 */

/** The count the waiting state puts on screen, or `null` when it shows none. */
const notPlayedCount = (): HTMLElement | null =>
  screen.queryByTestId(`answer-pane-waiting-count-${SESSION}`);

/** The *Next answer* control: the wave, moved out of the body onto a button. */
const nextAnswerControl = (): HTMLElement | null =>
  screen.queryByTestId(`answer-pane-waiting-next-${SESSION}`);

/**
 * A cell holding four answers the transport can reach: two steps of history,
 * the one on screen, and one waiting behind it.
 *
 * `previous` is newest first, so the ARRIVAL order here is u-1, u-2, u-3, u-4
 * — which is the order the count walks.
 */
const BACKLOG: UtteranceQueue = {
  previous: [utterance("u-2", NEXT_ANSWER), utterance("u-1", NEXT_ANSWER)],
  current: utterance("u-3", ANSWER),
  pending: [utterance("u-4", NEXT_ANSWER)],
  cursor: 0,
};

const heardOf = (...ids: string[]): ReadonlySet<string> => new Set(ids);

describe("the waiting state counts what has not been played", () => {
  // The label and its absence, over one fixture: which answer was played last
  // decides how many arrived behind it. A pip reading "0" is worse than no pip
  // — it says there is a backlog and then says the backlog is empty — so the
  // positional rule (the NEWEST played means caught up, however much unplayed
  // history is still reachable) renders no element at all.
  it.each([
    { heard: ["u-1"], label: "3 answers not played" },
    { heard: ["u-3"], label: "1 answer not played" },
    { heard: ["u-4"], label: null },
    { heard: ["u-1", "u-2", "u-3", "u-4"], label: null },
  ])("with $heard heard the count reads $label", ({ heard, label }) => {
    render(paneTree(waitingSpeech(() => BACKLOG, () => heardOf(...heard))));

    sendReply();
    expect(waiting()).toBeInTheDocument();

    // No element at all for a zero, not an empty one.
    expect(notPlayedCount()?.textContent?.replace(/\s+/g, " ").trim() ?? null).toBe(label);
  });

  it("shows no count while the body is rendering an answer", () => {
    render(paneTree(waitingSpeech(() => BACKLOG)));

    // Nothing sent, nothing busy — the body is the answer, and the count is
    // the waiting state's, not the pane's.
    expect(waiting()).toBeNull();
    expect(within(body()).getByText(ANSWER)).toBeInTheDocument();
    expect(notPlayedCount()).toBeNull();
  });

  it("names the count in text, not in the animation", () => {
    render(paneTree(waitingSpeech(() => BACKLOG, () => heardOf("u-1"))));
    sendReply();

    // In the status region, as a sentence a screen reader reads out...
    const status = screen.getByRole("status");
    expect(status).toBe(waiting());
    const count = notPlayedCount();
    expect(count).not.toBeNull();
    expect(status.contains(count)).toBe(true);
    expect(count?.textContent?.trim()).not.toBe("");

    // ...and it is really IN that region as far as assistive tech is
    // concerned. Sitting inside `role="status"` is not the same fact as being
    // exposed: one `aria-hidden` on the count, or on anything between it and
    // the region, takes the whole subtree back out of the accessibility tree
    // and leaves the backlog conveyed by the animation alone — which is the
    // one thing this criterion forbids. The wave beside it is `aria-hidden`
    // by design, so the attribute is very much in reach here.
    for (let node: HTMLElement | null = count; node !== null; node = node.parentElement) {
      expect(node).not.toHaveAttribute("aria-hidden");
      if (node === status) break;
    }

    // ...and NOT in the ornament, which stays silent: no text, no name, no
    // role, exactly as the state's label already has it.
    expect(wave()).toHaveAttribute("aria-hidden", "true");
    expect(wave().textContent).toBe("");
    expect(wave().contains(count)).toBe(false);

    // A count laid out hidden is a count only the animation conveys: measured
    // visible in `AnswerPane.surface.layout.test.tsx`.
  });
});

describe("the way back out of a hold", () => {
  /** The cell with a backlog, its agent at work, and the answer held on screen. */
  function heldOnScreen(): void {
    render(surfaceTree(waitingSpeech(() => BACKLOG)));
    activity("busy", 2);
    expect(waiting()).toBeInTheDocument();

    fireEvent.click(previousButton());
    expect(waiting()).toBeNull();
    expect(within(body()).getByText(ANSWER)).toBeInTheDocument();
  }

  it("offers a Next answer control while the answer is held", () => {
    heldOnScreen();

    const control = nextAnswerControl();
    expect(control).toBeInTheDocument();
    expect(control).toHaveAccessibleName(/next answer/i);

    // It CARRIES THE ANIMATION: the wave did not disappear when the body went
    // back to the text, it moved onto this control — so the fact that the
    // agent is still working is never hidden, only made smaller.
    const carried = crestsIn(control?.querySelector("[data-testid^='answer-pane-wave']"));
    expect(carried.length).toBeGreaterThan(2);
    // That reduced motion stops the crests HERE too is measured in
    // `AnswerPane.surface.layout.test.tsx`.

    // The ornament is still an ornament: the NAME is the button's, and nothing
    // inside it claims one of its own.
    for (const node of [
      ...(control?.querySelectorAll("[data-testid^='answer-pane-wave']") ?? []),
    ]) {
      expect(node).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("returns to the waiting state when Next answer is activated", () => {
    heldOnScreen();

    fireEvent.click(nextAnswerControl() as HTMLElement);

    // The hold is gone, so the agent has the body back.
    expect(waiting()).toBeInTheDocument();
    expect(nextAnswerControl()).toBeNull();
    expect(within(body()).queryByText(ANSWER)).toBeNull();
  });

  it("shows no Next answer control while the body is already waiting", () => {
    render(surfaceTree(waitingSpeech(() => BACKLOG)));
    activity("busy", 2);

    // The wave has the body. A control carrying a second copy of it would be
    // the same fact drawn twice, on the one surface that already says it.
    expect(waiting()).toBeInTheDocument();
    expect(nextAnswerControl()).toBeNull();
  });

  /**
   * The same cell, with a voice that is READING when the agent goes to work.
   *
   * Everything above steps back against a silent cell, where taking the hold
   * moves the body's snapshot — `AGENT_HAS_THE_BODY` to `SETTLED` — and the
   * pane is told about it as a matter of course. Mid-sentence the handover is
   * DEFERRED, so the body keeps the answer either way and held and not-held
   * derive to the very same frozen snapshot. The hold is the only thing that
   * moved, and it is exactly the fact this control draws.
   */
  const speakingCell = (voice: { state: CellSpeechState }): GridSpeech => ({
    ...waitingSpeech(() => BACKLOG),
    stateFor: () => voice.state,
  });

  it("offers a Next answer control when the hold is taken mid-sentence", () => {
    const voice = { state: "speaking" as CellSpeechState };
    render(surfaceTree(speakingCell(voice)));

    activity("busy", 2);

    // The deferral: the agent went to work while the voice was reading, so the
    // body keeps the text rather than pulling it out from under a sentence the
    // listener is halfway through hearing.
    expect(waiting()).toBeNull();
    expect(within(body()).getByText(ANSWER)).toBeInTheDocument();
    expect(nextAnswerControl()).toBeNull();

    fireEvent.click(previousButton());

    // The body's snapshot did not move — it could not, the answer was already
    // on screen — and the control still has to appear, because what changed is
    // the hold and the hold is what this control is about.
    expect(nextAnswerControl()).toBeInTheDocument();
  });

  it("takes the Next answer control away when it is activated mid-sentence", () => {
    const voice = { state: "speaking" as CellSpeechState };
    const speech = speakingCell(voice);
    const { rerender } = render(surfaceTree(speech));

    activity("busy", 2);
    fireEvent.click(previousButton());

    const control = nextAnswerControl();
    expect(control).toBeInTheDocument();

    fireEvent.click(control as HTMLElement);

    // Pressing it releases the hold, and nothing else on the surface says so:
    // the pane's own control calls `releaseAnswer` and no transport command,
    // so if the release does not reach the pane by itself the one button whose
    // entire job is to be pressable sits there dead until the playback ends.
    expect(nextAnswerControl()).toBeNull();
    expect(within(body()).getByText(ANSWER)).toBeInTheDocument();

    // ...and the deferral it was released into is still the deferral: when the
    // sentence finally ends, the body hands over to the agent that is by then
    // still working, exactly as it would have without the detour.
    voice.state = "heard";
    rerender(surfaceTree(speech));

    expect(waiting()).toBeInTheDocument();
    expect(nextAnswerControl()).toBeNull();
  });
});
