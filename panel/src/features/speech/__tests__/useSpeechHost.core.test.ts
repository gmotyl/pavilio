/**
 * Warming, seen from the host.
 *
 * The host is where the channel's arrivals meet the player's voice and cache,
 * so it is the only place that can say whether a cell's first unit is *in hand*
 * — and that is what the control's colour means. These tests drive the real
 * channel and the real player through `useSpeechHost` and assert on two things
 * only: which texts were handed to synthesis, and what the host reports about
 * each session while they are in flight.
 *
 * The synthesis stand-in keeps a **cache** keyed exactly as `synth.ts` keys it
 * (voice + text). Warming is worth nothing unless the click that follows finds
 * the audio, so a stub that re-synthesized on every call would report a warmed
 * panel as ready while every click still paid for a fresh synthesis.
 */
import { act, renderHook } from "@testing-library/react";
import { TtsError } from "anytts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  drain,
  emitUtterance,
  endCurrentUnit,
  endRun,
  languageFor,
  played,
  requestedTexts,
  resetSpeechHarness,
  response,
  settle,
  setVoiceLanguage,
  synth,
  synthMock,
  timesRequested,
  unitsOf,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());

import { __resetAlertsForTests, getAlertsSnapshot } from "../../alerts/store";
import { prepare } from "../prepare";
import { idleTransportTarget } from "../idleTransportTarget";
import {
  useSpeechHost,
  type AnswerWaitingPort,
  type SpeechHost,
  type SpeechRunEvent,
} from "../useSpeechHost";
import { voiceForSession } from "../../terminal/sessionVoice";
import { storeAnswerWaiting } from "./answerWaitingPort";
import { utteranceUnderCursor } from "../utteranceQueue";
import { refreshSessions } from "../../terminal/sessionStore";
import type { SessionMeta } from "../../terminal/useTerminalSessions";
import { DEFAULT_SPEECH_VOICE, setProjectVoice } from "../voices";
import { playPressCount, resetPlayPressesForTests } from "../playPresses";

/**
 * One click on the cell's play/pause, routed exactly as the bar's
 * `SpeechTransport` routes it: `speaking` and `stalled` raise the pause, `paused` raises the resume,
 * `empty` and `preparing` raise nothing, and everything else speaks.
 *
 * The routing is the load-bearing half of the paused-cell bug — a cell that
 * still reports `paused` sends the click to `onResume`, which continues the
 * stale run — so a test about what a click does must never reach for `onSpeak`
 * directly. Doing that answers a question the user cannot ask.
 */
async function clickControl(host: SpeechHost, sessionId: string): Promise<void> {
  const state = host.stateFor(sessionId);
  if (state === "empty" || state === "preparing") return;

  await settle(() => {
    if (state === "speaking" || state === "stalled") host.onPause(sessionId);
    else if (state === "paused") host.onResume(sessionId);
    else host.onSpeak(sessionId);
  });
}

beforeEach(resetSpeechHarness);

describe("useSpeechHost warming", () => {
  it("warms the first unit of an unarmed cell on arrival", async () => {
    const units = unitsOf(response(3));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(3));

    expect(result.current.autoplaySessionIds).toEqual([]);
    expect(requestedTexts()).toEqual([units[0]]);
    // The voice the click will use. Warming with any other one is a synthesis
    // nobody ever plays, because the cache keys on voice + text.
    expect(synth.requests[0]?.voice).toBe(DEFAULT_SPEECH_VOICE);
  });

  it("warming makes no sound, even with the element unlocked", async () => {
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    // Arming cell-a spends a gesture on the element, so nothing after this is
    // kept silent merely by the browser's autoplay lock.
    await settle(() => {
      result.current.cycleSpeechMode("cell-a"); // armed
      result.current.cycleSpeechMode("cell-a"); // autoplay
    });
    await emitUtterance("cell-b", "u-1", response(3));

    expect(requestedTexts()).toEqual([unitsOf(response(3))[0]]);
    expect(played).toEqual([]);
  });

  it("does not synthesize beyond the first unit before playback", async () => {
    const units = unitsOf(response(4));
    renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(4));

    expect(requestedTexts()).toEqual([units[0]]);
    for (const later of units.slice(1)) expect(requestedTexts()).not.toContain(later);
  });

  it("reports preparing while the first unit warms, then ready", async () => {
    const units = unitsOf(response(3));
    synth.hold(units[0]);
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(3));
    expect(result.current.preparingSessionIds.has("cell-a")).toBe(true);

    await settle(() => synth.release(units[0]));
    expect(result.current.preparingSessionIds.has("cell-a")).toBe(false);
  });

  it("a click on a ready cell starts without synthesizing that unit again", async () => {
    const units = unitsOf(response(3));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(3));
    expect(result.current.preparingSessionIds.has("cell-a")).toBe(false);

    await settle(() => result.current.onSpeak("cell-a"));

    expect(played).toEqual([`blob:${units[0]}`]);
    expect(timesRequested(units[0])).toBe(1);
  });

  it("a failed warm still leaves the cell clickable", async () => {
    const units = unitsOf(response(2));
    synth.hold(units[0]);
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(2));
    expect(result.current.preparingSessionIds.has("cell-a")).toBe(true);

    // A warm that fails must never strand the cell red: it is reported ready,
    // and the click that follows simply pays for the synthesis itself.
    await settle(() => synth.fail(units[0]));
    expect(result.current.preparingSessionIds.has("cell-a")).toBe(false);
    // ...and it is swallowed: a warm nobody asked to hear raises no alert.
    expect(getAlertsSnapshot()).toEqual([]);

    await settle(() => result.current.onSpeak("cell-a"));
    expect(timesRequested(units[0])).toBe(2);
    expect(played).toEqual([`blob:${units[0]}`]);
  });

  it("a newer utterance re-warms and reports preparing in between", async () => {
    const first = unitsOf(response(2))[0];
    const second = unitsOf(response(2, "Newer"))[0];
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(2));
    expect(result.current.preparingSessionIds.has("cell-a")).toBe(false);

    synth.hold(second);
    await emitUtterance("cell-a", "u-2", response(2, "Newer"));
    expect(result.current.preparingSessionIds.has("cell-a")).toBe(true);

    await settle(() => synth.release(second));
    expect(result.current.preparingSessionIds.has("cell-a")).toBe(false);
    expect(requestedTexts()).toEqual([first, second]);
  });

  it("a stale warm cannot report a re-warming cell ready", async () => {
    const first = unitsOf(response(2))[0];
    const second = unitsOf(response(2, "Newer"))[0];
    synth.hold(first);
    synth.hold(second);
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(2));
    await emitUtterance("cell-a", "u-2", response(2, "Newer"));
    expect(result.current.preparingSessionIds.has("cell-a")).toBe(true);

    // The abandoned warm finishing says nothing about the cell: what the click
    // would play is the NEWER utterance's first unit, still in flight.
    await settle(() => synth.release(first));
    expect(result.current.preparingSessionIds.has("cell-a")).toBe(true);

    await settle(() => synth.release(second));
    expect(result.current.preparingSessionIds.has("cell-a")).toBe(false);
  });

  it("an armed cell autoplays without a double synthesis", async () => {
    const units = unitsOf(response(3));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await settle(() => {
      result.current.cycleSpeechMode("cell-a"); // armed
      result.current.cycleSpeechMode("cell-a"); // autoplay
    });
    await emitUtterance("cell-a", "u-1", response(3));

    expect(played).toEqual([`blob:${units[0]}`]);
    expect(timesRequested(units[0])).toBe(1);
  });
});

