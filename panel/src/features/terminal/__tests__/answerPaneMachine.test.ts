/**
 * The answer-pane machine, tested as the pure function it is: facts in,
 * snapshot (or next facts and effects) out. No store, no timers, no activity
 * channel.
 */
import { describe, expect, it } from "vitest";
import {
  AGENT_HAS_THE_BODY,
  type AnswerWaitingSnapshot,
  BODY_HANDED_OVER,
  derive,
  type Effect,
  type Event,
  type Facts,
  initialFacts,
  MARK_ONLY,
  SETTLED,
  type Spell,
  step,
  type StepHandlers,
} from "../answerPaneMachine";
import type { ActivityState } from "../useTerminalActivityChannel";

type SendKind = "none" | "pending" | "markOnly";

const facts = (
  hold: Facts["hold"],
  send: SendKind,
  spell: Spell,
  deferred: boolean,
  starting: boolean,
): Facts => ({
  ...initialFacts("busy"),
  hold,
  send: send === "none" ? { kind: "none" } : { kind: send, sentOn: "u-1" },
  spell,
  deferred,
  starting,
});

describe("derive", () => {
  // Every branch of the store's `derive(entry)` before the move. `claimed` and
  // `quietWindow` both carry the agent's claim (a quiet window only ever runs
  // on a claimed spell); `quiet` and `debouncing` carry none.
  const rows: ReadonlyArray<
    [string, Facts["hold"], SendKind, Spell, boolean, boolean, AnswerWaitingSnapshot]
  > = [
    // The hold outranks every trigger.
    ["held, no send, claimed, starting", "held", "none", "claimed", false, true, SETTLED],
    ["held, pending send, claimed", "held", "pending", "claimed", false, false, MARK_ONLY],
    ["held, mark-only send", "held", "markOnly", "quiet", false, false, MARK_ONLY],
    // A send.
    ["pending send, no claim", "free", "pending", "quiet", false, false, BODY_HANDED_OVER],
    ["pending send, debouncing", "free", "pending", "debouncing", false, false, BODY_HANDED_OVER],
    ["pending send, deferred claim", "free", "pending", "claimed", true, false, BODY_HANDED_OVER],
    ["mark-only send, no claim", "free", "markOnly", "quiet", false, false, MARK_ONLY],
    ["mark-only send, debouncing", "free", "markOnly", "debouncing", false, false, MARK_ONLY],
    ["mark-only send, claimed", "free", "markOnly", "claimed", false, false, BODY_HANDED_OVER],
    [
      "mark-only send, claim in quiet window",
      "free",
      "markOnly",
      "quietWindow",
      false,
      false,
      BODY_HANDED_OVER,
    ],
    ["mark-only send, deferred claim", "free", "markOnly", "claimed", true, false, MARK_ONLY],
    ["mark-only send, starting", "free", "markOnly", "quiet", false, true, MARK_ONLY],
    // No send: the agent's claim and the launcher press.
    ["nothing at all", "free", "none", "quiet", false, false, SETTLED],
    ["debouncing only", "free", "none", "debouncing", false, false, SETTLED],
    ["claimed", "free", "none", "claimed", false, false, AGENT_HAS_THE_BODY],
    ["claim in quiet window", "free", "none", "quietWindow", false, false, AGENT_HAS_THE_BODY],
    ["deferred claim", "free", "none", "claimed", true, false, SETTLED],
    ["deferred claim in quiet window", "free", "none", "quietWindow", true, false, SETTLED],
    ["starting", "free", "none", "quiet", false, true, AGENT_HAS_THE_BODY],
    ["starting is never deferred", "free", "none", "claimed", true, true, AGENT_HAS_THE_BODY],
  ];

  it.each(rows)(
    "derive: table of hold × send × claim × deferred × starting → snapshot (%s)",
    (_label, hold, send, spell, deferred, starting, expected) => {
      expect(derive(facts(hold, send, spell, deferred, starting))).toBe(expected);
    },
  );
});

describe("initialFacts", () => {
  it.each<ActivityState>(["idle", "busy", "attention"])(
    "initialFacts derives SETTLED for every activity (%s)",
    (activity) => {
      const initial = initialFacts(activity);
      expect(initial.activity).toBe(activity);
      expect(derive(initial)).toBe(SETTLED);
    },
  );
});

