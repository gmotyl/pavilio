/**
 * What page speech keeps and lets go of between plays, beyond what
 * `useSpeechHost.document.test.ts` pins: the scope of its stops, and that
 * nothing of a stopped page is left behind.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  emitUtterance,
  endRun,
  languageFor,
  pageCache,
  pageCacheMock,
  played,
  resetSpeechHarness,
  response,
  settle,
  synth,
  synthMock,
  unitsOf,
  unlocks,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../pageCache", () => pageCacheMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());

import { docSpeechKey } from "../docKey";
import { createPreparations } from "../preparations";
import type { Utterance } from "../types";
import { usePageSpeech } from "../usePageSpeech";
import { type SpeechHost, useSpeechHost } from "../useSpeechHost";
import { DEFAULT_SPEECH_VOICE } from "../voices";
import { storeAnswerWaiting } from "./answerWaitingPort";

const PAGE = docSpeechKey("p/wiki/page.md");

/** The keys the host said it forgot, in order. */
const forgotten = vi.fn<(key: string) => void>();

function renderHost(): () => SpeechHost {
  const { result } = renderHook(() =>
    useSpeechHost({
      voiceFor: () => DEFAULT_SPEECH_VOICE,
      languageFor,
      answerWaiting: storeAnswerWaiting,
      onPageForgotten: forgotten,
    }),
  );
  return () => result.current;
}

/** The signal of every synthesis the host asked for the page: its warm and its preloads. */
const pageSyntheses = (page = PAGE): Array<AbortSignal | undefined> =>
  pageCache.pageAudio.mock.calls
    .filter(([key, , options]) => key === page && (options?.tier === "warm" || options?.tier === "preload"))
    .map(([, , options]) => options?.signal);

/** What a page's run leaves behind when it ends: nothing. */
function expectForgotten(host: () => SpeechHost): void {
  expect(forgotten.mock.calls).toEqual([[PAGE]]);
  expect(pageSyntheses().length).toBeGreaterThan(0);
  expect(pageSyntheses().every((signal) => signal?.aborted === true)).toBe(true);
  expect(host().unitsFor(PAGE)).toEqual([]);
  expect(host().preparingSessionIds.has(PAGE)).toBe(false);
}

