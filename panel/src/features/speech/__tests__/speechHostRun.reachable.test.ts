/**
 * The run region, explored exhaustively: a breadth-first search over every run
 * event with two sessions of two utterances each, checking the invariants of
 * the change's design (section 5) on every (state, event) pair.
 *
 * Two things in the facts only count up, `runId` and `runEnds`, so both are
 * normalised before a state is recorded: the current run is always
 * {@link CURRENT}, any run before it {@link OLDER}, and `runEnds` is
 * {@link ENDS}. The machine compares run ids for equality only, so nothing is
 * lost.
 *
 * The facts do not say WHICH run was held, only in which cell. The search
 * carries that beside them (`Held`), which is what lets it tell a resume of the
 * held run from the pinned one, where the held cell was played again. It keeps
 * its own record of the cell last paused too (`pausedIn`), so a machine that
 * loses that fact does not change what is expected of it.
 */
import { describe, expect, it } from "vitest";
import {
  type Effect,
  type Facts,
  initialFacts,
  step,
  type StepResult,
  view,
} from "../speechHostMachine";
import type { RunEvent, RunOutcome } from "../speechHostRun";

const OLDER = 1;
const CURRENT = 2;
/** Above 1, so a machine that sets the count instead of raising it is caught. */
const ENDS = 5;
const SESSIONS = ["cell-a", "cell-b"] as const;
const UTTERANCES = { "cell-a": ["a-1", "a-2"], "cell-b": ["b-1", "b-2"] } as const;
const BOOLEANS = [false, true] as const;

/**
 * What the current run is to the pause last seen: the run it `held`, a run that
 * `replayed` the held cell since, or neither.
 */
type Held = "held" | "replayed" | "neither";
interface State {
  readonly facts: Facts;
  readonly held: Held;
  readonly pausedIn: string | null;
}

const EVENTS: readonly RunEvent[] = [
  ...SESSIONS.flatMap((sessionId) =>
    UTTERANCES[sessionId].flatMap((utteranceId) =>
      [0, 2].map(
        (to): RunEvent => ({
          type: "playRequested",
          sessionId,
          utteranceId,
          part: "whole",
          range: { from: 0, to },
          fromUnit: 0,
        }),
      ),
    ),
  ),
  { type: "runSettled", runId: CURRENT },
  { type: "runSettled", runId: OLDER },
  ...SESSIONS.flatMap((sessionId): RunEvent[] => [
    { type: "playbackFailed", sessionId, kind: "refused" },
    { type: "playbackFailed", sessionId, kind: "synthesis" },
    { type: "stopRequested", sessionId, onlyOwnRun: false },
    { type: "stopRequested", sessionId, onlyOwnRun: true },
    { type: "pausedChanged", pausedSessionId: sessionId },
  ]),
  { type: "doneRequested" },
  { type: "closeRequested" },
  { type: "pausedChanged", pausedSessionId: null },
  { type: "silenceChecked" },
  { type: "heldRunChecked", pausedSessionId: null, underId: null, cursor: 0, pendingCount: 0 },
  ...SESSIONS.flatMap((pausedSessionId) =>
    [null, ...UTTERANCES[pausedSessionId]].flatMap((underId) =>
      [0, 1].flatMap((cursor) =>
        [0, 1].map(
          (pendingCount): RunEvent => ({
            type: "heldRunChecked",
            pausedSessionId,
            underId,
            cursor,
            pendingCount,
          }),
        ),
      ),
    ),
  ),
];

function normalise(facts: Facts): Facts {
  const { current } = facts.run;
  return {
    ...facts,
    run: { ...facts.run, lastRunId: CURRENT, current: current && { ...current, runId: CURRENT } },
    view: { ...facts.view, runEnds: ENDS },
  };
}

function heldAfter({ facts, held, pausedIn }: State, event: RunEvent): Held {
  if (event.type === "playRequested" && event.range.to > 0) {
    return pausedIn === event.sessionId ? "replayed" : "neither";
  }
  if (event.type === "runSettled" && event.runId === facts.run.current?.runId) return "neither";
  if (event.type === "pausedChanged" && event.pausedSessionId !== pausedIn) {
    const own = facts.run.current?.sessionId === event.pausedSessionId;
    return own ? "held" : "neither";
  }
  return held;
}

/** Every reachable state, from a fresh host and from one whose transport was stepped. */
function explore(): readonly State[] {
  const seen = new Map<string, State>();
  const queue: State[] = [];
  const visit = (facts: Facts, held: Held, pausedIn: string | null): void => {
    const state = { facts: normalise(facts), held, pausedIn };
    const key = JSON.stringify(state);
    if (seen.has(key)) return;
    seen.set(key, state);
    queue.push(state);
  };
  visit(initialFacts, "neither", null);
  visit(
    { ...initialFacts, view: { ...initialFacts.view, steppedSessionId: "cell-a" } },
    "neither",
    null,
  );
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const event of EVENTS) {
      const pausedIn = event.type === "pausedChanged" ? event.pausedSessionId : next.pausedIn;
      visit(step(next.facts, event).facts, heldAfter(next, event), pausedIn);
    }
  }
  return [...seen.values()];
}

const reports = (effects: readonly Effect[], type: string): number =>
  effects.filter((effect) => effect.type === "notifyRun" && effect.event.type === type).length;