/**
 * The cache keys on voice + text, so a cell whose project has its own voice
 * must be warmed and preloaded in THAT voice — any other one is a synthesis the
 * click never finds. The session list is seeded through the store's own fetch,
 * which is where `voiceForSession` places a cell in its project.
 */
describe("useSpeechHost — the session's project voice", () => {
  const EMMA = "en-US-EmmaMultilingualNeural";

  async function seedSession(id: string, project: string): Promise<void> {
    const session: SessionMeta = {
      id,
      name: id,
      project,
      cwd: `/srv/git/${project}`,
      pid: 4242,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const channelFetch = global.fetch;
    global.fetch = vi.fn(
      async () => ({ ok: true, status: 200, json: async () => [session] }) as Response,
    ) as unknown as typeof fetch;
    try {
      await refreshSessions();
    } finally {
      global.fetch = channelFetch;
    }
  }

  it("an arriving answer warms unit 0 in its project's voice", async () => {
    setProjectVoice("p", EMMA);
    await seedSession("cell-p", "p");
    const units = unitsOf(response(3));
    renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-p", "u-1", response(3));
    await emitUtterance("cell-q", "u-2", response(2, "Other"));

    expect(synth.requests).toEqual([
      { text: units[0], voice: EMMA, tier: "warm" },
      // A cell the tab cannot place in a project keeps the default voice.
      { text: unitsOf(response(2, "Other"))[0], voice: DEFAULT_SPEECH_VOICE, tier: "warm" },
    ]);
  });

  it("an armed cell preloads every later unit in its project's voice", async () => {
    setProjectVoice("p", EMMA);
    await seedSession("cell-p", "p");
    const units = unitsOf(response(4));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await settle(() => result.current.cycleSpeechMode("cell-p")); // armed
    await emitUtterance("cell-p", "u-1", response(4));

    expect([...requestedTexts()].sort()).toEqual([...units].sort());
    expect(new Set(synth.requests.map((request) => request.voice))).toEqual(new Set([EMMA]));

    // And the click that follows finds every unit in hand, in that voice.
    await settle(() => result.current.onSpeak("cell-p"));
    await endRun();
    expect(played).toEqual(units.map((unit) => `blob:${unit}`));
    for (const unit of units) expect(timesRequested(unit)).toBe(1);
  });
});

/**
 * `heard` means one thing and one thing only: the FINAL unit of the utterance
 * played to its end. Every other ending — a barge-in, a deliberate stop —
 * leaves the cell green, because something in it has still not been listened
 * to. `play()` resolves identically for all of them, so these
 * are the tests that catch an `await play(); markHeard()`.
 */
describe("useSpeechHost — heard is the end of the last unit", () => {
  it("heard is reached only when the last unit ends", async () => {
    const markdown = response(2);
    const units = unitsOf(markdown);
    // Fixture guard: two units, so a run that plays them both is a natural end.
    expect(prepare(markdown, { language: "en" }).units).toHaveLength(2);
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", markdown);
    await settle(() => result.current.onSpeak("cell-a"));
    expect(result.current.stateFor("cell-a")).toBe("speaking");

    // The first unit ending is not the end of the utterance.
    await endCurrentUnit();
    expect(result.current.stateFor("cell-a")).not.toBe("heard");
    expect(played).toEqual([`blob:${units[0]}`, `blob:${units[1]}`]);

    await endCurrentUnit();
    expect(result.current.stateFor("cell-a")).toBe("heard");
  });

  it("a barge-in leaves the interrupted cell ready, not heard", async () => {
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(2));
    await emitUtterance("cell-b", "u-2", response(2, "Other"));

    await settle(() => result.current.onSpeak("cell-a"));
    expect(result.current.stateFor("cell-a")).toBe("speaking");

    await settle(() => result.current.onSpeak("cell-b"));

    expect(result.current.stateFor("cell-a")).toBe("ready");
    expect(result.current.stateFor("cell-b")).toBe("speaking");
  });

  it("a user stop leaves the cell ready, not heard", async () => {
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(3));
    await settle(() => result.current.onSpeak("cell-a"));
    expect(result.current.stateFor("cell-a")).toBe("speaking");

    // The amendment's correction: a run the user cut short was NOT listened
    // to, so it lands exactly where a barge-in lands rather than in `heard`.
    await settle(() => result.current.onStop("cell-a"));

    expect(result.current.stateFor("cell-a")).toBe("ready");
  });
});

/**
 * A pause holds a run open on purpose — the run stays `pending`, the player
 * keeps naming the cell as its paused one, and `paused` outranks everything
 * else the channel could say. That is right until the agent answers again: the
 * arriving utterance is warmed but unreachable, because the control still shows
 * the play icon and routes the click to `onResume`, which continues the stale
 * answer. The user has to listen to the old answer to its end before the new
 * one is reachable at all.
 *
 * So an arriving utterance abandons a paused run exactly as a barge-in does —
 * the rule the neighbouring "a pause does not survive a barge-in" already
 * establishes, applied to the other way a run can be outranked.
 */
