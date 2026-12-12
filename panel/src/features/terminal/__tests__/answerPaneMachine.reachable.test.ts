/**
 * The answer-pane machine, explored exhaustively: a breadth-first search from
 * the initial facts over every event, with each event's parameters abstracted
 * to the few cases the machine can tell apart.
 *
 * - `activity`: busy / attention / idle;
 * - `newestAnswer`: first (the seeding push, the only case on a session never
 *   told), same id and other id (the two cases on a told session). The seeding
 *   push carries its own label so no invariant lets it pass as an arrival;
 * - `utterance`: an id that hits the send's `sentOn`, and one that misses it;
 * - `speaking`: true / false;
 * - `transportBack`: answer under the cursor or not × an older answer or not;
 * - `transportForward`: cursor at the newest answer or not × backlog empty or
 *   not.
 *
 * The machine only ever compares ids for equality, so the concrete ids are
 * normalised away before a state is recorded: a told newest id becomes `N`
 * and a send's `sentOn` becomes `S`. That keeps the state space finite and
 * the inventory free of symmetric duplicates.
 *
 * The reachable facts are written one per line, sorted, to
 * `answerPaneMachine.inventory.txt` and compared exactly: a change in what is
 * reachable shows up in review and is accepted deliberately
 * (`UPDATE_INVENTORY=1` rewrites the file).
 *
 * Every (state, event) pair is then checked against the machine's
 * invariants. A pair that breaks one fails the suite unless it is listed in
 * `PINNED_DEVIATIONS` — behaviour kept as it is today and decided by a
 * follow-up change — and a listed pair that no longer breaks its invariant
 * fails too, so fixing one forces removing it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import {
  derive,
  type Effect,
  type Event,
  type Facts,
  initialFacts,
  type Spell,
  step,
  type StepResult,
} from "../answerPaneMachine";
import type { ActivityState } from "../useTerminalActivityChannel";

const INVENTORY_PATH = join(__dirname, "answerPaneMachine.inventory.txt");

/** The normalised stand-ins for the only ids the machine compares. */
const TOLD_ID = "N";
const OTHER_ID = "N-other";
const SENT_ON = "S";
const MISSED_ID = "S-other";

const ACTIVITIES: readonly ActivityState[] = ["busy", "attention", "idle"];
const BOOLEANS: readonly boolean[] = [false, true];

const bit = (value: boolean): string => (value ? "1" : "0");

/**
 * One abstracted event: a stable label, the concrete event for given facts,
 * and (when not every state can tell it apart) the states it is tried on.
 */
interface AbstractEvent {
  readonly label: string;
  readonly concrete: (facts: Facts) => Event;
  readonly appliesTo?: (facts: Facts) => boolean;
}

const fixed = (label: string, event: Event): AbstractEvent => ({ label, concrete: () => event });

const EVENTS: readonly AbstractEvent[] = [
  ...ACTIVITIES.map((state) => fixed(`activity:${state}`, { type: "activity", state })),
  fixed("watch", { type: "watch" }),
  fixed("beginWaiting", { type: "beginWaiting", sentOn: SENT_ON }),
  fixed("agentStarting", { type: "agentStarting" }),
  fixed("showWave", { type: "showWave" }),
  fixed("speaking:true", { type: "speaking", speaking: true }),
  fixed("speaking:false", { type: "speaking", speaking: false }),
  {
    label: "utterance:hit",
    concrete: (f) => ({ type: "utterance", id: f.send.kind === "none" ? SENT_ON : f.send.sentOn }),
  },
  fixed("utterance:miss", { type: "utterance", id: MISSED_ID }),
  fixed("transport", { type: "transport" }),
  ...BOOLEANS.flatMap((hasAnswerUnderCursor) =>
    BOOLEANS.map((hasOlderAnswer) =>
      fixed(`transportBack:under=${bit(hasAnswerUnderCursor)},older=${bit(hasOlderAnswer)}`, {
        type: "transportBack",
        hasAnswerUnderCursor,
        hasOlderAnswer,
      }),
    ),
  ),
  ...BOOLEANS.flatMap((atNewest) =>
    BOOLEANS.map((pendingEmpty) =>
      fixed(`transportForward:atNewest=${bit(atNewest)},pendingEmpty=${bit(pendingEmpty)}`, {
        type: "transportForward",
        atNewest,
        pendingEmpty,
      }),
    ),
  ),
  fixed("hold", { type: "hold" }),
  fixed("release", { type: "release" }),
  {
    label: "newestAnswer:first",
    concrete: () => ({ type: "newestAnswer", id: TOLD_ID }),
    appliesTo: (f) => f.newest === null,
  },
  {
    label: "newestAnswer:same",
    concrete: (f) => ({ type: "newestAnswer", id: f.newest?.id ?? TOLD_ID }),
    appliesTo: (f) => f.newest !== null,
  },
  {
    label: "newestAnswer:other",
    concrete: () => ({ type: "newestAnswer", id: OTHER_ID }),
    appliesTo: (f) => f.newest !== null,
  },
  fixed("forget", { type: "forget" }),
  fixed("debounceElapsed", { type: "debounceElapsed" }),
  fixed("quietElapsed", { type: "quietElapsed" }),
];