// ---------------------------------------------------------------------------
// step — the agent spell region (activity, watch and the two timer events).
// Each row reproduces the store's `onActivity`, `openDebounceWindow`,
// `openQuietWindow`, `endBusySpell` and `watchSessionActivity`.
// ---------------------------------------------------------------------------

/** Facts for a row: a busy, quiet session with the given overrides. */
const at = (overrides: Partial<Facts> = {}): Facts => ({ ...initialFacts("busy"), ...overrides });

const PENDING: Facts["send"] = { kind: "pending", sentOn: "u-1" };

/**
 * A transition row: the facts before, the facts after (as overrides on the
 * facts before, or `"same"` for the very same object back) and the effects.
 */
type Row = readonly [
  label: string,
  before: Partial<Facts>,
  after: Partial<Facts> | "same",
  effects: readonly Effect[],
];

function checkRow(
  event: Event,
  before: Partial<Facts>,
  after: Partial<Facts> | "same",
  effects: readonly Effect[],
): Facts {
  const from = at(before);
  const result = step(from, event);
  if (after === "same") expect(result.facts).toBe(from);
  else expect(result.facts).toEqual({ ...from, ...after });
  expect(result.effects).toEqual(effects);
  // Immutability: the facts handed in are never written to.
  expect(from).toEqual(at(before));
  return result.facts;
}

const ALL_SPELLS: readonly Spell[] = [
  "quiet",
  "debouncing",
  "claimed",
  "quietWindow",
  "claimedDebouncing",
  "unclaimedQuietWindow",
];

describe("event: activity", () => {
  const busy: Event = { type: "activity", state: "busy" };
  const attention: Event = { type: "activity", state: "attention" };
  const idle: Event = { type: "activity", state: "idle" };

  const rows: ReadonlyArray<readonly [Event, ...Row]> = [
    // busy: a fresh spell, weighed by the debounce window.
    [
      busy,
      "busy in quiet opens the debounce window and clears answered",
      { activity: "idle", spell: "quiet", answered: true },
      { activity: "busy", spell: "debouncing", answered: false },
      ["cancelQuiet", "startDebounce"],
    ],
    [
      busy,
      "busy during an unclaimed quiet window: the silence was a gap, a fresh window opens",
      { activity: "attention", spell: "unclaimedQuietWindow" },
      { activity: "busy", spell: "debouncing" },
      ["cancelQuiet", "startDebounce"],
    ],
    [
      busy,
      "[ADR-0016] a claim keeps the body through attention gaps: busy back keeps the claim",
      { activity: "attention", spell: "quietWindow" },
      { activity: "busy", spell: "claimedDebouncing" },
      ["cancelQuiet", "startDebounce"],
    ],
    [
      busy,
      "busy leaves starting, the send, the hold and the deferral alone",
      { activity: "idle", starting: true, send: PENDING, hold: "held", deferred: true },
      { activity: "busy", spell: "debouncing" },
      ["cancelQuiet", "startDebounce"],
    ],
    [
      busy,
      "a re-broadcast of the state already seen changes nothing (an open debounce is not re-armed)",
      { activity: "busy", spell: "debouncing" },
      "same",
      [],
    ],
    // attention: ambiguous — the quiet window decides, nothing is given back.
    [
      attention,
      "[ADR-0016] a claim keeps the body through attention gaps: attention opens the quiet window",
      { activity: "busy", spell: "claimed" },
      { activity: "attention", spell: "quietWindow" },
      ["cancelDebounce", "startQuiet"],
    ],
    [
      attention,
      "attention while claimed and re-debouncing drops the debounce, keeps the claim",
      { activity: "busy", spell: "claimedDebouncing" },
      { activity: "attention", spell: "quietWindow" },
      ["cancelDebounce", "startQuiet"],
    ],
    [
      attention,
      "attention while debouncing drops the window unclaimed; a quiet window still runs",
      { activity: "busy", spell: "debouncing", starting: true },
      { activity: "attention", spell: "unclaimedQuietWindow" },
      ["cancelDebounce", "startQuiet"],
    ],
    [
      attention,
      "attention on a quiet idle session still opens a quiet window",
      { activity: "idle", spell: "quiet" },
      { activity: "attention", spell: "unclaimedQuietWindow" },
      ["cancelDebounce", "startQuiet"],
    ],
    [
      attention,
      "attention gives nothing back at once: deferral, hold, starting and send stay",
      {
        activity: "busy",
        spell: "claimed",
        deferred: true,
        hold: "held",
        starting: true,
        send: PENDING,
      },
      { activity: "attention", spell: "quietWindow" },
      ["cancelDebounce", "startQuiet"],
    ],
    // idle: authoritative — both windows go, the spell and the send end.
    [
      idle,
      "idle ends a claimed spell: claim, deferral, hold, starting and the send all go",
      {
        activity: "busy",
        spell: "claimed",
        deferred: true,
        hold: "held",
        starting: true,
        send: PENDING,
        voice: "speaking",
      },
      {
        activity: "idle",
        spell: "quiet",
        deferred: false,
        hold: "free",
        starting: false,
        send: { kind: "none" },
      },
      ["cancelQuiet", "cancelDebounce"],
    ],
    [
      idle,
      "idle while debouncing: the window is cancelled and no debounce re-opens for the ended send",
      { activity: "busy", spell: "debouncing", send: { kind: "markOnly", sentOn: "u-1" } },
      { activity: "idle", spell: "quiet", send: { kind: "none" } },
      ["cancelQuiet", "cancelDebounce"],
    ],
    [
      idle,
      "idle in a quiet window ends the spell at once, without waiting for it",
      { activity: "attention", spell: "quietWindow", starting: true },
      { activity: "idle", spell: "quiet", starting: false },
      ["cancelQuiet", "cancelDebounce"],
    ],
    [
      idle,
      "idle leaves answered and the newest answer alone",
      { activity: "busy", spell: "claimed", answered: true, newest: { id: "a-1" } },
      { activity: "idle", spell: "quiet" },
      ["cancelQuiet", "cancelDebounce"],
    ],
    [
      idle,
      "a re-broadcast of idle changes nothing",
      { activity: "idle", spell: "quiet", hold: "held" },
      "same",
      [],
    ],
  ];

  it.each(rows)("%#: %s", (event, _label, before, after, effects) => {
    checkRow(event, before, after, effects);
  });

  it("[ADR-0016] a claim keeps the body through attention gaps, end to end", () => {
    let facts = at({ activity: "busy", spell: "claimed" });
    for (const event of [attention, busy, { type: "debounceElapsed" } as const, attention, busy]) {
      facts = step(facts, event).facts;
      expect(derive(facts)).toBe(AGENT_HAS_THE_BODY);
    }
  });
});