describe("useSpeechHost — a newer utterance abandons a paused run", () => {
  it("a newer utterance takes a paused cell out of the paused state", async () => {
    const newer = unitsOf(response(3, "Newer"))[0];
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(3));
    await clickControl(result.current, "cell-a");
    expect(result.current.stateFor("cell-a")).toBe("speaking");

    await clickControl(result.current, "cell-a");
    expect(result.current.stateFor("cell-a")).toBe("paused");

    // Held so the fall-through is observable as the two states it is: red
    // while the new answer's first unit synthesizes, then green.
    synth.hold(newer);
    await emitUtterance("cell-a", "u-2", response(3, "Newer"));
    expect(result.current.stateFor("cell-a")).toBe("preparing");

    await settle(() => synth.release(newer));
    expect(result.current.stateFor("cell-a")).toBe("ready");
  });

  it("playing a superseded paused cell starts the new utterance at unit 0", async () => {
    const stale = unitsOf(response(3));
    const newer = unitsOf(response(3, "Newer"));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(3));
    await clickControl(result.current, "cell-a");
    // Pause part-way through, so a resumed stale run would be audibly the
    // wrong thing rather than coincidentally the same first unit.
    await endCurrentUnit();
    expect(played).toEqual([`blob:${stale[0]}`, `blob:${stale[1]}`]);
    await clickControl(result.current, "cell-a");
    expect(result.current.stateFor("cell-a")).toBe("paused");

    await emitUtterance("cell-a", "u-2", response(3, "Newer"));

    played.length = 0;
    await clickControl(result.current, "cell-a");
    expect(played).toEqual([`blob:${newer[0]}`]);
  });

  /**
   * The other ordering, and the one a supersession evaluated only on an
   * utterance's FIRST sighting cannot serve: the newer answer lands while the
   * cell is still SPEAKING — so it is warmed, recorded, and the arrival effect
   * has already had its one look at it — and only THEN does the user pause. So
   * the condition has to be re-evaluated when the pause itself re-runs the
   * effect; behind the "already warmed" short-circuit the stale run is still
   * sitting there holding the cell when the click arrives, which is exactly the
   * hostage-taking the scenario forbids, reached the other way round.
   */
  it("a newer utterance that arrived while speaking still frees the cell once it is paused", async () => {
    const stale = unitsOf(response(3));
    const newer = unitsOf(response(3, "Newer"));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(3));
    await clickControl(result.current, "cell-a");
    // Part-way in, so a resumed stale run is audibly the wrong thing rather
    // than coincidentally the newer utterance's first unit.
    await endCurrentUnit();
    expect(played).toEqual([`blob:${stale[0]}`, `blob:${stale[1]}`]);

    // The answer arrives BEFORE the pause, while the cell is still speaking —
    // the arm this fix deliberately leaves alone.
    await emitUtterance("cell-a", "u-2", response(3, "Newer"));
    expect(result.current.stateFor("cell-a")).toBe("speaking");

    await clickControl(result.current, "cell-a");
    expect(result.current.stateFor("cell-a")).toBe("ready");

    played.length = 0;
    await clickControl(result.current, "cell-a");
    expect(played).toEqual([`blob:${newer[0]}`]);
  });

  it("supersession does not disarm the armed cell", async () => {
    const newer = unitsOf(response(3, "Newer"));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await settle(() => {
      result.current.cycleSpeechMode("cell-a"); // armed
      result.current.cycleSpeechMode("cell-a"); // autoplay
    });
    await emitUtterance("cell-a", "u-1", response(3));
    await clickControl(result.current, "cell-a");
    expect(result.current.stateFor("cell-a")).toBe("paused");

    await emitUtterance("cell-a", "u-2", response(3, "Newer"));

    // Arming is a standing preference, not a property of the run that was
    // abandoned. The armed cell still autoplays the answer that arrived.
    expect(result.current.speechModeOf("cell-a")).toBe("autoplay");
    expect(played[played.length - 1]).toBe(`blob:${newer[0]}`);
  });

  /**
   * The other two arms of the control's channel, pinned so the fix stays the
   * narrow one it is. A run the user is LISTENING to is not a run the user has
   * abandoned, so a second answer arriving mid-sentence changes nothing about
   * it — the contract's "exactly as before".
   */
  it("a newer utterance for a speaking cell leaves the run alone", async () => {
    const stale = unitsOf(response(3));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(3));
    await clickControl(result.current, "cell-a");
    expect(result.current.stateFor("cell-a")).toBe("speaking");

    await emitUtterance("cell-a", "u-2", response(3, "Newer"));

    expect(result.current.stateFor("cell-a")).toBe("speaking");
    expect(played).toEqual([`blob:${stale[0]}`]);
  });

  it("a newer utterance for an idle cell is unchanged", async () => {
    const newer = unitsOf(response(3, "Newer"))[0];
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(3));
    expect(result.current.stateFor("cell-a")).toBe("ready");

    synth.hold(newer);
    await emitUtterance("cell-a", "u-2", response(3, "Newer"));
    expect(result.current.stateFor("cell-a")).toBe("preparing");

    await settle(() => synth.release(newer));
    expect(result.current.stateFor("cell-a")).toBe("ready");
    // Nothing has been clicked, so nothing may have made a sound.
    expect(played).toEqual([]);
  });

  /**
   * Supersession is per SESSION, and the arrival effect walks every speakable
   * utterance in the panel — so an answer for a different terminal iterates
   * past the held run too. The session guard is the only thing keeping it off
   * a pause the user is holding in another cell, and a panel with two busy
   * terminals is the ordinary case rather than the exotic one.
   */
  it("a newer utterance for another cell leaves a paused cell paused", async () => {
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(3));
    await clickControl(result.current, "cell-a");
    await clickControl(result.current, "cell-a");
    expect(result.current.stateFor("cell-a")).toBe("paused");

    await emitUtterance("cell-b", "u-2", response(3, "Newer"));

    expect(result.current.stateFor("cell-a")).toBe("paused");
    expect(result.current.stateFor("cell-b")).toBe("ready");
  });
});

/**
 * The queue, seen from the host — the change the delta spec calls "a newer
 * utterance no longer supersedes a live run".
 *
 * Shipped behaviour dropped the answer that was playing the moment a newer one
 * arrived: the channel kept one utterance per session, so the arrival simply
 * overwrote it and the armed cell barged in on itself. Now the arrival goes
 * behind the run, and what happens when the run ends is the cell's own business:
 * an armed cell advances into the queue by itself, an unarmed one holds it.
 *
 * The one arm that does NOT queue is a PAUSED cell — the living spec's "a
 * paused cell does not hold the next answer hostage" — because a held run is
 * not a run anyone is listening to.
 */
