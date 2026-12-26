/**
 * The turn of an answer that waits behind its own cell's cut run. A run that
 * plays to its end moves its cell's queue on; one that another cell or a page
 * cut short does not, so the turn has to bring the waiting answer under the
 * cursor itself. It may in that case only: any other step is the user's.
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
  settle,
  synth,
  synthMock,
  unitsOf,
  useWebSocketMock,
  ws,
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
import { __resetAlertsForTests, getAlertsSnapshot } from "../../alerts/store";
import { docSpeechKey } from "../docKey";
import { unplayedSinceLastPlayed } from "../unreadAnswers";
import { type SpeechHost, type SpeechRunEvent, useSpeechHost } from "../useSpeechHost";
import { utteranceUnderCursor } from "../utteranceQueue";
import { DEFAULT_SPEECH_VOICE } from "../voices";
import { storeAnswerWaiting } from "./answerWaitingPort";

const PAGE = docSpeechKey("p/wiki/page.md");
/** What the element is given for a one-unit answer of this word. */
const audioOf = (word: string): string => `blob:${unitsOf(response(1, word))[0]}`;

/** Runs after the host's own effects of a commit, so before the step they took has rendered. */
const afterCommit: { current: ((host: SpeechHost) => void) | null } = { current: null };

/** A reconnect whose catch-up finds this answer. */
async function recover(sessionId: string, id: string, word: string, at: number): Promise<void> {
  const utterances = [{ id, sessionId, text: response(1, word), at }];
  global.fetch = vi.fn(
    async () => ({ ok: true, json: async () => ({ utterances }) }) as Response,
  ) as unknown as typeof fetch;
  await act(async () => {
    for (const listener of [...listeners]) listener({ ...REALTIME_RECONNECT_FRAME });
    await drain();
  });
}

