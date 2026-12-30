/**
 * Stop and Close on the real host: the machine's decision joined to the real
 * player, whose own settling follows the press, and to the real channel, which
 * says what each cell is still owed.
 */
import { act, renderHook } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  drain,
  elements,
  emitUtterance,
  endRun,
  languageFor,
  pageCacheMock,
  played,
  resetSpeechHarness,
  response,
  selectSynth,
  settle,
  synthMock,
  tieredSynth,
  unitsOf,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../pageCache", () => pageCacheMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());

const listeners = vi.hoisted(() => new Set<(frame: Record<string, unknown>) => void>());
vi.mock("../../realtime/channel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../realtime/channel")>()),
  subscribeRealtime: (listener: (frame: Record<string, unknown>) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
}));

import { REALTIME_RECONNECT_FRAME } from "../../realtime/channel";
import { __resetAnswerWaitingForTests, dispatch } from "../../terminal/answerWaiting";
import { docSpeechKey } from "../docKey";
import type { RunPart } from "../runPart";
import { unplayedSinceLastPlayed } from "../unreadAnswers";
import { type SpeechHost, type SpeechRunEvent, useSpeechHost } from "../useSpeechHost";
import { newestUtteranceId, utteranceUnderCursor } from "../utteranceQueue";
import { DEFAULT_SPEECH_VOICE } from "../voices";
import { storeAnswerWaiting } from "./answerWaitingPort";

const PAGE = docSpeechKey("p/wiki/page.md");
/** What the element is given for a one-unit answer of this word. */
const audioOf = (word: string): string => `blob:${unitsOf(response(1, word))[0]}`;
const answer = (sessionId: string, id: string, word: string, at: number): Promise<void> =>
  emitUtterance(sessionId, id, response(1, word), at);
const waiting = (host: SpeechHost, sessionId: string): number =>
  unplayedSinceLastPlayed(host.queueFor(sessionId), host.heardFor(sessionId));
const underId = (host: SpeechHost, sessionId: string): string | undefined =>
  utteranceUnderCursor(host.queueFor(sessionId))?.id;

async function mountAutoplay(...sessionIds: string[]) {
  const events: SpeechRunEvent[] = [];
  const { result } = renderHook(() => {
    const speech = useSpeechHost({
      voiceFor: () => DEFAULT_SPEECH_VOICE,
      languageFor,
      answerWaiting: storeAnswerWaiting,
      onRunChange: (event) => events.push(event),
    });
    // The speech bar's half of an arrival: one that releases a hold brings the cursor home.
    const newestId = newestUtteranceId(speech.queueFor("cell-a"));
    useEffect(() => {
      if (dispatch("cell-a", { type: "newestAnswer", id: newestId }).wasHeld) {
        speech.onNewestAnswer("cell-a");
      }
    }, [newestId, speech]);
    return speech;
  });
  const cycle = (sessionId: string, times: number) =>
    settle(() => {
      for (let i = 0; i < times; i += 1) result.current.cycleSpeechMode(sessionId);
    });
  for (const sessionId of sessionIds) await cycle(sessionId, 2);
  return { host: () => result.current, events, cycle };
}

/** A reconnect whose catch-up reads these answers off `/latest`. */
async function reconnect(...latest: [sessionId: string, id: string, word: string, at: number][]) {
  const utterances = latest.map(([sessionId, id, word, at]) => ({ id, sessionId, text: response(1, word), at }));
  global.fetch = vi.fn(
    async () => ({ ok: true, json: async () => ({ utterances }) }) as Response,
  ) as unknown as typeof fetch;
  await act(async () => {
    for (const listener of [...listeners]) listener({ ...REALTIME_RECONNECT_FRAME });
    await drain();
  });
}

beforeEach(() => {
  resetSpeechHarness();
  __resetAnswerWaitingForTests();
  listeners.clear();
});