describe("event: watch", () => {
  const watch: Event = { type: "watch" };
  const rows: ReadonlyArray<Row> = [
    [
      "a busy session with no send, no starting, no claim and not answered gets a window",
      { activity: "busy", spell: "quiet" },
      { spell: "debouncing" },
      ["startDebounce"],
    ],
    ["an attention session gets no window", { activity: "attention", spell: "quiet" }, "same", []],
    ["an idle session gets no window", { activity: "idle", spell: "quiet" }, "same", []],
    ["a pending send withholds the window", { send: PENDING }, "same", []],
    [
      "a mark-only send withholds the window",
      { send: { kind: "markOnly", sentOn: null } },
      "same",
      [],
    ],
    ["a launcher press withholds the window", { starting: true }, "same", []],
    ["a claim needs no window", { spell: "claimed" }, "same", []],
    ["a claim re-debouncing needs no second window", { spell: "claimedDebouncing" }, "same", []],
    ["an answered spell owes no window", { answered: true }, "same", []],
    ["a window already running is the window this spell gets", { spell: "debouncing" }, "same", []],
    [
      "a hold does not withhold the window (it outranks the claim in derive)",
      { hold: "held" },
      { spell: "debouncing" },
      ["startDebounce"],
    ],
  ];

  it.each(rows)("%#: %s", (_label, before, after, effects) => {
    checkRow(watch, before, after, effects);
  });
});