describe("useSpeechHost — arrivals queue behind a live run", () => {
  it("a newer utterance queues behind a live run instead of superseding it", async () => {
    const stale = unitsOf(response(3));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(3));
    await clickControl(result.current, "cell-a");
    expect(result.current.stateFor("cell-a")).toBe("speaking");

    await emitUtterance("cell-a", "u-2", response(3, "Newer"));

    // The run is untouched — the unit that was playing is still the only one
    // that has played — and the answer is behind it rather than over it.
    expect(result.current.stateFor("cell-a")).toBe("speaking");
    expect(played).toEqual([`blob:${stale[0]}`]);
    const queue = result.current.queueFor("cell-a");
    expect(queue.current?.id).toBe("u-1");
    expect(queue.pending.map((waiting) => waiting.id)).toEqual(["u-2"]);
  });

  it("an armed cell auto-advances into the queue when the run ends", async () => {
    const stale = unitsOf(response(2));
    const newer = unitsOf(response(2, "Newer"));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await settle(() => {
      result.current.cycleSpeechMode("cell-a"); // armed
      result.current.cycleSpeechMode("cell-a"); // autoplay
    });
    await emitUtterance("cell-a", "u-1", response(2));
    expect(played).toEqual([`blob:${stale[0]}`]);

    await emitUtterance("cell-a", "u-2", response(2, "Newer"));
    expect(result.current.queueFor("cell-a").pending.map((w) => w.id)).toEqual(["u-2"]);

    await endCurrentUnit();
    await endCurrentUnit();

    // The last unit of u-1 ended, so u-1 is history and u-2 is speaking — with
    // no click anywhere, because the cell is armed.
    expect(played).toEqual([`blob:${stale[0]}`, `blob:${stale[1]}`, `blob:${newer[0]}`]);
    const queue = result.current.queueFor("cell-a");
    expect(queue.previous.map((step) => step.id)).toEqual(["u-1"]);
    expect(queue.current?.id).toBe("u-2");
    expect(queue.pending).toEqual([]);
    expect(result.current.stateFor("cell-a")).toBe("speaking");
  });

  it("an unarmed cell holds the queued utterance without speaking", async () => {
    const stale = unitsOf(response(2));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    // A click, not an arming: the run is the user's, and nothing about it says
    // the cell may start talking again on its own when it ends.
    await emitUtterance("cell-a", "u-1", response(2));
    await clickControl(result.current, "cell-a");
    await emitUtterance("cell-a", "u-2", response(2, "Newer"));

    await endCurrentUnit();
    await endCurrentUnit();

    expect(result.current.autoplaySessionIds).toEqual([]);
    expect(played).toEqual([`blob:${stale[0]}`, `blob:${stale[1]}`]);
    const queue = result.current.queueFor("cell-a");
    expect(queue.current?.id).toBe("u-2");
    expect(queue.previous.map((step) => step.id)).toEqual(["u-1"]);
    // Holding it, not hiding it: green, with the newer answer under the click.
    expect(result.current.stateFor("cell-a")).toBe("ready");
  });

  it("a paused cell is superseded, not held hostage", async () => {
    const stale = unitsOf(response(3));
    const newer = unitsOf(response(3, "Newer"));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(3));
    await clickControl(result.current, "cell-a");
    // Part-way in, so a resumed stale run would be audibly the wrong thing
    // rather than coincidentally the newer answer's first unit.
    await endCurrentUnit();
    expect(played).toEqual([`blob:${stale[0]}`, `blob:${stale[1]}`]);
    await clickControl(result.current, "cell-a");
    expect(result.current.stateFor("cell-a")).toBe("paused");

    await emitUtterance("cell-a", "u-2", response(3, "Newer"));

    // NOT queued behind the held run: the queue moves on to it, exactly as the
    // shipped behaviour did, and the held run is abandoned.
    const queue = result.current.queueFor("cell-a");
    expect(queue.current?.id).toBe("u-2");
    expect(queue.pending).toEqual([]);
    expect(result.current.stateFor("cell-a")).toBe("ready");

    played.length = 0;
    await clickControl(result.current, "cell-a");
    expect(played).toEqual([`blob:${newer[0]}`]);
  });

  /**
   * The other ordering of the same scenario: the answer landed while the cell
   * was still SPEAKING — so the queue took it, correctly — and only then did
   * the user pause. The pause is what releases it; otherwise the queued answer
   * would sit behind a run nobody is listening to until the user resumes it.
   */
  it("pausing a cell releases the answer queued behind it", async () => {
    const newer = unitsOf(response(3, "Newer"));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(3));
    await clickControl(result.current, "cell-a");
    await endCurrentUnit();
    await emitUtterance("cell-a", "u-2", response(3, "Newer"));
    expect(result.current.queueFor("cell-a").pending.map((w) => w.id)).toEqual(["u-2"]);

    await clickControl(result.current, "cell-a");

    expect(result.current.queueFor("cell-a").current?.id).toBe("u-2");
    expect(result.current.stateFor("cell-a")).toBe("ready");

    played.length = 0;
    await clickControl(result.current, "cell-a");
    expect(played).toEqual([`blob:${newer[0]}`]);
  });

  /**
   * The same release at queue DEPTH TWO, which is where "releases the answer
   * queued behind it" and "drains the queue" stop looking alike.
   *
   * The pause has to step the queue exactly ONE place — onto the oldest
   * waiting answer — and leave the rest waiting. The effect re-runs after its
   * own dispatch (the queue it read is part of its dependencies), so a guard
   * that only asks "is anything pending?" re-enters and advances again, and
   * again, until `pending` is empty. At depth one that is indistinguishable
   * from a single step; at depth two it silently discards every answer between
   * the held run and the newest one.
   */
  it("pausing a cell with two answers queued releases only the oldest", async () => {
    const newer = unitsOf(response(3, "Newer"));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(3));
    await clickControl(result.current, "cell-a");
    await endCurrentUnit();
    await emitUtterance("cell-a", "u-2", response(3, "Newer"));
    await emitUtterance("cell-a", "u-3", response(3, "Latest"));
    expect(result.current.queueFor("cell-a").pending.map((w) => w.id)).toEqual(["u-2", "u-3"]);

    await clickControl(result.current, "cell-a");

    const queue = result.current.queueFor("cell-a");
    // Arrival order intact: u-2 is what the cell is on, u-3 is still behind
    // it, and nothing was dropped on the way through.
    expect(queue.previous.map((step) => step.id)).toEqual(["u-1"]);
    expect(queue.current?.id).toBe("u-2");
    expect(queue.pending.map((w) => w.id)).toEqual(["u-3"]);
    expect(result.current.stateFor("cell-a")).toBe("ready");

    played.length = 0;
    await clickControl(result.current, "cell-a");
    expect(played).toEqual([`blob:${newer[0]}`]);
  });

  /**
   * Warming sits outside every concurrency bound in the feature. The player's
   * own bound (anytts' scheduler now) limits the units of the ONE run it is playing; the
   * host's warming loop fires a synthesis per warmable utterance with no await
   * and no limiter at all. With a full queue behind a live run that was seven
   * requests in flight, competing with the audio being listened to.
   *
   * The bound is the queue's reach: what is being spoken, and what the
   * transport would reach next. The rest are warmed as they move up.
   */
  it("a full five-deep queue warms two utterances, not seven", async () => {
    const words = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"];
    const firstUnitOf = (word: string): string => unitsOf(response(3, word))[0];
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(3, words[0]));
    await clickControl(result.current, "cell-a");
    expect(result.current.stateFor("cell-a")).toBe("speaking");

    for (let i = 1; i < words.length; i += 1) {
      await emitUtterance("cell-a", `u-${i + 1}`, response(3, words[i]));
    }

    // MAX_PENDING exactly: five answers waiting behind the one being spoken.
    const queue = result.current.queueFor("cell-a");
    expect(queue.current?.id).toBe("u-1");
    expect(queue.pending).toHaveLength(5);

    // Counted as first units, because that is what a warm IS. The live run's
    // later units are the player's cascade, which has its own limiter.
    const warmed = words.filter((word) => requestedTexts().includes(firstUnitOf(word)));
    expect(warmed).toEqual([words[0], words[1]]);
  });

  /**
   * The per-cell bound above is two. The PANEL bound is anytts' scheduler: every
   * arriving answer's unit 0 is asked for at once, on the `warm` tier, which the
   * library caps at two in flight behind the playing run. So the host owes it
   * the tier, and the red: a warm still queued with the library is an honest
   * red, since the cell IS waiting for its audio.
   */
  it("the panel warms every arriving answer on the warm tier, however many cells have one", async () => {
    const words = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel"];
    const firstUnitOf = (word: string): string => unitsOf(response(3, word))[0];
    // Every warm held open, so "in flight" is observable rather than instant.
    for (const word of words) synth.hold(firstUnitOf(word));

    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    for (let i = 0; i < words.length; i += 1) {
      await emitUtterance(`cell-${i}`, `u-${i}`, response(3, words[i]));
    }

    const warms = synth.requests.filter((request) =>
      words.some((word) => firstUnitOf(word) === request.text),
    );
    expect(warms.map((request) => request.text)).toEqual(words.map(firstUnitOf));
    expect(new Set(warms.map((request) => request.tier))).toEqual(new Set(["warm"]));
    // …and every one of the eight cells is reported preparing.
    expect(result.current.preparingSessionIds.size).toBe(words.length);

    await act(async () => {
      synth.release(firstUnitOf(words[0]));
      await drain();
    });
    expect(result.current.preparingSessionIds.has("cell-0")).toBe(false);

    // A FAILED warm clears the red too — the click pays for the synthesis
    // itself, which is how the user gets a retry.
    await act(async () => {
      synth.fail(firstUnitOf(words[2]));
      await drain();
    });
    expect(result.current.preparingSessionIds.has("cell-2")).toBe(false);
    expect(result.current.preparingSessionIds.size).toBe(words.length - 2);
  });
});

describe("useSpeechHost — pause and resume", () => {
  it("resumes a paused run where it was paused", async () => {
    const markdown = response(4);
    const units = unitsOf(markdown);
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", markdown);
    await clickControl(result.current, "cell-a");
    // Pause part-way in, so a run that restarted would be audibly wrong rather
    // than coincidentally the same first unit.
    await endCurrentUnit();
    expect(played).toEqual([`blob:${units[0]}`, `blob:${units[1]}`]);

    await clickControl(result.current, "cell-a");
    expect(result.current.stateFor("cell-a")).toBe("paused");

    const beforeResume = played.length;
    await clickControl(result.current, "cell-a");

    // The resume mechanism itself, pinned: the click re-issued `play()` on the
    // unit the element was still holding — unit 1 again, not a rewind to unit 0
    // and not a silent hand-off to the ladder. Without this assertion the test
    // passes on a `resume` that merely clears the paused flag, because the
    // harness fires `ended` by hand and the run would advance either way.
    expect(played.slice(beforeResume)).toEqual([`blob:${units[1]}`]);

    await endRun();

    expect(played.slice(0, beforeResume)).toEqual([`blob:${units[0]}`, `blob:${units[1]}`]);
    // It went on rather than starting over: unit 0 was played once, and the run
    // reached the last unit's end.
    expect(played.filter((src) => src === `blob:${units[0]}`)).toHaveLength(1);
    expect(played[played.length - 1]).toBe(`blob:${units[3]}`);
    expect(result.current.stateFor("cell-a")).toBe("heard");
  });
});

