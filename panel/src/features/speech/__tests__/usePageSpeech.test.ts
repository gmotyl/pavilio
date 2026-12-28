/**
 * What page speech keeps and lets go of between plays, beyond what
 * `useSpeechHost.document.test.ts` pins: the scope of its stops, and that
 * nothing of a stopped page is left behind.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  emitUtterance,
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

function renderHost(): () => SpeechHost {
  const { result } = renderHook(() =>
    useSpeechHost({
      voiceFor: () => DEFAULT_SPEECH_VOICE,
      languageFor,
      answerWaiting: storeAnswerWaiting,
    }),
  );
  return () => result.current;
}

describe("usePageSpeech", () => {
  beforeEach(resetSpeechHarness);

  it("a page with nothing to say leaves another cell's run alone", async () => {
    const host = renderHost();
    await emitUtterance("cell-a", "a-1", response(2, "Cell"));
    await settle(() => host().onSpeak("cell-a"));

    await settle(() => host().speakDocument({ key: PAGE, text: "```\ncode only\n```" }));

    expect(host().speakingSessionId).toBe("cell-a");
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
