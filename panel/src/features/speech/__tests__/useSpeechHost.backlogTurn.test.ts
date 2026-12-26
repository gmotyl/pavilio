/**
 * The turn of an answer that waits behind its own cell's cut run. A run that
 * plays to its end moves its cell's queue on; one that is cut short does not,
 * so the turn has to bring the waiting answer under the cursor itself.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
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
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../pageCache", () => pageCacheMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());

import { docSpeechKey } from "../docKey";
import { type SpeechHost, type SpeechRunEvent, useSpeechHost } from "../useSpeechHost";
import { utteranceUnderCursor } from "../utteranceQueue";
import { DEFAULT_SPEECH_VOICE } from "../voices";
import { storeAnswerWaiting } from "./answerWaitingPort";

const PAGE = docSpeechKey("p/wiki/page.md");
/** What the element is given for a one-unit answer of this word. */
const audioOf = (word: string): string => `blob:${unitsOf(response(1, word))[0]}`;

describe("useSpeechHost — an answer waiting behind its own cell's cut run", () => {
  beforeEach(resetSpeechHarness);

  async function mountAutoplay(
    ...sessionIds: string[]
  ): Promise<{ host: () => SpeechHost; events: SpeechRunEvent[] }> {
    const events: SpeechRunEvent[] = [];
    const { result } = renderHook(() =>
      useSpeechHost({
        voiceFor: () => DEFAULT_SPEECH_VOICE,
        languageFor,
        answerWaiting: storeAnswerWaiting,
        onRunChange: (event) => events.push(event),
      }),
    );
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

  it("speaks after the run it waited behind could not be synthesized", async () => {
    const { host } = await mountAutoplay("cell-a");
    const [first] = unitsOf(response(1, "First"));
    synth.hold(first);
    await answer("cell-a", "a-1", "First", 1);
    await answer("cell-a", "a-2", "Second", 2);
    await settle(() => synth.fail(first));
    await endRun();

    expect(played).toEqual([audioOf("Second")]);
    expect([...host().heardFor("cell-a")]).toEqual(["a-2"]);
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