/**
 * The transport, seen from the host, now that the history is a list.
 *
 * The host is the half of `previous` / `next` that acts on the cursor the
 * reducer moved. Stepping BACK is navigation and deliberately silent — the
 * backlog can be skimmed without every step talking over the last — so what
 * these tests read out of a backward press is where the cursor landed, and
 * that it landed there quietly.
 *
 * Reading the wrong step is still the failure to guard against, and it is
 * still silent in the bad sense: while history was one slot, `previous` was
 * the only thing behind the cursor, so a careless port could not miss. With a
 * list it can, and the bar moves onto the wrong answer with nothing to say so.
 * `onNext` is silent too now, so every landing in this test is read out by the
 * play control — which is what makes each of them audible, and what keeps a
 * careless port from passing by landing somewhere quiet.
 */
describe("useSpeechHost — the transport walks the whole history", () => {
  it("lands the cursor on the answer a step back, without speaking it", async () => {
    const first = unitsOf(response(2, "First"));
    const second = unitsOf(response(2, "Second"));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    // Three answers, none of them played: u-3 is current, u-2 and u-1 are the
    // two steps of history behind it, newest first.
    await emitUtterance("cell-a", "u-1", response(2, "First"));
    await emitUtterance("cell-a", "u-2", response(2, "Second"));
    await emitUtterance("cell-a", "u-3", response(2, "Third"));
    expect(result.current.queueFor("cell-a").previous.map((step) => step.id)).toEqual([
      "u-2",
      "u-1",
    ]);

    // One step back is the answer immediately behind the cursor — and the
    // press is silent, so the play control is what reads the landing out.
    played.length = 0;
    await settle(() => result.current.onPrevious("cell-a"));
    expect(result.current.queueFor("cell-a").cursor).toBe(1);
    expect(played).toEqual([]);
    await clickControl(result.current, "cell-a");
    expect(played).toEqual([`blob:${second[0]}`]);
    await settle(() => result.current.onStop("cell-a"));

    // Two steps back is the one behind THAT — the press a one-step history
    // refused outright, and the press a careless port answers by landing on
    // `previous[0]` a second time.
    played.length = 0;
    await settle(() => result.current.onPrevious("cell-a"));
    expect(result.current.queueFor("cell-a").cursor).toBe(2);
    expect(played).toEqual([]);
    await clickControl(result.current, "cell-a");
    expect(played).toEqual([`blob:${first[0]}`]);
    await settle(() => result.current.onStop("cell-a"));

    // The oldest answer the cell holds: the cursor stops there rather than
    // falling off the end of the list.
    played.length = 0;
    await settle(() => result.current.onPrevious("cell-a"));
    expect(result.current.queueFor("cell-a").cursor).toBe(2);
    expect(played).toEqual([]);

    // Coming forward lands on what it comes back onto and stays quiet, exactly
    // as going back does — the symmetry is the point now. The play control is
    // what says which answer the step arrived at.
    played.length = 0;
    await settle(() => result.current.onNext("cell-a"));
    expect(result.current.queueFor("cell-a").cursor).toBe(1);
    expect(played).toEqual([]);
    await clickControl(result.current, "cell-a");
    expect(played).toEqual([`blob:${second[0]}`]);
  });

  /**
   * "A paused cell does not hold the next answer hostage" meets "a listener
   * already reading something older is not yanked out of it".
   *
   * The supersession effect asks one question — is the held run still the
   * utterance under the cursor — and it used to be answered for it by the
   * queue: an idle arrival reset the cursor to `current`, so a paused replay
   * of history was superseded along with everything else. The list-shaped
   * queue deliberately stopped doing that; the cursor follows its own
   * utterance down the history instead. So the held run is NOT stale, the
   * effect leaves it alone, and the arrival is one forward press away rather
   * than hostage to anything.
   *
   * Without this the effect would abandon a run the user had deliberately
   * stepped back to and paused, every time the agent answered again — which
   * is the very thing the change exists to stop.
   */
  it("a paused replay of history keeps its place when a newer answer arrives", async () => {
    const older = unitsOf(response(3, "Older"));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(3, "Older"));
    await emitUtterance("cell-a", "u-2", response(3, "Newer"));

    // Step back onto u-1 and pause part-way into it, so a run that was
    // abandoned here would be audibly gone rather than coincidentally right.
    // The step is silent now, so the play control is what starts the replay —
    // two presses where there used to be one, and the same state after them.
    await settle(() => result.current.onPrevious("cell-a"));
    await clickControl(result.current, "cell-a");
    await endCurrentUnit();
    expect(played).toEqual([`blob:${older[0]}`, `blob:${older[1]}`]);
    await clickControl(result.current, "cell-a");
    expect(result.current.stateFor("cell-a")).toBe("paused");

    const before = [...played];
    await emitUtterance("cell-a", "u-3", response(3, "Latest"));

    // The arrival took `current`, the history grew behind it, and the cursor
    // moved with its own utterance rather than being dragged to the front.
    const queue = result.current.queueFor("cell-a");
    expect(queue.current?.id).toBe("u-3");
    expect(queue.previous.map((step) => step.id)).toEqual(["u-2", "u-1"]);
    expect(queue.cursor).toBe(2);
    // Neither advanced nor stopped: the held run is what the cursor is on, so
    // there is nothing stale to abandon and nothing was spoken over it.
    expect(result.current.stateFor("cell-a")).toBe("paused");
    expect(played).toEqual(before);

    // And resuming continues the answer the user parked on.
    played.length = 0;
    await clickControl(result.current, "cell-a");
    expect(played).toEqual([`blob:${older[1]}`]);
  });

  /**
   * The same protection, reached from the other side: the release arm of the
   * supersession effect is fenced by `cursor === 0`, and that term is what
   * keeps a paused HISTORY replay out of it.
   *
   * The arm exists for a pause taken on `current` with answers waiting behind
   * it. A pause taken part-way into a replay is a different thing entirely —
   * the user stepped back on purpose and is holding an older answer — and it
   * satisfies every other condition the arm tests: the held run is still the
   * utterance under the cursor, and `pending` is non-empty because an answer
   * landed while the replay was speaking. Drop `cursor === 0` and the effect
   * steps the cursor forward out of the replay, the held run stops matching
   * what the cursor is on, and the next pass abandons it — the user's parked
   * answer silently gone, the cell moved on to something they did not ask for.
   *
   * What the pending answers do NOT get here is released: `holdingTheCursor`
   * is true, so the stop below returns as well and they wait for a `next`
   * press. That hole predates the list-shaped queue — see the
   * `TODO(follow-up)` on the guard — and keeping the replay is the behaviour
   * this test pins.
   */
  it("a paused replay of history is not stepped forward to release a queued answer", async () => {
    const older = unitsOf(response(3, "Older"));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(3, "Older"));
    await emitUtterance("cell-a", "u-2", response(3, "Newer"));

    // Step back onto u-1 and play part of it, so an abandoned run would be
    // audibly gone rather than coincidentally right. The step itself is silent;
    // the play control is what starts the replay.
    await settle(() => result.current.onPrevious("cell-a"));
    await clickControl(result.current, "cell-a");
    await endCurrentUnit();
    expect(played).toEqual([`blob:${older[0]}`, `blob:${older[1]}`]);

    // The answer lands while the replay is SPEAKING, so it queues behind it —
    // this is what makes `pending` non-empty at the moment of the pause.
    await emitUtterance("cell-a", "u-3", response(3, "Latest"));
    expect(result.current.queueFor("cell-a").pending.map((w) => w.id)).toEqual(["u-3"]);
    expect(result.current.queueFor("cell-a").cursor).toBe(1);

    const before = [...played];
    await clickControl(result.current, "cell-a");

    // Paused exactly where the user left it: the cursor did not move, the
    // queued answer is still queued, and nothing was spoken over the replay.
    expect(result.current.stateFor("cell-a")).toBe("paused");
    const queue = result.current.queueFor("cell-a");
    expect(queue.cursor).toBe(1);
    expect(queue.current?.id).toBe("u-2");
    expect(queue.previous.map((step) => step.id)).toEqual(["u-1"]);
    expect(queue.pending.map((w) => w.id)).toEqual(["u-3"]);
    expect(played).toEqual(before);

    // And resuming continues the answer the user parked on, not the newer one.
    played.length = 0;
    await clickControl(result.current, "cell-a");
    expect(played).toEqual([`blob:${older[1]}`]);
  });
});