describe("useSpeechHost — Stop", () => {
  it.each(["playing", "paused"])("marks the answer heard and starts the queued one (%s)", async (how) => {
    const { host, events } = await mountAutoplay("cell-a", "cell-b");
    await answer("cell-a", "a-1", "First", 1);
    await answer("cell-b", "b-1", "Other", 2);
    if (how === "paused") await settle(() => host().onPause("cell-a"));
    await settle(() => host().onDone());

    expect(played).toEqual(["First", "Other"].map(audioOf));
    expect(host().speakingSessionId).toBe("cell-b");
    expect(host().stateFor("cell-a")).toBe("heard");
    expect(waiting(host(), "cell-a")).toBe(0);
    expect(events.map(({ type }) => type).filter((type) => type !== "pause")).toEqual(["start", "start"]);
  });

  it("goes on to the answer waiting in the same cell, and leaves that one unheard", async () => {
    const { host } = await mountAutoplay("cell-a");
    await answer("cell-a", "a-1", "First", 1);
    await answer("cell-a", "a-2", "Second", 2);
    await settle(() => host().onDone());

    expect(played).toEqual(["First", "Second"].map(audioOf));
    expect([...host().heardFor("cell-a")]).toEqual(["a-1"]);
  });

  it("on a replay two answers back, returns to the newest answer as a natural end does", async () => {
    const { host } = await mountAutoplay();
    for (const [index, word] of ["First", "Second", "Third"].entries()) {
      await answer("cell-a", `a-${index + 1}`, word, index + 1);
    }
    await settle(() => host().onPrevious("cell-a"));
    await settle(() => host().onPrevious("cell-a"));
    await settle(() => host().onSpeak("cell-a"));
    await settle(() => host().onDone());

    expect(played).toEqual([audioOf("First")]);
    expect([...host().heardFor("cell-a")]).toEqual(["a-1"]);
    expect(underId(host(), "cell-a")).toBe("a-3");
  });

  it("with nothing queued, the voice ends and the answer can be played again", async () => {
    const { host, events } = await mountAutoplay("cell-a");
    await answer("cell-a", "a-1", "First", 1);
    await settle(() => host().onDone());

    expect(host().speakingSessionId).toBeNull();
    expect(events.map(({ type }) => type)).toEqual(["start", "end"]);
    await settle(() => host().onSpeak("cell-a"));
    expect(played).toEqual(["First", "First"].map(audioOf));
  });

  it("pressed twice in one tick ends one run only", async () => {
    const { host } = await mountAutoplay("cell-a", "cell-b");
    await answer("cell-a", "a-1", "First", 1);
    await answer("cell-b", "b-1", "Other", 2);
    await settle(() => {
      host().onDone();
      host().onDone();
    });

    expect(host().speakingSessionId).toBe("cell-b");
    expect(host().heardFor("cell-b").size).toBe(0);
  });

  it("in the same tick as the natural end, the queue moves on once", async () => {
    const { host } = await mountAutoplay("cell-a");
    await answer("cell-a", "a-1", "First", 1);
    await answer("cell-a", "a-2", "Second", 2);
    await answer("cell-a", "a-3", "Third", 3);
    await settle(() => {
      elements[elements.length - 1].dispatchEvent(new Event("ended"));
      host().onDone();
    });

    expect(played).toEqual(["First", "Second"].map(audioOf));
    expect([...host().heardFor("cell-a")]).toEqual(["a-1"]);
  });

  it("ends a page's run as its natural end does", async () => {
    const { host } = await mountAutoplay("cell-b");
    const text = response(1, "Page");
    await settle(() => host().speakDocument({ key: PAGE, text }));
    await endRun();
    const natural = { state: host().stateFor(PAGE), queue: host().queueFor(PAGE) };
    // A page whose run ended is forgotten, whatever ended it.
    expect(natural.state).toBe("empty");

    await settle(() => host().speakDocument({ key: PAGE, text }));
    await answer("cell-b", "b-1", "Other", 2);
    await settle(() => host().onDone());

    expect(host().stateFor(PAGE)).toBe(natural.state);
    expect(host().queueFor(PAGE)).toEqual(natural.queue);
    expect(host().speakingSessionId).toBe("cell-b");
  });
});

