/**
 * The release effect of `useSynthesisAhead`, for the record of answers that had
 * a run: it tells the machine what every cell with such an answer still holds,
 * so the record follows the queues and cannot outgrow them. And the end of a
 * run, which moves no queue: the answer only that run still held is forgotten
 * there.
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createPreparations } from "../preparations";
import type { Event } from "../speechHostMachine";
import { createSpeechHostStore } from "../speechHostStore";
import type { Utterance } from "../types";
import { useSynthesisAhead } from "../useSynthesisAhead";
import type { Channel } from "../useUtteranceChannel";
import { emptyUtteranceQueue, type UtteranceQueue } from "../utteranceQueue";

const NO_IDS: ReadonlySet<string> = new Set();

const utterance = (sessionId: string, id: string): Utterance =>
  ({ id, sessionId, text: "One.", at: 0 }) as Utterance;

/** A cell on `current`, with `previous` behind it, newest first. */
const queueOf = (sessionId: string, current: string, ...previous: string[]): UtteranceQueue => ({
  ...emptyUtteranceQueue,
  current: utterance(sessionId, current),
  previous: previous.map((id) => utterance(sessionId, id)),
});

/** A channel that holds `queues` and nothing else; a new one per call, as a channel update is. */
function channelOf(queues: Record<string, UtteranceQueue>): Channel {
  return {
    heardFor: () => NO_IDS,
    queueFor: (sessionId: string) => queues[sessionId] ?? emptyUtteranceQueue,
    reconnects: 0,
    speechModeOf: () => "off",
    warmableUtterances: [],
  } as unknown as Channel;
}

function mounted(queues: Record<string, UtteranceQueue>) {
  const store = createSpeechHostStore();
  store.connect(
    () => {},
    () => {},
  );
  const preparations = createPreparations();
  let channel = channelOf(queues);
  const { rerender } = renderHook(
    (props: { channel: Channel; runEnds: number }) =>
      useSynthesisAhead({
        ...props,
        store,
        preparations,
        languageOf: () => undefined,
        portChanges: 0,
        visibleReturns: 0,
        lookedAtSessionId: null,
      }),
    { initialProps: { channel, runEnds: 0 } },
  );
  const start = (sessionId: string, utteranceId: string): void => {
    const event: Event = {
      type: "playRequested",
      sessionId,
      utteranceId,
      part: "whole",
      range: { from: 0, to: 1 },
      fromUnit: 0,
    };
    store.dispatch(event);
  };
  /** The run ends, and the host renders its count of ended runs: the SAME channel, no update. */
  const settle = (): void => {
    store.dispatch({ type: "runSettled", runId: store.facts().run.lastRunId });
    rerender({ channel, runEnds: store.facts().view.runEnds });
  };
  return {
    start,
    settle,
    run: (sessionId: string, utteranceId: string): void => {
      start(sessionId, utteranceId);
      settle();
    },
    ran: () => [...store.facts().run.ranIn.keys()],
    update: (next: Record<string, UtteranceQueue>) => {
      channel = channelOf(next);
      rerender({ channel, runEnds: store.facts().view.runEnds });
    },
  };
}

describe("useSynthesisAhead: the answers that had a run", () => {
  it("an answer the cell's queue let go of is forgotten on that queue move", () => {
    const host = mounted({ "cell-a": queueOf("cell-a", "a-1") });
    host.run("cell-a", "a-1");
    host.update({ "cell-a": queueOf("cell-a", "a-2", "a-1") });
    expect(host.ran()).toEqual(["a-1"]);
    host.update({ "cell-a": queueOf("cell-a", "a-3", "a-2") });
    expect(host.ran()).toEqual([]);
  });

  it("an answer still in reach keeps its mark while other cells' queues move", () => {
    const host = mounted({ "cell-a": queueOf("cell-a", "a-1"), "cell-b": queueOf("cell-b", "b-1") });
    host.run("cell-a", "a-1");
    host.run("cell-b", "b-1");
    host.update({
      "cell-a": queueOf("cell-a", "a-2", "a-1"),
      "cell-b": queueOf("cell-b", "b-3", "b-2"),
    });
    expect(host.ran()).toEqual(["a-1"]);
  });

  it("a closed cell's answers are forgotten with its queue", () => {
    const host = mounted({ "cell-a": queueOf("cell-a", "a-1") });
    host.run("cell-a", "a-1");
    host.update({});
    expect(host.ran()).toEqual([]);
  });

  it("an answer evicted while it was being spoken is forgotten when its run ends, with no queue move", () => {
    const host = mounted({ "cell-a": queueOf("cell-a", "a-1") });
    host.start("cell-a", "a-1");
    host.update({ "cell-a": queueOf("cell-a", "a-3", "a-2") });
    expect(host.ran()).toEqual(["a-1"]);
    host.settle();
    expect(host.ran()).toEqual([]);
  });

  it("an answer still queued keeps its mark when its run ends", () => {
    const host = mounted({ "cell-a": queueOf("cell-a", "a-1"), "cell-b": queueOf("cell-b", "b-1") });
    host.run("cell-b", "b-1");
    host.start("cell-a", "a-1");
    host.update({ "cell-a": queueOf("cell-a", "a-2", "a-1"), "cell-b": queueOf("cell-b", "b-1") });
    host.settle();
    expect(host.ran()).toEqual(["b-1", "a-1"]);
  });
});
