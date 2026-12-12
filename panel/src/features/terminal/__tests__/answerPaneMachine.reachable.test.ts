/**
 * The answer-pane machine, explored exhaustively: a breadth-first search from
 * the initial facts over every event, with each event's parameters abstracted
 * to the few cases the machine can tell apart.
 *
 * - `activity`: busy / attention / idle;
 * - `newestAnswer`: first (the seeding push), same id, other id — "first" is
 *   what either of the other two is on a session that was never told;
 * - `utterance`: an id that hits the send's `sentOn`, and one that misses it;
 * - `speaking`: true / false.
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
import { describe, expect, it } from "vitest";
import {
  derive,
  type Event,
  type Facts,
  initialFacts,
  type Spell,
  step,
} from "../answerPaneMachine";
import type { ActivityState } from "../useTerminalActivityChannel";

const INVENTORY_PATH = join(__dirname, "answerPaneMachine.inventory.txt");

/** The normalised stand-ins for the only ids the machine compares. */
const TOLD_ID = "N";
const OTHER_ID = "N-other";
const SENT_ON = "S";
const MISSED_ID = "S-other";

const ACTIVITIES: readonly ActivityState[] = ["busy", "attention", "idle"];

/** One abstracted event: a stable label, and the concrete event for given facts. */
interface AbstractEvent {
  readonly label: string;
  readonly concrete: (facts: Facts) => Event;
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
  fixed("hold", { type: "hold" }),
  fixed("release", { type: "release" }),
  {
    label: "newestAnswer:same",
    concrete: (f) => ({ type: "newestAnswer", id: f.newest?.id ?? TOLD_ID }),
  },
  fixed("newestAnswer:other", { type: "newestAnswer", id: OTHER_ID }),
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

const bit = (value: boolean): string => (value ? "1" : "0");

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
    for (const event of EVENTS) visit(step(next, event.concrete(next)).facts);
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

/** The events a claim may end on: the agent stopping, or the session dropped. */
const CLAIM_ENDERS: ReadonlySet<string> = new Set([
  "activity:idle",
  "quietElapsed",
  "newestAnswer:other",
  "forget",
]);

const IDEMPOTENT: ReadonlySet<string> = new Set(["showWave", "hold", "release"]);

/** Whether one (state, event) pair breaks the named invariant. */
const INVARIANTS: Readonly<
  Record<InvariantName, (before: Facts, event: AbstractEvent, after: Facts) => boolean>
> = {
  idempotent(_before, event, after) {
    if (!IDEMPOTENT.has(event.label)) return false;
    const twice = step(after, event.concrete(after)).facts;
    return serialise(normalise(twice)) !== serialise(normalise(after));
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
  closedWindowElapsedIsNoOp(before, event, after) {
    const window =
      event.label === "debounceElapsed"
        ? "debounce"
        : event.label === "quietElapsed"
          ? "quiet"
          : null;
    if (window === null || WINDOW[before.spell] === window) return false;
    return serialise(normalise(after)) !== serialise(before);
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
    for (const event of EVENTS) {
      const after = step(before, event.concrete(before)).facts;
      for (const [name, breaks] of Object.entries(INVARIANTS)) {
        if (breaks(before, event, after)) found.add(pinKey(name, state, event.label));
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

  it("every pinned deviation still breaks its invariant", () => {
    const found = breaches();
    const healed = PINNED_DEVIATIONS.map((p) => pinKey(p.invariant, p.state, p.event)).filter(
      (key) => !found.has(key),
    );
    expect(healed).toEqual([]);
  });
});