describe("useSpeechHost — a step by hand during the run", () => {
  const ENDINGS: [string, (host: () => SpeechHost) => Promise<void>][] = [
    ["Stop", (host) => settle(() => host().onDone())],
    ["a natural end", () => endRun(1)],
  ];

  it.each(ENDINGS)("back, then %s: the spoken answer is heard and the cursor goes home", async (_how, end) => {
    const { host } = await mountAutoplay("cell-b");
    await answer("cell-a", "a-0", "Older", 1);
    await answer("cell-a", "a-1", "First", 2);
    await settle(() => host().onSpeak("cell-a"));
    await answer("cell-b", "b-1", "Other", 3);
    expect(waiting(host(), "cell-a")).toBe(2);
    await settle(() => host().onPrevious("cell-a"));
    await end(host);

    expect([...host().heardFor("cell-a")]).toEqual(["a-1"]);
    expect(waiting(host(), "cell-a")).toBe(0);
    expect(underId(host(), "cell-a")).toBe("a-1");
    expect(played).toEqual(["First", "Other"].map(audioOf));
  });

  it.each(ENDINGS)("forward, then %s: the queue goes on with the next owed answer", async (_how, end) => {
    const { host } = await mountAutoplay("cell-a");
    await answer("cell-a", "a-1", "First", 1);
    await answer("cell-a", "a-2", "Second", 2);
    await answer("cell-a", "a-3", "Third", 3);
    await settle(() => host().onNext("cell-a"));
    expect(played).toEqual([audioOf("First")]);
    await end(host);

    expect([...host().heardFor("cell-a")]).toEqual(["a-1"]);
    expect(waiting(host(), "cell-a")).toBe(2);
    expect(played).toEqual(["First", "Second"].map(audioOf));
    await endRun();
    expect(played).toEqual(["First", "Second", "Third"].map(audioOf));
    expect(waiting(host(), "cell-a")).toBe(0);
  });
});

describe("useSpeechHost — the cursor after a run it was stepped away from", () => {
  const ENDINGS: [string, (host: () => SpeechHost) => Promise<void>][] = [
    ["Stop", (host) => settle(() => host().onDone())],
    ["a natural end", () => endRun(1)],
  ];

  it.each(ENDINGS)("back, then %s: an answer to the draft sent next is spoken", async (_how, end) => {
    const { host, cycle } = await mountAutoplay();
    await answer("cell-a", "a-0", "Older", 1);
    await cycle("cell-a", 2);
    await answer("cell-a", "a-1", "First", 2);
    await settle(() => dispatch("cell-a", { type: "agentStarting" }));
    await settle(() => host().onPrevious("cell-a")); // off the wave
    await settle(() => host().onPrevious("cell-a"));
    expect(underId(host(), "cell-a")).toBe("a-0");
    await end(host);
    // A send gives the hold up, so the arrival releases none and moves no cursor.
    await settle(() => dispatch("cell-a", { type: "beginWaiting", sentOn: "a-1" }));
    await answer("cell-a", "a-2", "Second", 3);

    expect(played).toEqual(["First", "Second"].map(audioOf));
    expect(underId(host(), "cell-a")).toBe("a-2");
  });

  it.each(ENDINGS)("back, then %s: the cell's own queued answers are spoken in order", async (_how, end) => {
    const { host, cycle } = await mountAutoplay();
    await answer("cell-a", "a-0", "Older", 1);
    await cycle("cell-a", 2);
    await answer("cell-a", "a-1", "First", 2);
    await answer("cell-a", "a-2", "Second", 3);
    await answer("cell-a", "a-3", "Third", 4);
    await settle(() => host().onPrevious("cell-a"));
    await end(host);
    await endRun();

    expect(played).toEqual(["First", "Second", "Third"].map(audioOf));
    expect([...host().heardFor("cell-a")]).toEqual(["a-1", "a-2", "a-3"]);
  });

  const back = (host: () => SpeechHost) => settle(() => host().onPrevious("cell-a"));
  const forward = (host: () => SpeechHost) => settle(() => host().onNext("cell-a"));
  const parted = (id: string, at: number) =>
    emitUtterance("cell-a", id, `Body ${id}.\n\n## 80/20\n\nShort ${id}.`, at);
  type Case = [name: string, spoken: string, home: string, walk: (host: () => SpeechHost, speak: () => Promise<void>) => Promise<void>];
  const CASES: Case[] = [
    ["a step back", "a-3", "a-3", async (host, speak) => {
      await speak();
      await back(host);
    }],
    ["a step forward", "a-3", "a-4", async (host, speak) => {
      await speak();
      await parted("a-4", 4);
      await forward(host);
    }],
    ["a deep replay", "a-1", "a-3", async (host, speak) => {
      await back(host);
      await back(host);
      await speak();
    }],
    ["a deep replay stepped off", "a-1", "a-3", async (host, speak) => {
      await back(host);
      await back(host);
      await speak();
      await forward(host);
    }],
  ];
  const PARTS: RunPart[] = ["body", "section"];
  const WAYS: [string, (host: () => SpeechHost) => Promise<void>][] = [ENDINGS[0], ["a natural end", () => endRun()]];
  const ALL = CASES.flatMap(([name, spoken, home, walk]) =>
    PARTS.flatMap((part) => WAYS.map(([how, end]) => ({ name, spoken, home, walk, part, how, end }))),
  );

  it.each(ALL)("$name on a $part run, then $how: only the spoken answer is heard", async ({ spoken, home, walk, part, end }) => {
    const { host } = await mountAutoplay();
    for (const at of [1, 2, 3]) await parted(`a-${at}`, at);
    await walk(host, () => settle(() => host().onSpeak("cell-a", part)));
    expect(host().speakingSessionId).toBe("cell-a");
    await end(host);

    expect(host().speakingSessionId).toBeNull();
    expect([...host().heardFor("cell-a")]).toEqual([spoken]);
    expect(underId(host(), "cell-a")).toBe(home);
  });
});