/**
 * The snap back to the newest answer.
 *
 * `answerWaiting` releases a hold when an answer lands, and hands the surface
 * a `true` meaning *put the cursor back on the newest answer*. The cursor is
 * the queue's, so that half lands here — and it is a BODY MOVE, not a
 * transport press: the voice is reading whatever it was reading and must go on
 * reading it. `onNext` cannot serve, because it steps one place AND speaks.
 */
describe("useSpeechHost — the snap to the newest answer", () => {
  it("returns the cursor to the newest answer without speaking", async () => {
    const first = unitsOf(response(2, "First"));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(2, "First"));
    await emitUtterance("cell-a", "u-2", response(2, "Second"));
    await emitUtterance("cell-a", "u-3", response(2, "Third"));

    // Two steps back, and reading aloud — the state a hold is made in. The
    // steps are silent, so the play control is what puts the voice on the
    // answer the listener walked to.
    await settle(() => result.current.onPrevious("cell-a"));
    await settle(() => result.current.onPrevious("cell-a"));
    expect(result.current.queueFor("cell-a").cursor).toBe(2);
    await clickControl(result.current, "cell-a");
    expect(result.current.stateFor("cell-a")).toBe("speaking");

    played.length = 0;
    await settle(() => result.current.onNewestAnswer("cell-a"));

    // The body is back on the answer that just landed...
    expect(result.current.queueFor("cell-a").cursor).toBe(0);
    expect(utteranceUnderCursor(result.current.queueFor("cell-a"))?.id).toBe("u-3");

    // ...and NOTHING was spoken. A snap routed through `onNext` would have
    // started the answer it stepped onto, cutting off the sentence the
    // listener is in the middle of hearing.
    expect(played).toEqual([]);
    expect(result.current.stateFor("cell-a")).toBe("speaking");

    // The run in the element is still the one that was playing before the
    // snap: the OLDEST answer, two steps back, not the newest one the cursor
    // now sits on.
    await endCurrentUnit();
    expect(played).toEqual([`blob:${first[1]}`]);
  });

  it("changes nothing when the cursor is already on the newest answer", async () => {
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(2, "First"));
    await emitUtterance("cell-a", "u-2", response(2, "Second"));
    const before = result.current.queueFor("cell-a");
    expect(before.cursor).toBe(0);

    played.length = 0;
    await settle(() => result.current.onNewestAnswer("cell-a"));

    // Every arrival for a cell nobody stepped back in takes this path, so it
    // has to be free: the same queue object, and no sound.
    expect(result.current.queueFor("cell-a")).toBe(before);
    expect(played).toEqual([]);
  });
});

describe("useSpeechHost — the idle transport", () => {
  /** Puts a cell in autoplay: two clicks forward from off, the second the gesture. */
  async function autoplay(host: () => SpeechHost, sessionId: string): Promise<void> {
    await settle(() => {
      host().cycleSpeechMode(sessionId); // armed
      host().cycleSpeechMode(sessionId); // autoplay
    });
  }

  it("idle previous keeps the transport on the same cell", async () => {
    const answerA1 = response(1, "AlphaOne");
    const isSessionOpen = (): boolean => true;
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting, isSessionOpen }),
    );
    const host = (): SpeechHost => result.current;
    // The panel's open-cell test is handed through for `idleTransportTarget`,
    // whose closed-cell rule is pinned in `idleTransportTarget.test.ts`.
    expect(host().isSessionOpen).toBe(isSessionOpen);
    await autoplay(host, "cell-a");
    await autoplay(host, "cell-b");

    // A has a heard answer in its history and owes an unheard one: the second
    // answer autoplayed and the user stopped it.
    await emitUtterance("cell-a", "a-1", answerA1);
    await endRun();
    await emitUtterance("cell-a", "a-2", response(1, "AlphaTwo"));
    await settle(() => host().onStop("cell-a"));
    // B owes one too, and spoke last.
    await emitUtterance("cell-b", "b-1", response(1, "Bravo"));
    await settle(() => host().onStop("cell-b"));
    expect(host().lastSpokenSessionId).toBe("cell-b");
    expect(idleTransportTarget(host())).toBe("cell-a");

    // Stepping back lands A's cursor on the heard answer, so A is no longer
    // owed anything under it — and still the transport stays on A.
    await settle(() => host().onPrevious("cell-a"));
    expect(utteranceUnderCursor(host().queueFor("cell-a"))?.id).toBe("a-1");
    expect(host().oldestUnheardArrival("cell-a")).toBeNull();
    expect(idleTransportTarget(host())).toBe("cell-a");

    // And play speaks what the step landed on; the run spends the step.
    played.length = 0;
    await settle(() => host().onSpeak(idleTransportTarget(host()) ?? ""));
    expect(played).toEqual([`blob:${unitsOf(answerA1)[0]}`]);
    expect(host().steppedSessionId).toBeNull();
  });
});

describe("useSpeechHost — the voice's run events", () => {
  it("reports the voice starting, holding, continuing and falling silent", async () => {
    const events: SpeechRunEvent[] = [];
    const { result } = renderHook(() =>
      useSpeechHost({
        voiceFor: voiceForSession, languageFor,
        answerWaiting: storeAnswerWaiting,
        onRunChange: (event) => events.push(event),
      }),
    );
    const host = (): SpeechHost => result.current;

    await emitUtterance("cell-a", "a-1", response(2, "Alpha"));
    await settle(() => host().onSpeak("cell-a"));
    await settle(() => host().onPause("cell-a"));
    await settle(() => host().onResume("cell-a"));
    // A stop is an end; so is a stop taken while held, with no resume first.
    await settle(() => host().onStop("cell-a"));
    expect(events).toEqual([
      { type: "start", sessionId: "cell-a" },
      { type: "pause" },
      { type: "resume" },
      { type: "end" },
    ]);

    events.length = 0;
    await settle(() => host().onSpeak("cell-a"));
    await settle(() => host().onPause("cell-a"));
    await settle(() => host().onStop("cell-a"));
    expect(events).toEqual([
      { type: "start", sessionId: "cell-a" },
      { type: "pause" },
      { type: "end" },
    ]);
  });

  it("a barge-in and the queue's next answer move the voice without an end between", async () => {
    const events: SpeechRunEvent[] = [];
    const { result } = renderHook(() =>
      useSpeechHost({
        voiceFor: voiceForSession, languageFor,
        answerWaiting: storeAnswerWaiting,
        onRunChange: (event) => events.push(event),
      }),
    );
    const host = (): SpeechHost => result.current;
    await settle(() => {
      host().cycleSpeechMode("cell-b"); // armed
      host().cycleSpeechMode("cell-b"); // autoplay
    });

    await emitUtterance("cell-a", "a-1", response(1, "Alpha"));
    await emitUtterance("cell-c", "c-1", response(1, "Charlie"));
    await settle(() => host().onSpeak("cell-a"));
    // C barges in over A.
    await settle(() => host().onSpeak("cell-c"));
    // B answers while C speaks: queued, and spoken the moment C ends.
    await emitUtterance("cell-b", "b-1", response(1, "Bravo"));
    await endCurrentUnit();
    await endRun();

    expect(events).toEqual([
      { type: "start", sessionId: "cell-a" },
      { type: "start", sessionId: "cell-c" },
      { type: "start", sessionId: "cell-b" },
      { type: "end" },
    ]);
  });
});