describe("useSpeechHost — an answer waiting behind its own cell's cut run", () => {
  beforeEach(() => {
    resetSpeechHarness();
    listeners.clear();
    afterCommit.current = null;
    __resetAlertsForTests();
  });

  async function mountAutoplay(
    ...sessionIds: string[]
  ): Promise<{ host: () => SpeechHost; events: SpeechRunEvent[] }> {
    const events: SpeechRunEvent[] = [];
    const { result } = renderHook(() => {
      const speech = useSpeechHost({
        voiceFor: () => DEFAULT_SPEECH_VOICE,
        languageFor,
        answerWaiting: storeAnswerWaiting,
        onRunChange: (event) => events.push(event),
      });
      useEffect(() => afterCommit.current?.(speech));
      return speech;
    });
    for (const sessionId of sessionIds) {
      await settle(() => {
        result.current.cycleSpeechMode(sessionId); // armed
        result.current.cycleSpeechMode(sessionId); // autoplay
      });
    }
    return { host: () => result.current, events };
  }

  const answer = (sessionId: string, id: string, word: string, at: number): Promise<void> =>
    emitUtterance(sessionId, id, response(1, word), at);
  const underId = (host: SpeechHost, sessionId: string): string | undefined =>
    utteranceUnderCursor(host.queueFor(sessionId))?.id;

  it("speaks after a manual play of another cell cut the run it waited behind", async () => {
    const { host, events } = await mountAutoplay("cell-a");
    await answer("cell-c", "c-1", "Manual", 1);
    await answer("cell-a", "a-1", "First", 2);
    await answer("cell-a", "a-2", "Second", 3);

    await settle(() => host().onSpeak("cell-c"));
    await endRun();

    expect(played).toEqual(["First", "Manual", "Second"].map(audioOf));
    expect(underId(host(), "cell-a")).toBe("a-2");
    // The run that was cut is one step back, and still not heard.
    expect(host().queueFor("cell-a").previous.map(({ id }) => id)).toEqual(["a-1"]);
    expect([...host().heardFor("cell-a")]).toEqual(["a-2"]);
    // The voice moved on; it never fell silent in between.
    expect(events.map(({ type }) => type)).toEqual(["start", "start", "start", "end"]);
  });

  it("speaks after a page cut the run it waited behind", async () => {
    const { host } = await mountAutoplay("cell-a");
    await answer("cell-a", "a-1", "First", 1);
    await answer("cell-a", "a-2", "Second", 2);

    await settle(() => host().speakDocument({ key: PAGE, text: response(1, "Page") }));
    await endRun();

    expect(played).toEqual(["First", "Page", "Second"].map(audioOf));
  });

  it("every answer waiting behind the cut run is spoken, in arrival order across cells", async () => {
    const { host } = await mountAutoplay("cell-a", "cell-b");
    await answer("cell-c", "c-1", "Manual", 1);
    await answer("cell-a", "a-1", "First", 2);
    await answer("cell-a", "a-2", "Second", 3);
    await answer("cell-b", "b-1", "Other", 4);
    await answer("cell-a", "a-3", "Third", 5);

    await settle(() => host().onSpeak("cell-c"));
    await endRun();

    expect(played).toEqual(["First", "Manual", "Second", "Other", "Third"].map(audioOf));
  });

  it("a newer answer under the cursor speaks, and the one it overtook stays silent", async () => {
    const { host } = await mountAutoplay("cell-a");
    await answer("cell-c", "c-1", "Manual", 1);
    await answer("cell-a", "a-1", "First", 2);
    await answer("cell-a", "a-2", "Second", 3);
    await settle(() => host().onSpeak("cell-c"));
    // The cell is idle by now, so this one takes the cursor over the backlog.
    await answer("cell-a", "a-3", "Third", 4);
    await endRun();

    expect(played).toEqual(["First", "Manual", "Third"].map(audioOf));
  });

  it("an answer landing in the same batch as the end of the run that cut it speaks instead", async () => {
    const { host } = await mountAutoplay("cell-a");
    await answer("cell-c", "c-1", "Manual", 1);
    await answer("cell-a", "a-1", "First", 2);
    await answer("cell-a", "a-2", "Second", 3);
    await settle(() => host().onSpeak("cell-c"));
    await settle(() => {
      elements[elements.length - 1].dispatchEvent(new Event("ended"));
      ws.emit({ type: "speech-utterance", id: "a-3", sessionId: "cell-a", text: response(1, "Third"), at: 4 });
    });

    expect(played).toEqual(["First", "Manual", "Third"].map(audioOf));
    expect(underId(host(), "cell-a")).toBe("a-3");
  });

  it("the voice's end is reported once when the stepped cell leaves autoplay before it speaks", async () => {
    const { host, events } = await mountAutoplay("cell-a");
    await answer("cell-c", "c-1", "Manual", 1);
    await answer("cell-a", "a-1", "First", 2);
    await answer("cell-a", "a-2", "Second", 3);
    await settle(() => host().onSpeak("cell-c"));
    afterCommit.current = (committed) => {
      if (committed.speakingSessionId !== null) return;
      afterCommit.current = null;
      committed.cycleSpeechMode("cell-a");
    };
    await endRun();

    expect(afterCommit.current).toBeNull();
    // The step went out, and no run followed it.
    expect(underId(host(), "cell-a")).toBe("a-2");
    expect(played).toEqual(["First", "Manual"].map(audioOf));
    expect(events.map(({ type }) => type)).toEqual(["start", "start", "end"]);
  });

  describe("drops the turn, as before, when", () => {
    it("the cut run was replayed in its own cell, and the browser refused that", async () => {
      const { host } = await mountAutoplay("cell-a");
      await answer("cell-a", "a-1", "First", 1);
      await answer("cell-a", "a-2", "Second", 2);
      vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new Error("refused"));
      await settle(() => host().onSpeak("cell-a"));

      expect(played).toEqual([audioOf("First")]);
      expect(underId(host(), "cell-a")).toBe("a-1");
    });

    it("the user stepped away from the cut run: Next speaks nothing", async () => {
      const { host } = await mountAutoplay("cell-a");
      await answer("cell-c", "c-1", "Manual", 1);
      await answer("cell-a", "a-0", "Oldest", 2);
      await endRun();
      await answer("cell-a", "a-1", "First", 3);
      await settle(() => host().onPrevious("cell-a"));
      await answer("cell-a", "a-2", "Second", 4);
      await settle(() => host().onSpeak("cell-c"));
      await endRun();
      await settle(() => host().onNext("cell-a"));

      expect(played).toEqual(["Oldest", "First", "Manual"].map(audioOf));
      expect(underId(host(), "cell-a")).toBe("a-1");
    });

    it.each(["cut", "paused"])("the run was a replay from the history, %s: Next speaks nothing", async (how) => {
      const { host } = await mountAutoplay("cell-a");
      await answer("cell-c", "c-1", "Manual", 1);
      await answer("cell-a", "a-0", "Oldest", 2);
      await endRun();
      await answer("cell-a", "a-1", "First", 3);
      await endRun();
      await settle(() => host().onPrevious("cell-a"));
      await settle(() => host().onSpeak("cell-a"));
      await answer("cell-a", "a-2", "Second", 4);
      if (how === "cut") {
        await settle(() => host().onSpeak("cell-c"));
        await endRun();
      } else {
        await settle(() => host().onPause("cell-a"));
      }
      const before = [...played];
      await settle(() => host().onNext("cell-a"));

      expect(played).toEqual(before);
      expect(underId(host(), "cell-a")).toBe("a-1");
    });

    it("a recovered answer took the cursor", async () => {
      const { host } = await mountAutoplay("cell-a");
      await answer("cell-c", "c-1", "Manual", 1);
      await answer("cell-a", "a-1", "First", 2);
      await answer("cell-a", "a-2", "Second", 3);
      await settle(() => host().onSpeak("cell-c"));
      await recover("cell-a", "a-r", "Recovered", 4);
      await endRun();

      expect(played).toEqual(["First", "Manual"].map(audioOf));
      expect(underId(host(), "cell-a")).toBe("a-r");
      expect(unplayedSinceLastPlayed(host().queueFor("cell-a"), host().heardFor("cell-a"))).toBe(3);
    });

    it("a recovered answer is snapped to from the history", async () => {
      const { host } = await mountAutoplay("cell-a");
      await answer("cell-c", "c-1", "Manual", 1);
      await answer("cell-a", "a-0", "Oldest", 2);
      await endRun();
      await answer("cell-a", "a-1", "First", 3);
      await settle(() => host().onPrevious("cell-a"));
      await answer("cell-a", "a-2", "Second", 4);
      await settle(() => host().onSpeak("cell-c"));
      await endRun();
      await recover("cell-a", "a-r", "Recovered", 5);
      await settle(() => host().onNewestAnswer("cell-a"));

      expect(played).toEqual(["Oldest", "First", "Manual"].map(audioOf));
      expect(underId(host(), "cell-a")).toBe("a-r");
    });

    it("the run was stopped", async () => {
      const { host } = await mountAutoplay("cell-a");
      await answer("cell-a", "a-1", "First", 1);
      await answer("cell-a", "a-2", "Second", 2);
      await settle(() => host().onStop("cell-a"));

      expect(played).toEqual([audioOf("First")]);
      expect(underId(host(), "cell-a")).toBe("a-1");
    });

    it("the run failed: one alert, and the cell keeps inviting the retry", async () => {
      const { host } = await mountAutoplay("cell-a");
      const words = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth"];
      for (const word of words) synth.hold(unitsOf(response(1, word))[0]);
      for (const [index, word] of words.entries()) {
        await answer("cell-a", `a-${index + 1}`, word, index + 1);
      }
      // A unit asked for later than its hold is failed once it is asked for.
      for (const word of words) {
        await settle(() => {
          try {
            synth.fail(unitsOf(response(1, word))[0]);
          } catch {
            // Never asked for: its answer had no run and no warm.
          }
        });
      }

      expect(played).toEqual([]);
      expect(getAlertsSnapshot()).toHaveLength(1);
      expect(underId(host(), "cell-a")).toBe("a-1");
      expect(host().stateFor("cell-a")).toBe("ready");
    });

    it("the run played out onto a recovered answer", async () => {
      const { host } = await mountAutoplay("cell-a");
      await answer("cell-a", "a-1", "First", 1);
      await recover("cell-a", "a-r", "Recovered", 2);
      await answer("cell-a", "a-2", "Second", 3);
      await endRun();

      expect(played).toEqual([audioOf("First")]);
      expect(underId(host(), "cell-a")).toBe("a-r");
    });
  });

  it("a cursor the user parked in the history stays there", async () => {
    const { host } = await mountAutoplay("cell-a");
    await answer("cell-c", "c-1", "Manual", 1);
    await answer("cell-a", "a-0", "Oldest", 2);
    await endRun();
    await answer("cell-a", "a-1", "First", 3);
    await answer("cell-a", "a-2", "Second", 4);
    await settle(() => host().onPrevious("cell-a"));
    await settle(() => host().onSpeak("cell-c"));
    await endRun();

    expect(played).toEqual(["Oldest", "First", "Manual"].map(audioOf));
    expect(underId(host(), "cell-a")).toBe("a-0");
  });
});