describe("useSpeechHost — Close", () => {
  /** A speaking `a-1` with `a-2` behind it, `b-1` waiting in B; then Close. */
  async function closed(how: "playing" | "paused" = "playing") {
    const mounted = await mountAutoplay("cell-a", "cell-b");
    await answer("cell-a", "a-1", "First", 1);
    await answer("cell-b", "b-1", "Other", 2);
    if (how === "paused") await settle(() => mounted.host().onPause("cell-a"));
    else await answer("cell-a", "a-2", "Second", 3);
    await settle(() => mounted.host().onClose());
    return mounted;
  }

  it.each(["playing", "paused"] as const)("falls silent and leaves every answer waiting (%s)", async (how) => {
    const { host, events } = await closed(how);

    expect(played).toEqual([audioOf("First")]);
    expect(host().speakingSessionId).toBeNull();
    expect(host().pausedSessionId).toBeNull();
    expect(events.at(-1)).toEqual({ type: "end" });
    expect(waiting(host(), "cell-a")).toBe(how === "playing" ? 2 : 1);
    expect(waiting(host(), "cell-b")).toBe(1);
    expect(host().autoplaySessionIds).toEqual(["cell-a", "cell-b"]);
  });

  it("the dropped answers stay silent through a reconnect, a tab return and a mode change", async () => {
    const { host, cycle } = await closed();
    await reconnect(["cell-a", "a-2", "Second", 3], ["cell-b", "b-1", "Other", 2]);
    await settle(() => document.dispatchEvent(new Event("visibilitychange")));
    await cycle("cell-b", 1); // off
    await cycle("cell-b", 2); // autoplay again
    await cycle("cell-a", 3); // round, in one batch
    // Another run's end is a turn too.
    await answer("cell-c", "c-1", "Manual", 4);
    await settle(() => host().onSpeak("cell-c"));
    await endRun();

    expect(played).toEqual(["First", "Manual"].map(audioOf));
    expect(waiting(host(), "cell-a")).toBe(2);
    expect(waiting(host(), "cell-b")).toBe(1);
  });

  it.each([
    ["cell-a", "a-9"],
    ["cell-b", "b-9"],
  ])("the next answer to arrive in %s is spoken, and only that one", async (sessionId, id) => {
    const { host } = await closed();
    await answer(sessionId, id, "Fresh", 9);
    await endRun();

    expect(played).toEqual(["First", "Fresh"].map(audioOf));
    expect([...host().heardFor(sessionId)]).toEqual([id]);
  });

  /** `a-1` closed with these answers behind it. */
  async function closedOver(...backlog: [id: string, word: string][]) {
    const mounted = await mountAutoplay("cell-a");
    await answer("cell-a", "a-1", "First", 1);
    for (const [id, word] of backlog) await answer("cell-a", id, word, 2);
    await settle(() => mounted.host().onClose());
    return mounted;
  }

  it("loses no later answer of the cell, and never speaks the dropped one", async () => {
    const { host, events } = await closedOver(["a-2", "Second"]);
    await answer("cell-a", "a-3", "Third", 3);
    await answer("cell-a", "a-4", "Fourth", 4);
    await endRun(1);
    expect(played).toEqual(["First", "Third", "Fourth"].map(audioOf));
    // The voice moved on over the dropped answer; it did not fall silent.
    expect(events.map(({ type }) => type)).toEqual(["start", "end", "start", "start"]);
    await endRun();
    await answer("cell-a", "a-5", "Fifth", 5);
    await answer("cell-a", "a-6", "Sixth", 6);
    await endRun();

    expect(played).toEqual(["First", "Third", "Fourth", "Fifth", "Sixth"].map(audioOf));
    expect([...host().heardFor("cell-a")].sort()).toEqual(["a-3", "a-4", "a-5", "a-6"]);
    expect(host().queueFor("cell-a").previous.map(({ id }) => id)).toContain("a-2");
  });

  it("walks past several dropped answers to the later ones, in order", async () => {
    await closedOver(["a-2", "Second"], ["a-2b", "Backlog"]);
    await answer("cell-a", "a-3", "Third", 3);
    await answer("cell-a", "a-4", "Fourth", 4);
    await answer("cell-a", "a-5", "Fifth", 5);
    await endRun();

    expect(played).toEqual(["First", "Third", "Fourth", "Fifth"].map(audioOf));
  });

  it("a later answer behind both a cut run and a dropped one still has its turn", async () => {
    const { host } = await closedOver(["a-2", "Second"]);
    await answer("cell-c", "c-1", "Manual", 3);
    await answer("cell-a", "a-3", "Third", 4);
    await answer("cell-a", "a-4", "Fourth", 5);
    await settle(() => host().onSpeak("cell-c"));
    await endRun();

    expect(played).toEqual(["First", "Third", "Manual", "Fourth"].map(audioOf));
  });

  it("a run stopped after Close still drops the turn behind it", async () => {
    const { host } = await closedOver(["a-2", "Second"]);
    await answer("cell-a", "a-3", "Third", 3);
    await answer("cell-a", "a-4", "Fourth", 4);
    await settle(() => host().onStop("cell-a"));

    expect(played).toEqual(["First", "Third"].map(audioOf));
    expect(underId(host(), "cell-a")).toBe("a-3");
  });

  it("a silent step onto the dropped answer costs the later one no turn", async () => {
    const { host } = await closedOver(["a-2", "Second"]);
    await answer("cell-a", "a-3", "Third", 3);
    await answer("cell-a", "a-4", "Fourth", 4);
    await settle(() => host().onNext("cell-a"));
    await endRun();

    expect(played).toEqual(["First", "Third", "Fourth"].map(audioOf));
    expect([...host().heardFor("cell-a")]).toEqual(["a-3", "a-4"]);
  });

  it("in the same tick as the natural end, no queued answer starts", async () => {
    const { host } = await mountAutoplay("cell-a", "cell-b");
    await answer("cell-a", "a-1", "First", 1);
    await answer("cell-b", "b-1", "Other", 2);
    await settle(() => {
      elements[elements.length - 1].dispatchEvent(new Event("ended"));
      host().onClose();
    });

    expect(played).toEqual([audioOf("First")]);
    expect(waiting(host(), "cell-b")).toBe(1);
  });
});

