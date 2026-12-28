/**
 * The player hold: while a cell has a run, playing or paused, no trigger hands
 * its body to the wave. The run ending hands it over if the session still
 * waits. The machine sees the run as `speaking`, which `TerminalSpeechHost`
 * keeps true from a run's start to the voice's end, pauses included.
 */
import { describe, expect, it } from "vitest";
import {
  AGENT_HAS_THE_BODY,
  BODY_HANDED_OVER,
  derive,
  type Event,
  type Facts,
  initialFacts,
  MARK_ONLY,
  SETTLED,
  step,
} from "../answerPaneMachine";

const RUN: Event = { type: "speaking", speaking: true };
const RUN_ENDS: Event = { type: "speaking", speaking: false };
const SEND: Event = { type: "beginWaiting", sentOn: "a-1" };
const LAUNCH: Event = { type: "agentStarting" };
const FILTER: Event = { type: "showWave" };
const ARRIVAL: Event = { type: "newestAnswer", id: "a-2" };
const NEXT: Event = { type: "transportForward", atNewest: true, pendingEmpty: true };
const BACK: Event = { type: "transportBack", hasAnswerUnderCursor: true, hasOlderAnswer: true };
const BUSY: Event = { type: "activity", state: "busy" };
const IDLE: Event = { type: "activity", state: "idle" };
const ATTENTION: Event = { type: "activity", state: "attention" };
/** The agent's own trigger: busy, outliving the debounce window. */
const WORKING: readonly Event[] = [BUSY, { type: "debounceElapsed" }];
/** An ordinary gap between two output bursts, the second outliving the window. */
const GAP: readonly Event[] = [ATTENTION, BUSY, { type: "debounceElapsed" }];
const STOPPED: readonly Event[] = [ATTENTION, { type: "quietElapsed" }];

const run = (events: readonly Event[], from?: Facts): Facts =>
  events.reduce(
    (facts, event) => step(facts, event).facts,
    from ?? step(initialFacts("idle"), { type: "newestAnswer", id: "a-1" }).facts,
  );
const body = (...events: Event[]) => derive(run(events));

/** Every trigger, and the snapshot it hands the body over with. */
const TRIGGERS = [
  ["a send", [SEND], BODY_HANDED_OVER],
  ["a launcher press", [LAUNCH], AGENT_HAS_THE_BODY],
  ["the session going busy", WORKING, AGENT_HAS_THE_BODY],
  ["the filter press", [BUSY, FILTER], AGENT_HAS_THE_BODY],
] as const;

describe("the wave waits behind the player", () => {
  it("a draft sent while the answer is read keeps the answer", () => {
    // The mark still says a reply is owed.
    expect(body(RUN, SEND)).toBe(MARK_ONLY);
  });

  it("a paused run still holds the answer", () => {
    // A pause sends the machine nothing: the run is still there.
    const paused = run([RUN]);
    expect(derive(run([...WORKING], paused))).toBe(SETTLED);
    // Resumed through the row, which reports a transport press each time.
    expect(derive(run([...WORKING, { type: "transport" }], paused))).toBe(SETTLED);
  });

  it("a launcher press is held behind the player", () => {
    expect(body(RUN, LAUNCH)).toBe(SETTLED);
  });

  it.each(TRIGGERS)("the wave enters after the run when the session still waits: %s", (_l, trigger, wave) => {
    const held = run([RUN, ...trigger]);
    expect(derive(held).waiting).toBe(false);
    expect(derive(step(held, RUN_ENDS).facts)).toBe(wave);
  });

  it("a pause or a new start pressed during the run does not lose the send's wave", () => {
    expect(body(RUN, SEND, { type: "transport" }, RUN_ENDS)).toBe(BODY_HANDED_OVER);
  });

  it.each(TRIGGERS)("no wave when the agent finished first: %s", (_label, trigger) => {
    for (const finish of [[BUSY, IDLE], STOPPED, [ARRIVAL]]) {
      const facts = run([RUN, ...trigger, ...finish]);
      expect(derive(facts).waiting).toBe(false);
      expect(derive(step(facts, RUN_ENDS).facts).waiting).toBe(false);
    }
  });

  it("an arrival behind the run leaves the send its mark until the cursor reaches it", () => {
    const facts = run([RUN, SEND, ARRIVAL, RUN_ENDS]);
    expect(derive(facts)).toBe(MARK_ONLY);
    expect(derive(step(facts, { type: "utterance", id: "a-2" }).facts)).toBe(SETTLED);
  });

  it("the arrival of the answer the draft was sent on is not the reply", () => {
    const facts = run([RUN, SEND], { ...initialFacts("idle"), newest: { id: null } });
    const stale = step(facts, { type: "newestAnswer", id: "a-1" }).facts;
    expect(derive(stale)).toBe(MARK_ONLY);
    expect(derive(step(stale, RUN_ENDS).facts)).toBe(BODY_HANDED_OVER);
  });

  it("an answer landing on a stepped-back cell after the run is shown, not waved over", () => {
    expect(body(RUN, SEND, BACK, RUN_ENDS, ARRIVAL).waiting).toBe(false);
  });

  it.each(TRIGGERS)("a run starting later leaves a wave already on the body: %s", (_l, trigger, wave) => {
    const up = run([...trigger, RUN]);
    expect(derive(up)).toBe(wave);
    // No further user gesture takes it off again.
    for (const again of [SEND, LAUNCH]) expect(derive(step(up, again).facts).waiting).toBe(true);
    expect(derive(run([BUSY, FILTER], up)).waiting).toBe(true);
  });

  it("the agent getting to work does not take a send's or a launcher's wave off the body", () => {
    expect(body(SEND, RUN, ...WORKING)).toBe(BODY_HANDED_OVER);
    expect(body(LAUNCH, RUN, ...WORKING)).toBe(AGENT_HAS_THE_BODY);
  });

  it("stepping forward onto the wave goes there although the run goes on", () => {
    const held = run([RUN, ...WORKING, BACK]);
    for (const press of [NEXT, { type: "release" } as const]) {
      expect(derive(step(held, press).facts)).toBe(AGENT_HAS_THE_BODY);
    }
  });

  describe.each([
    ["playing", [RUN]],
    // All the machine hears of a pause is the press: `speaking` stays true.
    ["paused", [RUN, { type: "transport" }]],
  ] as const)("an output gap under a %s run", (_run, start) => {
    it.each([
      ["the user's step onto it", [...start, ...WORKING, BACK, NEXT]],
      ["the filter", [BUSY, FILTER, ...start]],
      ["the agent", [...WORKING, ...start]],
    ] as const)("a wave on the body stays through it, raised by %s", (_by, raised) => {
      let facts = run(raised);
      expect(derive(facts)).toBe(AGENT_HAS_THE_BODY);
      for (const event of [...GAP, ...GAP, RUN_ENDS]) {
        facts = step(facts, event).facts;
        expect(derive(facts)).toBe(AGENT_HAS_THE_BODY);
      }
    });

    it("an answer being read stays held through it", () => {
      let facts = run([...start, ...WORKING]);
      for (const event of [...GAP, ...GAP]) {
        facts = step(facts, event).facts;
        expect(derive(facts)).toBe(SETTLED);
      }
      expect(derive(step(facts, RUN_ENDS).facts)).toBe(AGENT_HAS_THE_BODY);
    });
  });
});