describe("usePageSpeech", () => {
  beforeEach(() => {
    resetSpeechHarness();
    forgotten.mockClear();
  });

  it("a page with nothing to say leaves another cell's run alone", async () => {
    const host = renderHost();
    await emitUtterance("cell-a", "a-1", response(2, "Cell"));
    await settle(() => host().onSpeak("cell-a"));

    await settle(() => host().speakDocument({ key: PAGE, text: "```\ncode only\n```" }));

    expect(host().speakingSessionId).toBe("cell-a");
  });

  it("a page with nothing to say is forgotten: no run will ever end for it", async () => {
    const host = renderHost();

    await settle(() => host().speakDocument({ key: PAGE, text: "```\ncode only\n```" }));

    expect(host().speakingSessionId).toBeNull();
    expect(forgotten.mock.calls).toEqual([[PAGE]]);
  });

  it("a page replayed with nothing to say is forgotten once", async () => {
    const host = renderHost();
    await settle(() => host().speakDocument({ key: PAGE, text: response(2, "Page") }));

    await settle(() => host().speakDocument({ key: PAGE, text: "```\ncode only\n```" }));

    expect(host().speakingSessionId).toBeNull();
    expectForgotten(host);
  });

  it("a play spends its gesture on the element", async () => {
    const host = renderHost();
    await settle(() => host().speakDocument({ key: PAGE, text: response(2, "Page") }));
    expect(unlocks).toHaveLength(1);
  });

  it("a start unit that is no number warms and plays unit 0", async () => {
    const text = response(3, "Page");
    const host = renderHost();
    await settle(() => host().speakDocument({ key: PAGE, text, startUnit: Number.NaN }));

    const first = unitsOf(text)[0];
    expect(synth.requests[0]).toMatchObject({ text: first, tier: "warm" });
    expect(played).toEqual([`blob:${first}`]);
  });

  it("a page stopped while warming warms afresh, and shows it, on its next play", async () => {
    const text = response(2, "Page");
    synth.hold(unitsOf(text)[0]);
    const host = renderHost();
    await settle(() => host().speakDocument({ key: PAGE, text }));
    await settle(() => host().stopDocument(PAGE));
    expect(host().preparingSessionIds.has(PAGE)).toBe(false);

    await settle(() => host().speakDocument({ key: PAGE, text }));
    expect(host().preparingSessionIds.has(PAGE)).toBe(true);
  });

  it("a page stopped while its list is out is not pruned", async () => {
    let landList: () => void = () => {};
    pageCache.loadPageList.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (landList = () => resolve(true))),
    );
    const host = renderHost();
    await settle(() => host().speakDocument({ key: PAGE, text: response(2, "Page") }));
    await settle(() => host().stopDocument(PAGE));
    await settle(() => landList());

    expect(pageCache.prunePage).not.toHaveBeenCalled();
  });

  it("a page that plays to its end is forgotten", async () => {
    const host = renderHost();
    await settle(() => host().speakDocument({ key: PAGE, text: response(2, "Page") }));
    expect(host().speakingSessionId).toBe(PAGE);
    expect(forgotten).not.toHaveBeenCalled();

    await endRun();

    expect(host().speakingSessionId).toBeNull();
    expectForgotten(host);
  });

  it("a cell barging in ends the page's run and forgets the page", async () => {
    const answer = response(2, "Cell");
    const host = renderHost();
    await emitUtterance("cell-a", "a-1", answer);
    await settle(() => host().speakDocument({ key: PAGE, text: response(2, "Page") }));

    await settle(() => host().onSpeak("cell-a"));

    expectForgotten(host);
    // The cell that took the voice keeps it.
    expect(host().speakingSessionId).toBe("cell-a");
    expect(played.at(-1)).toBe(`blob:${unitsOf(answer)[0]}`);
  });

  it("another page taking the voice forgets the first and keeps the second", async () => {
    const other = docSpeechKey("p/wiki/other.md");
    const host = renderHost();
    await settle(() => host().speakDocument({ key: PAGE, text: response(2, "Page") }));

    await settle(() => host().speakDocument({ key: other, text: response(2, "Other") }));

    expectForgotten(host);
    expect(host().speakingSessionId).toBe(other);
    expect(host().unitsFor(other)).toHaveLength(2);
    expect(pageSyntheses(other).length).toBeGreaterThan(0);
    expect(pageSyntheses(other).some((signal) => signal?.aborted)).toBe(false);
  });

  it("pausing a page keeps its synthesis going", async () => {
    const host = renderHost();
    await settle(() => host().speakDocument({ key: PAGE, text: response(2, "Page") }));

    await settle(() => host().onPause(PAGE));

    expect(host().pausedSessionId).toBe(PAGE);
    expect(forgotten).not.toHaveBeenCalled();
    expect(pageSyntheses().length).toBeGreaterThan(0);
    expect(pageSyntheses().some((signal) => signal?.aborted)).toBe(false);
    expect(host().unitsFor(PAGE)).toHaveLength(2);
  });

  it("stopping a page that has no run still forgets it", async () => {
    const host = renderHost();
    await emitUtterance("cell-a", "a-1", response(2, "Cell"));
    await settle(() => host().onSpeak("cell-a"));

    await settle(() => host().stopDocument(PAGE));

    expect(forgotten.mock.calls).toEqual([[PAGE]]);
    expect(host().speakingSessionId).toBe("cell-a");
  });

  it("a page stopped by its viewer is forgotten once", async () => {
    const host = renderHost();
    await settle(() => host().speakDocument({ key: PAGE, text: response(2, "Page") }));

    await settle(() => host().stopDocument(PAGE));

    expect(host().speakingSessionId).toBeNull();
    expectForgotten(host);
  });

  it("keeps no preparation of a page whose run ended", () => {
    const preparations = createPreparations();
    const landed: Utterance[] = [];
    type Input = Parameters<typeof usePageSpeech>[0];
    const { result } = renderHook(() =>
      usePageSpeech({
        channel: {
          arriveLocal: (utterance) => landed.push(utterance),
          drop: () => {},
        } as Partial<Input["channel"]> as Input["channel"],
        languageOf: () => "en",
        preparations,
        speakUtterance: () => {},
        store: { dispatch: () => {} } as Partial<Input["store"]> as Input["store"],
        unlock: () => {},
      }),
    );
    const heldIds = () => landed.filter(({ id }) => preparations.held(id)).map(({ text }) => text);

    result.current.speakDocument({ key: PAGE, text: "Some text." });
    result.current.runChanged({ type: "start", sessionId: PAGE });
    result.current.runChanged({ type: "pause" });
    expect(heldIds()).toEqual(["Some text."]);
    result.current.runChanged({ type: "end" });
    expect(heldIds()).toEqual([]);
  });

  it("keeps no preparation of a page that was edited or stopped", () => {
    const preparations = createPreparations();
    const landed: Utterance[] = [];
    type Input = Parameters<typeof usePageSpeech>[0];
    const { result } = renderHook(() =>
      usePageSpeech({
        channel: {
          arriveLocal: (utterance) => landed.push(utterance),
          drop: () => {},
        } as Partial<Input["channel"]> as Input["channel"],
        languageOf: () => "en",
        preparations,
        speakUtterance: () => {},
        store: { dispatch: () => {} } as Partial<Input["store"]> as Input["store"],
        unlock: () => {},
      }),
    );
    const heldIds = () => landed.filter(({ id }) => preparations.held(id)).map(({ text }) => text);

    result.current.speakDocument({ key: PAGE, text: "Old text." });
    expect(heldIds()).toEqual(["Old text."]);
    result.current.speakDocument({ key: PAGE, text: "New text." });
    expect(heldIds()).toEqual(["New text."]);
    result.current.stopDocument(PAGE);
    expect(heldIds()).toEqual([]);
  });

  it("a page run is whole", () => {
    const speakUtterance = vi.fn();
    type Input = Parameters<typeof usePageSpeech>[0];
    const { result } = renderHook(() =>
      usePageSpeech({
        channel: { arriveLocal: () => {}, drop: () => {} } as Partial<Input["channel"]> as Input["channel"],
        languageOf: () => "en",
        preparations: createPreparations(),
        speakUtterance,
        store: { dispatch: () => {} } as Partial<Input["store"]> as Input["store"],
        unlock: () => {},
      }),
    );
    result.current.speakDocument({ key: PAGE, text: "One.\n\n## 80/20\n\nShort.", startUnit: 1 });

    expect(speakUtterance.mock.calls).toEqual([
      [PAGE, expect.objectContaining({ sessionId: PAGE }), "whole", 1],
    ]);
  });
});