/** Ids reduced to the normalised stand-ins: only their equality ever mattered. */
function normalise(facts: Facts): Facts {
  return {
    ...facts,
    send: facts.send.kind === "none" ? facts.send : { kind: facts.send.kind, sentOn: SENT_ON },
    newest: facts.newest === null ? null : { id: TOLD_ID },
  };
}

/** The abstracted events tried on `facts`. */
const eventsFor = (facts: Facts): readonly AbstractEvent[] =>
  EVENTS.filter((event) => event.appliesTo?.(facts) ?? true);

/** One canonical line per facts record. */
function serialise(facts: Facts): string {
  return [
    `activity=${facts.activity}`,
    `spell=${facts.spell}`,
    `answered=${bit(facts.answered)}`,
    `starting=${bit(facts.starting)}`,
    `deferred=${bit(facts.deferred)}`,
    `send=${facts.send.kind}`,
    `hold=${facts.hold}`,
    `voice=${facts.voice}`,
    `newest=${facts.newest === null ? "untold" : "told"}`,
  ].join(" ");
}

/** Every reachable facts record, keyed by its serialisation. */
function explore(): Map<string, Facts> {
  const seen = new Map<string, Facts>();
  const queue: Facts[] = [];
  const visit = (facts: Facts): void => {
    const normal = normalise(facts);
    const key = serialise(normal);
    if (seen.has(key)) return;
    seen.set(key, normal);
    queue.push(normal);
  };
  for (const activity of ACTIVITIES) visit(initialFacts(activity));
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const event of eventsFor(next)) visit(step(next, event.concrete(next)).facts);
  }
  return seen;
}

const REACHABLE = explore();
const INVENTORY = [...REACHABLE.keys()].sort().join("\n") + "\n";

// ---------------------------------------------------------------------------
// Invariants
// ---------------------------------------------------------------------------

type InvariantName =
  | "idempotent"
  | "claimEndsOnlyOnStop"
  | "heldNeverWaiting"
  | "noWindowAfterForget"
  | "closedWindowElapsedIsNoOp";

const CLAIMED: Readonly<Record<Spell, boolean>> = {
  quiet: false,
  debouncing: false,
  unclaimedQuietWindow: false,
  claimed: true,
  claimedDebouncing: true,
  quietWindow: true,
};

const WINDOW: Readonly<Record<Spell, "none" | "debounce" | "quiet">> = {
  quiet: "none",
  claimed: "none",
  debouncing: "debounce",
  claimedDebouncing: "debounce",
  unclaimedQuietWindow: "quiet",
  quietWindow: "quiet",
};

/**
 * The events a claim may end on: the agent stopping, or the session dropped.
 * `newestAnswer:first` is deliberately absent — the seeding push says where
 * the surface stands, it is no arrival.
 */
const CLAIM_ENDERS: ReadonlySet<string> = new Set([
  "activity:idle",
  "quietElapsed",
  "newestAnswer:other",
  "forget",
]);

const IDEMPOTENT: ReadonlySet<string> = new Set(["showWave", "hold", "release"]);

/** Effects that close a window: repeating one is harmless, as the store's cancel is idempotent. */
const isCancel = (effect: Effect): boolean => effect === "cancelDebounce" || effect === "cancelQuiet";

/** Whether one (state, event) pair, stepped to `result`, breaks the named invariant. */
const INVARIANTS: Readonly<
  Record<
    InvariantName,
    (before: Facts, event: AbstractEvent, after: Facts, result: StepResult) => boolean
  >
> = {
  idempotent(_before, event, after) {
    if (!IDEMPOTENT.has(event.label)) return false;
    // The second application changes nothing and starts nothing.
    const twice = step(after, event.concrete(after));
    return (
      serialise(normalise(twice.facts)) !== serialise(normalise(after)) ||
      !twice.effects.every(isCancel)
    );
  },
  claimEndsOnlyOnStop(before, event, after) {
    return CLAIMED[before.spell] && !CLAIMED[after.spell] && !CLAIM_ENDERS.has(event.label);
  },
  heldNeverWaiting(_before, _event, after) {
    return after.hold === "held" && derive(after).waiting;
  },
  noWindowAfterForget(_before, event, after) {
    return event.label === "forget" && WINDOW[after.spell] !== "none";
  },
  closedWindowElapsedIsNoOp(before, event, after, result) {
    const window =
      event.label === "debounceElapsed"
        ? "debounce"
        : event.label === "quietElapsed"
          ? "quiet"
          : null;
    if (window === null || WINDOW[before.spell] === window) return false;
    // A stale timer changes nothing and runs nothing.
    return serialise(normalise(after)) !== serialise(before) || result.effects.length > 0;
  },
};