describe("useSpeechHost — the speech-stopped alert", () => {
  beforeEach(() => {
    __resetAlertsForTests();
  });

  it("a refused start leaves the cell ready and raises no alert", async () => {
    // The browser refuses the start even though a gesture reached the element:
    // `unlocked` says a gesture happened, never that playback is permitted. A
    // refusal is not a natural end, so the cell is not heard — and it is
    // reported by the pip, not by an alert.
    // Only the audio is refused: the click's own source-less `unlock()` play
    // goes through, so a plain `mockRejectedValueOnce` would be spent on it.
    const play = vi.spyOn(HTMLMediaElement.prototype, "play");
    const harnessPlay = play.getMockImplementation();
    play.mockImplementation(function (this: HTMLMediaElement) {
      if (this.getAttribute("src")) {
        return Promise.reject(new DOMException("blocked", "NotAllowedError"));
      }
      return harnessPlay ? harnessPlay.call(this) : Promise.resolve();
    });
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", response(1, "Refused"));
    await settle(() => result.current.onSpeak("cell-a"));

    expect(result.current.stateFor("cell-a")).toBe("ready");
    expect(getAlertsSnapshot()).toEqual([]);
  });

  it("onError raises the kind-specific alert", async () => {
    // End to end: the TtsError anytts rejects with travels through the player
    // as the SpeechPlaybackError's `cause`, and the host words the alert by it.
    const markdown = response(1, "Refused");
    const [only] = unitsOf(markdown);
    synth.hold(only);
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

    await emitUtterance("cell-a", "u-1", markdown);
    await settle(() => result.current.onSpeak("cell-a"));
    await settle(() => synth.fail(only, new TtsError("rejected", "HTTP 403", { status: 403 })));

    expect(getAlertsSnapshot().map((alert) => [alert.kind, alert.title])).toEqual([
      ["error", "Speech stopped — the speech service refused the request."],
    ]);
    // Still a failed run: nothing was heard, so the pip keeps inviting the retry.
    expect(played).toEqual([]);
    expect(result.current.stateFor("cell-a")).toBe("ready");
  });
});

/**
 * The answer-waiting store reaches the host through a port: each transport
 * press is ONE call, reporting what only the host knows — the queue around the
 * cursor — and the port answers what the press did about the wave. The host
 * moves the cursor on `moved` and leaves it on `offWave` / `ontoWave`.
 *
 * The fake keeps its own state rather than delegating, so a host that still
 * read the terminal's store directly would not see what these tests set up.
 */
describe("useSpeechHost — the answerWaiting port", () => {
  type Call =
    | [method: "transportBack", sessionId: string, press: Record<string, boolean>]
    | [method: "transportForward", sessionId: string, press: Record<string, boolean>]
    | [method: "snapshot", sessionId: string];

  function recordingAnswerWaiting(waiting = false): { port: AnswerWaitingPort; calls: Call[] } {
    const calls: Call[] = [];
    const held = new Set<string>();
    const port: AnswerWaitingPort = {
      transport: () => {},
      transportBack: (sessionId, press) => {
        calls.push(["transportBack", sessionId, press]);
        if (waiting && !held.has(sessionId) && press.hasAnswerUnderCursor) {
          held.add(sessionId);
          return "offWave";
        }
        if (!press.hasOlderAnswer) return "none";
        held.add(sessionId);
        return "moved";
      },
      transportForward: (sessionId, press) => {
        calls.push(["transportForward", sessionId, press]);
        if (held.has(sessionId) && press.atNewest && press.pendingEmpty) {
          held.delete(sessionId);
          return "ontoWave";
        }
        return "moved";
      },
      snapshot: (sessionId) => {
        calls.push(["snapshot", sessionId]);
        return { waiting, pending: waiting };
      },
    };
    return { port, calls };
  }

  it("each transport press reaches the answerWaiting port once, with the queue around the cursor", async () => {
    const { port, calls } = recordingAnswerWaiting();
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: port }),
    );

    await emitUtterance("cell-a", "u-1", response(1, "First"));
    await emitUtterance("cell-a", "u-2", response(1, "Second"));
    calls.length = 0;

    // Back into history: an answer under the cursor and an older one behind.
    await settle(() => result.current.onPrevious("cell-a"));
    expect(calls).toEqual([
      ["transportBack", "cell-a", { hasAnswerUnderCursor: true, hasOlderAnswer: true }],
    ]);
    expect(result.current.queueFor("cell-a").cursor).toBe(1);

    // Forward from history: not at the newest answer, so the cursor moves.
    calls.length = 0;
    await settle(() => result.current.onNext("cell-a"));
    expect(calls).toEqual([
      ["transportForward", "cell-a", { atNewest: false, pendingEmpty: true }],
    ]);
    expect(result.current.queueFor("cell-a").cursor).toBe(0);

    // Forward from the newest answer: the step back onto the wave, no move.
    calls.length = 0;
    await settle(() => result.current.onNext("cell-a"));
    expect(calls).toEqual([
      ["transportForward", "cell-a", { atNewest: true, pendingEmpty: true }],
    ]);
    expect(result.current.queueFor("cell-a").cursor).toBe(0);
  });

  it("the port's answer drives the wave step exactly as the store did", async () => {
    // The body is handed over to the wave: the first press back lands on the
    // answer under the cursor and does not move the cursor.
    const onTheWave = recordingAnswerWaiting(true);
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: onTheWave.port }),
    );
    await emitUtterance("cell-a", "u-1", response(1, "First"));
    await emitUtterance("cell-a", "u-2", response(1, "Second"));

    await settle(() => result.current.onPrevious("cell-a"));
    expect(result.current.queueFor("cell-a").cursor).toBe(0);

    // Already held: the next press is an ordinary step into history.
    await settle(() => result.current.onPrevious("cell-a"));
    expect(result.current.queueFor("cell-a").cursor).toBe(1);

    // Not on the wave: the very first press steps.
    const offTheWave = recordingAnswerWaiting(false);
    const second = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: offTheWave.port }),
    );
    await emitUtterance("cell-b", "b-1", response(1, "First"));
    await emitUtterance("cell-b", "b-2", response(1, "Second"));

    await settle(() => second.result.current.onPrevious("cell-b"));
    expect(second.result.current.queueFor("cell-b").cursor).toBe(1);
  });
});

/**
 * The answer pane goes solid on the user's play press, from whichever surface
 * it came — so the host, which every surface calls, is where the press is
 * noted. A pause is not a press, and neither is autoplay starting a run.
 */
describe("useSpeechHost — play presses", () => {
  beforeEach(resetPlayPressesForTests);

  it("notes Play, Resume and Read from here for the cell pressed, never Pause", async () => {
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );
    await emitUtterance("cell-a", "u-1", response(3));

    await settle(() => result.current.onSpeak("cell-a"));
    expect(playPressCount("cell-a")).toBe(1);
    await settle(() => result.current.onPause("cell-a"));
    expect(playPressCount("cell-a")).toBe(1);
    await settle(() => result.current.onResume("cell-a"));
    expect(playPressCount("cell-a")).toBe(2);
    await settle(() => result.current.onJumpToUnit("cell-a", 2));
    expect(playPressCount("cell-a")).toBe(3);
    expect(playPressCount("cell-b")).toBe(0);
  });

  it("autoplay starting a run is not a press", async () => {
    const units = unitsOf(response(3));
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );
    await settle(() => {
      result.current.cycleSpeechMode("cell-a"); // armed
      result.current.cycleSpeechMode("cell-a"); // autoplay
    });
    await emitUtterance("cell-a", "u-1", response(3));
    expect(played).toEqual([`blob:${units[0]}`]);
    expect(playPressCount("cell-a")).toBe(0);
  });
});