describe("useSpeechHost — before any audio", () => {
  /** A run in A still waiting for its first unit, `b-1` queued behind it. */
  async function synthesizing() {
    selectSynth("tiered");
    tieredSynth.hold(unitsOf(response(1, "First"))[0]);
    const mounted = await mountAutoplay("cell-a", "cell-b");
    await answer("cell-a", "a-1", "First", 1);
    await answer("cell-b", "b-1", "Other", 2);
    expect(mounted.host().stateFor("cell-a")).toBe("stalled");
    expect(played).toEqual([]);
    return mounted;
  }

  it("Stop does not wait for the synthesis before the queue takes its turn", async () => {
    const { host } = await synthesizing();
    await settle(() => host().onDone());

    expect(played).toEqual([audioOf("Other")]);
    expect([...host().heardFor("cell-a")]).toEqual(["a-1"]);
  });

  it("Close ends the voice at once, and nothing starts when the unit lands", async () => {
    const { host, events } = await synthesizing();
    await settle(() => host().onClose());
    expect(events.map(({ type }) => type)).toEqual(["start", "end"]);
    expect(host().heardFor("cell-a").size).toBe(0);
    await settle(() => {
      // Its last caller may have gone with the run; then there is nothing to land.
      try {
        tieredSynth.release(unitsOf(response(1, "First"))[0]);
      } catch {
        // Called off.
      }
    });
    expect(played).toEqual([]);
  });
});