interface PinnedDeviation {
  readonly invariant: InvariantName;
  /** The state's inventory line. */
  readonly state: string;
  /** The abstracted event's label. */
  readonly event: string;
  readonly reason: string;
}

/**
 * Behaviour that breaks an invariant today and is kept bit-for-bit; each is
 * listed in the change's design.md under "Pinned deviations" and decided by a
 * follow-up change.
 */
const PINNED_DEVIATIONS: readonly PinnedDeviation[] = [];

const pinKey = (invariant: string, state: string, event: string): string =>
  `${invariant} | ${state} | ${event}`;

/** Every (invariant, state, event) triple that breaks, as pin keys. */
function breaches(): Set<string> {
  const found = new Set<string>();
  for (const [state, before] of REACHABLE) {
    for (const event of eventsFor(before)) {
      const result = step(before, event.concrete(before));
      for (const [name, breaks] of Object.entries(INVARIANTS)) {
        if (breaks(before, event, result.facts, result)) found.add(pinKey(name, state, event.label));
      }
    }
  }
  return found;
}

/** A line diff of the committed inventory against the reachable one. */
function diff(committed: string, actual: string): string {
  const was = new Set(committed.split("\n").filter(Boolean));
  const now = new Set(actual.split("\n").filter(Boolean));
  const removed = [...was].filter((line) => !now.has(line)).map((line) => `- ${line}`);
  const added = [...now].filter((line) => !was.has(line)).map((line) => `+ ${line}`);
  return [...removed, ...added].join("\n");
}

describe("answer-pane machine reachability", () => {
  it("reachable-state inventory matches the committed file", () => {
    if (process.env.UPDATE_INVENTORY === "1") writeFileSync(INVENTORY_PATH, INVENTORY);
    const committed = readFileSync(INVENTORY_PATH, "utf8");
    if (committed !== INVENTORY) {
      throw new Error(
        `The reachable answer-pane states differ from answerPaneMachine.inventory.txt ` +
          `(- committed only, + reachable only):\n${diff(committed, INVENTORY)}\n\n` +
          `If the change is intended, rerun with UPDATE_INVENTORY=1 and review the diff.`,
      );
    }
  });

  it("invariants hold on every reachable state and event (except pinned deviations)", () => {
    const pinned = new Set(PINNED_DEVIATIONS.map((p) => pinKey(p.invariant, p.state, p.event)));
    const unpinned = [...breaches()].filter((key) => !pinned.has(key)).sort();
    expect(unpinned).toEqual([]);
  });

  it("[WAVE-STEP] the wave events equal today's predicate + transport + hold/release everywhere", () => {
    // The sequence `onPrevious`/`onNext` ran before the step moved here, with
    // `stepsOffTheWave`/`stepsOntoTheWave` restated: the predicate is read off
    // the facts BEFORE the press, then `transport`, then `hold`/`release`.
    const run = (facts: Facts, events: readonly Event[]): Facts =>
      events.reduce((at, event) => step(at, event).facts, facts);
    const mismatches: string[] = [];
    for (const [state, before] of REACHABLE) {
      const held = before.hold === "held";
      for (const under of BOOLEANS) {
        for (const older of BOOLEANS) {
          const offWave = derive(before).waiting && !held && under;
          const expected = offWave
            ? { step: "offWave", events: [{ type: "transport" }, { type: "hold" }] }
            : older
              ? { step: "moved", events: [{ type: "transport" }, { type: "hold" }] }
              : { step: "none", events: [{ type: "transport" }] };
          const result = step(before, {
            type: "transportBack",
            hasAnswerUnderCursor: under,
            hasOlderAnswer: older,
          });
          if (
            !isDeepStrictEqual(result.facts, run(before, expected.events as Event[])) ||
            !isDeepStrictEqual(result.outcome, { step: expected.step }) ||
            result.effects.length > 0
          ) {
            mismatches.push(`${state} | back under=${bit(under)} older=${bit(older)}`);
          }
        }
      }
      for (const atNewest of BOOLEANS) {
        for (const pendingEmpty of BOOLEANS) {
          const ontoWave = held && atNewest && pendingEmpty;
          const expected = ontoWave
            ? { step: "ontoWave", events: [{ type: "transport" }, { type: "release" }] }
            : { step: "moved", events: [{ type: "transport" }] };
          const result = step(before, { type: "transportForward", atNewest, pendingEmpty });
          if (
            !isDeepStrictEqual(result.facts, run(before, expected.events as Event[])) ||
            !isDeepStrictEqual(result.outcome, { step: expected.step }) ||
            result.effects.length > 0
          ) {
            mismatches.push(
              `${state} | forward atNewest=${bit(atNewest)} pendingEmpty=${bit(pendingEmpty)}`,
            );
          }
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("every pinned deviation still breaks its invariant", () => {
    const found = breaches();
    const healed = PINNED_DEVIATIONS.map((p) => pinKey(p.invariant, p.state, p.event)).filter(
      (key) => !found.has(key),
    );
    expect(healed).toEqual([]);
  });
});