describe("event: debounceElapsed", () => {
  const elapsed: Event = { type: "debounceElapsed" };
  const rows: ReadonlyArray<Row> = [
    [
      "busy at the end of the window earns the claim, not deferred when silent",
      { activity: "busy", spell: "debouncing", voice: "silent" },
      { spell: "claimed", deferred: false },
      [],
    ],
    [
      "busy at the end of the window while speaking earns a deferred claim",
      { activity: "busy", spell: "debouncing", voice: "speaking" },
      { spell: "claimed", deferred: true },
      [],
    ],
    [
      "a claim re-debouncing re-asks the deferral against the voice now",
      { activity: "busy", spell: "claimedDebouncing", voice: "speaking", deferred: false },
      { spell: "claimed", deferred: true },
      [],
    ],
    [
      "a claim re-debouncing while silent clears a stale deferral",
      { activity: "busy", spell: "claimedDebouncing", voice: "silent", deferred: true },
      { spell: "claimed", deferred: false },
      [],
    ],
    [
      "not busy at the end of the window: the window closes and nothing is claimed",
      { activity: "attention", spell: "debouncing", voice: "speaking" },
      { spell: "quiet" },
      [],
    ],
    [
      "[NO-TIMER] the hold is no timer's: a debounce elapsing under a hold leaves it held",
      { activity: "busy", spell: "debouncing", hold: "held" },
      { spell: "claimed", hold: "held" },
      [],
    ],
    ...ALL_SPELLS.filter((s) => s !== "debouncing" && s !== "claimedDebouncing").map(
      (spell): Row => [
        `a closed window (${spell}) is a no-op`,
        { spell, voice: "speaking" },
        "same",
        [],
      ],
    ),
  ];

  it.each(rows)("%#: %s", (_label, before, after, effects) => {
    checkRow(elapsed, before, after, effects);
  });

  it("[NO-TIMER] a claim earned under a hold does not take the body", () => {
    const { facts } = step(at({ activity: "busy", spell: "debouncing", hold: "held" }), elapsed);
    expect(derive(facts).waiting).toBe(false);
  });
});

describe("event: quietElapsed", () => {
  const elapsed: Event = { type: "quietElapsed" };
  const rows: ReadonlyArray<Row> = [
    [
      "the quiet window elapsing ends the spell: claim, deferral, hold and starting cleared",
      {
        activity: "attention",
        spell: "quietWindow",
        deferred: true,
        hold: "held",
        starting: true,
      },
      { spell: "quiet", deferred: false, hold: "free", starting: false },
      [],
    ],
    [
      "the end of the spell is not the end of the send, nor of answered",
      { activity: "attention", spell: "quietWindow", send: PENDING, answered: true },
      { spell: "quiet" },
      [],
    ],
    [
      "an unclaimed quiet window elapsing ends the spell too (starting and hold go)",
      { activity: "attention", spell: "unclaimedQuietWindow", starting: true, hold: "held" },
      { spell: "quiet", starting: false, hold: "free" },
      [],
    ],
    [
      "busy is back when the window elapses: the window closes and the claim stays",
      { activity: "busy", spell: "quietWindow", starting: true },
      { spell: "claimed" },
      [],
    ],
    ...ALL_SPELLS.filter((s) => s !== "quietWindow" && s !== "unclaimedQuietWindow").map(
      (spell): Row => [
        `a closed window (${spell}) is a no-op`,
        { activity: "attention", spell, hold: "held", starting: true },
        "same",
        [],
      ],
    ),
  ];

  it.each(rows)("%#: %s", (_label, before, after, effects) => {
    checkRow(elapsed, before, after, effects);
  });

  it("busy back first cancels the quiet window, so its elapse ends nothing", () => {
    let facts = at({ activity: "busy", spell: "claimed", starting: true });
    facts = step(facts, { type: "activity", state: "attention" }).facts;
    facts = step(facts, { type: "activity", state: "busy" }).facts;
    const result = step(facts, elapsed);
    expect(result.facts).toBe(facts);
    expect(result.facts.spell).toBe("claimedDebouncing");
    expect(result.facts.starting).toBe(true);
  });
});

describe("stepHandlers", () => {
  it("a handler record missing an event type is a type error", () => {
    const identity = (facts: Facts) => ({ facts, effects: [] });
    const incomplete = {
      activity: identity,
      watch: identity,
      beginWaiting: identity,
      agentStarting: identity,
      showWave: identity,
      speaking: identity,
      utterance: identity,
      transport: identity,
      hold: identity,
      release: identity,
      newestAnswer: identity,
      forget: identity,
      debounceElapsed: identity,
      // @ts-expect-error — `quietElapsed` is missing, so the record does not satisfy StepHandlers.
    } satisfies StepHandlers;
    expect(Object.keys(incomplete)).not.toContain("quietElapsed");
  });
});
