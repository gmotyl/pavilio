/**
 * How long the host keeps a prepared answer: as long as its cell's queue can
 * reach it. The real preparations, observed through the factory the host calls.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import {
  emitUtterance,
  languageFor,
  played,
  resetSpeechHarness,
  response,
  settle,
  synthMock,
  unitsOf,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());

const made = vi.hoisted(() => [] as import("../preparations").Preparations[]);
vi.mock("../preparations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../preparations")>();
  return {
    ...actual,
    createPreparations: () => {
      const preparations = actual.createPreparations();
      made.push(preparations);
      return preparations;
    },
  };
});

import { useSpeechHost } from "../useSpeechHost";
import { MAX_PREVIOUS } from "../utteranceQueue";
import { DEFAULT_SPEECH_VOICE } from "../voices";
import { storeAnswerWaiting } from "./answerWaitingPort";

beforeEach(() => {
  resetSpeechHarness();
  made.length = 0;
});

it("keeps only the prepared answers a cell's queue still holds", async () => {
  const { result } = renderHook(() =>
    useSpeechHost({
      voiceFor: () => DEFAULT_SPEECH_VOICE,
      languageFor,
      answerWaiting: storeAnswerWaiting,
    }),
  );
  const ids = Array.from({ length: 20 }, (_, index) => `a-${index}`);
  for (const [at, id] of ids.entries()) {
    await emitUtterance("cell-a", id, response(2, `Answer ${id}`), at + 1);
  }

  const kept = ids.filter((id) => made.some((preparations) => preparations.held(id)));
  expect(kept).toEqual(ids.slice(-(MAX_PREVIOUS + 1)));

  // The oldest one still in reach plays whole.
  for (let step = 0; step < MAX_PREVIOUS; step += 1) {
    await settle(() => result.current.onPrevious("cell-a"));
  }
  await settle(() => result.current.onSpeak("cell-a"));
  expect(played).toEqual([`blob:${unitsOf(response(2, `Answer ${kept[0]}`))[0]}`]);
});

it("keeps the answer being spoken past its place in the queue, until its run is over", async () => {
  const { result } = renderHook(() =>
    useSpeechHost({
      voiceFor: () => DEFAULT_SPEECH_VOICE,
      languageFor,
      answerWaiting: storeAnswerWaiting,
    }),
  );
  const isKept = () => made.some((preparations) => preparations.held("a-0"));
  await emitUtterance("cell-a", "a-0", response(2, "Spoken"), 1);
  await settle(() => result.current.onSpeak("cell-a"));
  for (let i = 1; i <= MAX_PREVIOUS + 1; i += 1) {
    await emitUtterance("cell-a", `a-${i}`, response(2, `Answer ${i}`), i + 1);
    await settle(() => result.current.onNext("cell-a"));
  }
  expect(isKept()).toBe(true);

  await settle(() => result.current.onClose());
  await emitUtterance("cell-a", "a-last", response(2, "Last"), 99);
  expect(isKept()).toBe(false);
});