const count = (effects: readonly Effect[], type: Effect["type"]): number =>
  effects.filter((effect) => effect.type === type).length;

/** Each says whether one (state, event) pair, stepped to `result`, breaks it. */
const INVARIANTS: Readonly<
  Record<string, (before: State, event: RunEvent, result: StepResult) => boolean>
> = {
  /** A new run takes the element; the one it replaced can neither be heard nor end it. */
  atMostOneRunIsCurrent({ facts }, event, result) {
    const started = count(result.effects, "startPlayback");
    const replaced = result.facts.run.current?.runId !== facts.run.current?.runId;
    if (event.type !== "playRequested" || event.range.to === 0) {
      return started > 0 || (replaced && result.facts.run.current !== null);
    }
    if (started !== 1 || !replaced) return true;
    const old = facts.run.current;
    if (!old) return false;
    const late = step(result.facts, { type: "runSettled", runId: old.runId });
    return late.effects.length > 0 || late.facts.run.current !== result.facts.run.current;
  },
  aStartedRunIsPending(_before, _event, result) {
    const started = count(result.effects, "startPlayback") > 0;
    return started && result.facts.run.current?.outcome !== "pending";
  },
  /**
   * A pending run is heard by settling, or by the user's Stop. An empty play has
   * nothing to hear; it is the one other way to `markHeard`.
   */
  onlyAPendingRunIsHeard({ facts }, event, result) {
    const { current } = facts.run;
    const natural =
      event.type === "runSettled" &&
      event.runId === current?.runId &&
      current.outcome === "pending";
    const empty = event.type === "playRequested" && event.range.to === 0;
    const done = event.type === "doneRequested" && current?.outcome === "pending";
    return (
      count(result.effects, "finishUtterance") !== (natural ? 1 : 0) ||
      count(result.effects, "markHeard") !== (empty || done ? 1 : 0)
    );
  },
  /**
   * Only the current run's end owes a report, and only silence pays it or a new
   * run drops it. A run settling late, after its replacement, owes nothing.
   */
  theEndIsReportedOnceAndNeverWhileARunExists({ facts }, event, result) {
    if (result.facts.run.endPending && result.facts.run.current) return true;
    const ended = event.type === "runSettled" && event.runId === facts.run.current?.runId;
    const cleared =
      event.type === "silenceChecked" || (event.type === "playRequested" && event.range.to > 0);
    const owed = ended || (facts.run.endPending && !cleared);
    if (result.facts.run.endPending !== owed) return true;
    const due = event.type === "silenceChecked" && facts.run.endPending;
    if (reports(result.effects, "end") !== (due ? 1 : 0)) return true;
    return due && step(result.facts, event).effects.length > 0;
  },
  /** A resume continues the held run, or the run that replayed its cell (pinned); no other. */
  onlyTheHeldCellsPendingRunResumes({ facts, held }, event, result) {
    const due =
      event.type === "pausedChanged" &&
      event.pausedSessionId === null &&
      held !== "neither" &&
      facts.run.current?.outcome === "pending";
    return reports(result.effects, "resume") !== (due ? 1 : 0);
  },
  runEndsRisesOnlyWithAnEnding({ facts }, event, result) {
    const ending =
      event.type === "runSettled" || (event.type === "playRequested" && event.range.to === 0);
    return view(result.facts).runEnds - view(facts).runEnds !== (ending ? 1 : 0);
  },
};

describe("speech-host run region reachability", () => {
  const states = explore();

  it("every reachable run state keeps the run invariants", () => {
    // The search must have gone everywhere, or the check below passes emptily.
    // With a run: 4 utterances x 6 outcomes x 4 pauses (none, another cell's,
    // its own, its cell's before a replay). Without one: 3 held cells (or none)
    // x 2 that never spoke (stepped or not) + 3 x 2 cells x an end owed or not.
    expect(states.length).toBe(4 * 6 * 4 + 3 * 2 + 3 * 2 * 2);
    const outcomes = new Set(states.map(({ facts }) => facts.run.current?.outcome));
    const every: (RunOutcome | undefined)[] = [
      undefined,
      "pending",
      "superseded",
      "stopped",
      "refused",
      "failed",
      "done",
    ];
    expect(outcomes).toEqual(new Set(every));
    for (const flag of BOOLEANS) {
      expect(states.some(({ facts }) => facts.run.endPending === flag)).toBe(true);
    }

    const breaches: string[] = [];
    for (const state of states) {
      for (const event of EVENTS) {
        const result = step(state.facts, event);
        for (const [name, breaks] of Object.entries(INVARIANTS)) {
          if (breaks(state, event, result)) {
            breaches.push(`${name} | ${JSON.stringify(state)} | ${JSON.stringify(event)}`);
          }
        }
      }
    }
    expect(breaches).toEqual([]);
  });

  it("both resumes are reached: the held run's own, and the pinned replay's", () => {
    const resumed = states.filter(
      ({ facts }) =>
        reports(step(facts, { type: "pausedChanged", pausedSessionId: null }).effects, "resume") > 0,
    );
    expect(new Set(resumed.map(({ held }) => held))).toEqual(new Set(["held", "replayed"]));
  });
});