/**
 * The voice decides the language every answer is prepared in. The host reads it
 * from its `languageFor` port at preparation time; nothing is detected from the
 * text and nothing is tallied across answers.
 */
describe("useSpeechHost — the voice language", () => {
  /** An answer with Polish diacritics and a code block between two sentences. */
  const polish = (n: number) =>
    `Zażółć gęślą jaźń, odpowiedź ${n}. Oto kod:\n\n\`\`\`ts\nconst x = ${n};\n\`\`\`\n\nI dalej po polsku.`;
  const ENGLISH = "Here is the answer. The code:\n\n```ts\nconst x = 1;\n```\n\nAnd that is all.";

  const renderHost = () =>
    renderHook(() =>
      useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    );

  /** Every unit's `lang`, and the cell's whole spoken text. */
  const preparedOf = (host: SpeechHost, sessionId: string) => {
    const units = host.unitsFor(sessionId);
    return {
      langs: [...new Set(units.map((unit) => unit.lang))],
      spoken: units.map((unit) => unit.text).join(" "),
    };
  };

  it("English voice prepares a Polish answer in English", async () => {
    setVoiceLanguage("en");
    const { result } = renderHost();

    await emitUtterance("cell-a", "a1", polish(1));

    const { langs, spoken } = preparedOf(result.current, "cell-a");
    expect(langs).toEqual(["en"]);
    expect(spoken).toContain("code block");
    expect(spoken).not.toContain("blok kodu");
  });

  it("Polish voice prepares an English answer in Polish", async () => {
    setVoiceLanguage("pl");
    const { result } = renderHost();

    await emitUtterance("cell-a", "a1", ENGLISH);

    const { langs, spoken } = preparedOf(result.current, "cell-a");
    expect(langs).toEqual(["pl"]);
    expect(spoken).toContain("blok kodu");
    expect(spoken).not.toContain("code block");
  });

  it("no vote: repeated Polish answers stay English under an English voice", async () => {
    setVoiceLanguage("en");
    const { result } = renderHost();

    for (const n of [1, 2, 3]) {
      await emitUtterance("cell-a", `a${n}`, polish(n), 1_000 * n);
      // Idle, so each arrival lands under the cursor.
      expect(utteranceUnderCursor(result.current.queueFor("cell-a"))?.id).toBe(`a${n}`);
      const { langs, spoken } = preparedOf(result.current, "cell-a");
      expect(langs).toEqual(["en"]);
      expect(spoken).toContain("code block");
    }
  });

  it("a voice change affects only later arrivals", async () => {
    setVoiceLanguage("en");
    const { result } = renderHost();

    await emitUtterance("cell-a", "a1", polish(1), 1_000);
    setVoiceLanguage("pl");
    await emitUtterance("cell-a", "a2", ENGLISH, 2_000);

    const second = preparedOf(result.current, "cell-a");
    expect(utteranceUnderCursor(result.current.queueFor("cell-a"))?.id).toBe("a2");
    expect(second.langs).toEqual(["pl"]);
    expect(second.spoken).toContain("blok kodu");

    // Back onto the first answer: it keeps the units it was prepared with.
    await settle(() => result.current.onPrevious("cell-a"));
    expect(utteranceUnderCursor(result.current.queueFor("cell-a"))?.id).toBe("a1");
    const first = preparedOf(result.current, "cell-a");
    expect(first.langs).toEqual(["en"]);
    expect(first.spoken).toContain("code block");
  });

  it("a new languageFor port is followed from the next arrival", async () => {
    // The port is read through a mirror synced in an effect: a host re-rendered
    // with a different function must ask the new one, not the first it saw.
    const { result, rerender } = renderHook(
      ({ port }: { port: (sessionId: string) => "pl" | "en" }) =>
        useSpeechHost({ voiceFor: voiceForSession, languageFor: port, answerWaiting: storeAnswerWaiting }),
      { initialProps: { port: (_sessionId: string): "pl" | "en" => "en" } },
    );

    await emitUtterance("cell-a", "a1", ENGLISH, 1_000);
    expect(preparedOf(result.current, "cell-a").langs).toEqual(["en"]);

    rerender({ port: () => "pl" });
    await emitUtterance("cell-a", "a2", ENGLISH, 2_000);

    expect(utteranceUnderCursor(result.current.queueFor("cell-a"))?.id).toBe("a2");
    const second = preparedOf(result.current, "cell-a");
    expect(second.langs).toEqual(["pl"]);
    expect(second.spoken).toContain("blok kodu");
  });

  it("an answer that arrives before its session is placed is read and played in the language the port gives once it answers", async () => {
    // The session list has not loaded yet: the port cannot place the session.
    let placed: "pl" | undefined;
    setVoiceLanguage(() => placed);
    const { result } = renderHost();

    await emitUtterance("cell-a", "a1", ENGLISH);
    // Read while unplaced: a provisional English preparation, so the bar has segments.
    expect(preparedOf(result.current, "cell-a").langs).toEqual(["en"]);

    // The list lands and places the session in a project with a Polish voice.
    placed = "pl";
    const read = preparedOf(result.current, "cell-a");
    expect(read.langs).toEqual(["pl"]);
    expect(read.spoken).toContain("blok kodu");

    await clickControl(result.current, "cell-a");
    expect(requestedTexts().some((text) => text.includes("blok kodu"))).toBe(true);
    expect(requestedTexts().some((text) => text.includes("code block"))).toBe(false);
  });

  it("an answer not yet placed is warmed only once a new port places it, in its language", async () => {
    const unplaced = (_sessionId: string): "pl" | "en" | undefined => undefined;
    const { result, rerender } = renderHook(
      ({ port }: { port: (sessionId: string) => "pl" | "en" | undefined }) =>
        useSpeechHost({ voiceFor: voiceForSession, languageFor: port, answerWaiting: storeAnswerWaiting }),
      { initialProps: { port: unplaced } },
    );

    await emitUtterance("cell-a", "a1", ENGLISH);
    // Not warmed in the provisional language: the warm is marked done by id,
    // so it would be the only one the answer ever got.
    expect(requestedTexts()).toEqual([]);

    // The session list lands; the host is handed a port that places the cell.
    await settle(() => rerender({ port: () => "pl" }));
    const polishUnits = prepare(ENGLISH, { language: "pl" }).units;
    expect(requestedTexts()).toEqual([polishUnits[0].text]);
    expect(result.current.unitsFor("cell-a")[0].lang).toBe("pl");
  });

  it("play from here after a voice change reads the units the answer was prepared with", async () => {
    setVoiceLanguage("en");
    const { result } = renderHost();

    await emitUtterance("cell-a", "a1", polish(1));
    const prepared = result.current.unitsFor("cell-a");
    expect(prepared.map((unit) => unit.text)).toEqual(
      prepare(polish(1), { language: "en" }).units.map((unit) => unit.text),
    );

    // Play from here indexes the answer's units through `unitsFor`; after the
    // switch it must still get the host's English preparation — the same
    // result, not a Polish re-preparation whose indexes name other units.
    setVoiceLanguage("pl");
    const after = result.current.unitsFor("cell-a");
    expect(after).toBe(prepared);
    expect(new Set(after.map((unit) => unit.lang))).toEqual(new Set(["en"]));
  });
});
