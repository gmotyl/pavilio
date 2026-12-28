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
    ["pending send, deferred claim", "free", "pending", "claimed", true, false, MARK_ONLY],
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
    ["starting, deferred", "free", "none", "claimed", true, true, SETTLED],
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

/**
 * A {@link Row} for a table whose rows vary the event. The label stays the
 * first cell so the `%s` of the test name renders it, not the event object.
 */
type EventRow = readonly [
  label: string,
  event: Event,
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
  // A deep copy taken before the step: `at` copies only the top level, so a
  // nested object (`send`, `newest`) written in place would change any
  // shallow "expected" copy along with the input.
  const untouched = structuredClone(from);
  const result = step(from, event);
  if (after === "same") expect(result.facts).toBe(from);
  else expect(result.facts).toEqual({ ...from, ...after });
  expect(result.effects).toEqual(effects);
  // Immutability: the facts handed in are never written to, at any depth.
  expect(from).toEqual(untouched);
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

  const rows: ReadonlyArray<EventRow> = [
    // busy: a fresh spell, weighed by the debounce window.
    [
      "busy in quiet opens the debounce window and clears answered",
      busy,
      { activity: "idle", spell: "quiet", answered: true },
      { activity: "busy", spell: "debouncing", answered: false },
      ["cancelQuiet", "startDebounce"],
    ],
    [
      "busy during an unclaimed quiet window: the silence was a gap, a fresh window opens",
      busy,
      { activity: "attention", spell: "unclaimedQuietWindow" },
      { activity: "busy", spell: "debouncing" },
      ["cancelQuiet", "startDebounce"],
    ],
    [
      "[ADR-0016] a claim keeps the body through attention gaps: busy back keeps the claim",
      busy,
      { activity: "attention", spell: "quietWindow" },
      { activity: "busy", spell: "claimedDebouncing" },
      ["cancelQuiet", "startDebounce"],
    ],
    [
      "busy leaves starting, the send, the hold and the deferral alone",
      busy,
      { activity: "idle", starting: true, send: PENDING, hold: "held", deferred: true },
      { activity: "busy", spell: "debouncing" },
      ["cancelQuiet", "startDebounce"],
    ],
    [
      "a re-broadcast of the state already seen changes nothing (an open debounce is not re-armed)",
      busy,
      { activity: "busy", spell: "debouncing" },
      "same",
      [],
    ],
    // attention: ambiguous — the quiet window decides, nothing is given back.
    [
      "[ADR-0016] a claim keeps the body through attention gaps: attention opens the quiet window",
      attention,
      { activity: "busy", spell: "claimed" },
      { activity: "attention", spell: "quietWindow" },
      ["cancelDebounce", "startQuiet"],
    ],
    [
      "attention while claimed and re-debouncing drops the debounce, keeps the claim",
      attention,
      { activity: "busy", spell: "claimedDebouncing" },
      { activity: "attention", spell: "quietWindow" },
      ["cancelDebounce", "startQuiet"],
    ],
    [
      "attention while debouncing drops the window unclaimed; a quiet window still runs",
      attention,
      { activity: "busy", spell: "debouncing", starting: true },
      { activity: "attention", spell: "unclaimedQuietWindow" },
      ["cancelDebounce", "startQuiet"],
    ],
    [
      "attention on a quiet idle session still opens a quiet window",
      attention,
      { activity: "idle", spell: "quiet" },
      { activity: "attention", spell: "unclaimedQuietWindow" },
      ["cancelDebounce", "startQuiet"],
    ],
    [
      "attention gives nothing back at once: deferral, hold, starting and send stay",
      attention,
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
      "idle ends a claimed spell: claim, deferral, hold, starting and the send all go",
      idle,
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
      "idle while debouncing: the window is cancelled and no debounce re-opens for the ended send",
      idle,
      { activity: "busy", spell: "debouncing", send: { kind: "markOnly", sentOn: "u-1" } },
      { activity: "idle", spell: "quiet", send: { kind: "none" } },
      ["cancelQuiet", "cancelDebounce"],
    ],
    [
      "idle in a quiet window ends the spell at once, without waiting for it",
      idle,
      { activity: "attention", spell: "quietWindow", starting: true },
      { activity: "idle", spell: "quiet", starting: false },
      ["cancelQuiet", "cancelDebounce"],
    ],
    [
      "idle leaves answered and the newest answer alone",
      idle,
      { activity: "busy", spell: "claimed", answered: true, newest: { id: "a-1" } },
      { activity: "idle", spell: "quiet" },
      ["cancelQuiet", "cancelDebounce"],
    ],
    [
      "a re-broadcast of idle changes nothing",
      idle,
      { activity: "idle", spell: "quiet", hold: "held" },
      "same",
      [],
    ],
  ];

  it.each(rows)("%#: %s", (_label, event, before, after, effects) => {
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
      "a claim re-debouncing keeps a wave on the body there, though the voice is speaking",
      { activity: "busy", spell: "claimedDebouncing", voice: "speaking", deferred: false },
      { spell: "claimed", deferred: false },
      [],
    ],
    [
      "a claim re-debouncing under a hold re-asks the deferral against the voice now",
      {
        activity: "busy",
        spell: "claimedDebouncing",
        voice: "speaking",
        deferred: false,
        hold: "held",
      },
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

// ---------------------------------------------------------------------------
// step — user, voice and answer events. Each row reproduces the store's
// exported function of the same name: `beginWaiting`, `noteAgentStarting`,
// `showWave`, `noteSpeaking`, `noteUtterance` (through `endSend`),
// `noteTransport`, `holdAnswer`, `releaseAnswer`, `noteNewestAnswer` and
// `forgetAnswerWaiting`. Which events create an entry is the store's concern.
// ---------------------------------------------------------------------------

describe("event: beginWaiting", () => {
  const send: Event = { type: "beginWaiting", sentOn: "u-7" };
  const rows: ReadonlyArray<Row> = [
    [
      "a send is pending on the utterance under the cursor",
      { spell: "quiet" },
      { send: { kind: "pending", sentOn: "u-7" } },
      ["cancelDebounce"],
    ],
    [
      "a send spends a running debounce window",
      { spell: "debouncing" },
      { spell: "quiet", send: { kind: "pending", sentOn: "u-7" } },
      ["cancelDebounce"],
    ],
    [
      "a send keeps a claim re-debouncing, but spends its window",
      { spell: "claimedDebouncing" },
      { spell: "claimed", send: { kind: "pending", sentOn: "u-7" } },
      ["cancelDebounce"],
    ],
    [
      "a send leaves a quiet window running",
      { activity: "attention", spell: "quietWindow" },
      { send: { kind: "pending", sentOn: "u-7" } },
      ["cancelDebounce"],
    ],
    [
      "a send clears the deferral and answered",
      { spell: "claimed", deferred: true, answered: true },
      { deferred: false, answered: false, send: { kind: "pending", sentOn: "u-7" } },
      ["cancelDebounce"],
    ],
    [
      "a send re-opens a mark-only send as pending on the new id",
      { send: { kind: "markOnly", sentOn: "u-1" } },
      { send: { kind: "pending", sentOn: "u-7" } },
      ["cancelDebounce"],
    ],
    [
      "a send leaves starting, the voice and the newest answer alone",
      { starting: true, voice: "speaking", newest: { id: "a-1" } },
      // The launcher's wave is on the body, so the send has nothing to wait for.
      { send: { kind: "pending", sentOn: "u-7" } },
      ["cancelDebounce"],
    ],
    [
      "[HOLD] send releases the hold",
      { hold: "held", spell: "claimed" },
      { hold: "free", send: { kind: "pending", sentOn: "u-7" } },
      ["cancelDebounce"],
    ],
  ];

  it.each(rows)("%#: %s", (_label, before, after, effects) => {
    checkRow(send, before, after, effects);
  });
});

describe("event: agentStarting", () => {
  const press: Event = { type: "agentStarting" };
  const rows: ReadonlyArray<Row> = [
    ["a launcher press sets starting", { spell: "quiet" }, { starting: true }, ["cancelDebounce"]],
    [
      "a launcher press spends a running debounce window",
      { spell: "debouncing" },
      { spell: "quiet", starting: true },
      ["cancelDebounce"],
    ],
    [
      "a launcher press clears the deferral and leaves the send alone",
      { spell: "claimed", deferred: true, send: { kind: "markOnly", sentOn: "u-1" } },
      { starting: true, deferred: false },
      ["cancelDebounce"],
    ],
    [
      "a launcher press leaves answered alone",
      { answered: true },
      { starting: true },
      ["cancelDebounce"],
    ],
    [
      "[HOLD] a launcher press releases the hold",
      { hold: "held" },
      { starting: true, hold: "free" },
      ["cancelDebounce"],
    ],
  ];

  it.each(rows)("%#: %s", (_label, before, after, effects) => {
    checkRow(press, before, after, effects);
  });
});

describe("event: showWave", () => {
  const show: Event = { type: "showWave" };
  const rows: ReadonlyArray<Row> = [
    [
      "on an attention session nothing changes",
      { activity: "attention", spell: "quiet", hold: "held" },
      "same",
      [],
    ],
    [
      "on an idle session nothing changes",
      { activity: "idle", spell: "quiet", hold: "held" },
      "same",
      [],
    ],
    [
      "on a busy unclaimed session the claim is granted, deferred from a silent voice",
      { spell: "quiet", voice: "silent" },
      { spell: "claimed", deferred: false },
      ["cancelDebounce"],
    ],
    [
      "on a busy unclaimed session the claim defers behind the sentence being read",
      { spell: "quiet", voice: "speaking" },
      { spell: "claimed", deferred: true },
      ["cancelDebounce"],
    ],
    [
      "a running debounce window is spent by the claim",
      { spell: "debouncing", voice: "silent" },
      { spell: "claimed" },
      ["cancelDebounce"],
    ],
    [
      "a claim re-debouncing loses its window and keeps the claim",
      { spell: "claimedDebouncing", voice: "speaking" },
      { spell: "claimed" },
      ["cancelDebounce"],
    ],
    [
      "(PR #251) a wave already on the body is not re-deferred by a voice that started later",
      { spell: "claimed", deferred: false, voice: "speaking" },
      {},
      ["cancelDebounce"],
    ],
    [
      "(PR #251) a deferred claim is re-asked against a voice now silent",
      { spell: "claimed", deferred: true, voice: "silent" },
      { deferred: false },
      ["cancelDebounce"],
    ],
    [
      "(PR #251) a held claim is re-asked against the voice now",
      { spell: "claimed", deferred: false, voice: "speaking", hold: "held" },
      { deferred: true, hold: "free" },
      ["cancelDebounce"],
    ],
    [
      "[HOLD] showing the wave releases the hold",
      { spell: "quiet", hold: "held" },
      { spell: "claimed", hold: "free" },
      ["cancelDebounce"],
    ],
    [
      "the send, its mark, starting and answered are left as they are",
      { spell: "quiet", send: { kind: "markOnly", sentOn: "u-1" }, starting: true, answered: true },
      { spell: "claimed" },
      ["cancelDebounce"],
    ],
  ];

  it.each(rows)("%#: %s", (_label, before, after, effects) => {
    checkRow(show, before, after, effects);
  });

  it.each<Spell>(ALL_SPELLS)("is idempotent from %s", (spell) => {
    for (const voice of ["silent", "speaking"] as const) {
      const once = step(at({ spell, voice, hold: "held", deferred: true }), show);
      const twice = step(once.facts, show);
      expect(twice.facts).toEqual(once.facts);
      expect(twice.effects).toEqual(once.effects);
    }
  });
});

describe("event: speaking", () => {
  const on: Event = { type: "speaking", speaking: true };
  const off: Event = { type: "speaking", speaking: false };
  const rows: ReadonlyArray<EventRow> = [
    ["the voice starts reading", on, { voice: "silent" }, { voice: "speaking" }, []],
    [
      "a voice starting does not defer a claim already made",
      on,
      { voice: "silent", spell: "claimed", deferred: false },
      { voice: "speaking" },
      [],
    ],
    ["a re-told voice changes nothing", on, { voice: "speaking", deferred: true }, "same", []],
    [
      "the voice stopping clears the deferral",
      off,
      { voice: "speaking", spell: "claimed", deferred: true },
      { voice: "silent", deferred: false },
      [],
    ],
    ["a re-told silence changes nothing", off, { voice: "silent", deferred: true }, "same", []],
  ];

  it.each(rows)("%#: %s", (_label, event, before, after, effects) => {
    checkRow(event, before, after, effects);
  });
});

describe("event: utterance", () => {
  const reply: Event = { type: "utterance", id: "u-2" };
  const rows: ReadonlyArray<EventRow> = [
    ["no send: nothing to end", reply, { send: { kind: "none" } }, "same", []],
    [
      "the id the draft was sent on is not the reply",
      { type: "utterance", id: "u-1" },
      { send: PENDING },
      "same",
      [],
    ],
    [
      "the reply ends the send and a busy unclaimed session re-opens the window",
      reply,
      { send: PENDING, spell: "quiet" },
      { send: { kind: "none" }, spell: "debouncing" },
      ["startDebounce"],
    ],
    [
      "a mark-only send ends on the reply too",
      reply,
      { send: { kind: "markOnly", sentOn: "u-1" }, spell: "quiet" },
      { send: { kind: "none" }, spell: "debouncing" },
      ["startDebounce"],
    ],
    [
      "a null cursor is a different id from a send made on an utterance",
      { type: "utterance", id: null },
      { send: PENDING, activity: "idle" },
      { send: { kind: "none" } },
      [],
    ],
    [
      "a send made on a null cursor ends on the first utterance",
      reply,
      { send: { kind: "pending", sentOn: null }, activity: "attention" },
      { send: { kind: "none" } },
      [],
    ],
    [
      "a claim already granted needs no window",
      reply,
      { send: PENDING, spell: "claimed" },
      { send: { kind: "none" } },
      [],
    ],
    [
      "a window already running is the window this spell gets",
      reply,
      { send: PENDING, spell: "debouncing" },
      { send: { kind: "none" } },
      [],
    ],
    [
      "[ADR-0018] continuing output after an arrival does not re-arm when the send ends",
      reply,
      { send: PENDING, spell: "quiet", answered: true },
      { send: { kind: "none" } },
      [],
    ],
    [
      "a session no longer busy owes no window",
      reply,
      { send: PENDING, activity: "attention", spell: "quiet" },
      { send: { kind: "none" } },
      [],
    ],
    [
      "[HOLD] a moving cursor alone does not release the hold (only an arrival does)",
      reply,
      { send: PENDING, spell: "quiet", hold: "held" },
      { send: { kind: "none" }, spell: "debouncing" },
      ["startDebounce"],
    ],
  ];

  it.each(rows)("%#: %s", (_label, event, before, after, effects) => {
    checkRow(event, before, after, effects);
  });
});

describe("event: transport", () => {
  const press: Event = { type: "transport" };
  const rows: ReadonlyArray<Row> = [
    [
      "a pending send shrinks to its mark",
      { send: PENDING },
      { send: { kind: "markOnly", sentOn: "u-1" } },
      [],
    ],
    ["a mark-only send stays as it is", { send: { kind: "markOnly", sentOn: "u-1" } }, "same", []],
    ["no send: the press is not the hold", { send: { kind: "none" }, spell: "claimed" }, "same", []],
  ];

  it.each(rows)("%#: %s", (_label, before, after, effects) => {
    checkRow(press, before, after, effects);
  });
});

describe("event: hold", () => {
  const hold: Event = { type: "hold" };
  const rows: ReadonlyArray<Row> = [
    ["a hold is taken on a free session", { hold: "free" }, { hold: "held" }, []],
    ["a hold is taken under a claim", { hold: "free", spell: "claimed" }, { hold: "held" }, []],
    ["a hold already standing changes nothing", { hold: "held" }, "same", []],
  ];

  it.each(rows)("%#: %s", (_label, before, after, effects) => {
    checkRow(hold, before, after, effects);
  });

  it("[NO-TIMER] taking a hold starts and cancels no window", () => {
    for (const spell of ALL_SPELLS) {
      expect(step(at({ spell }), hold).effects).toEqual([]);
    }
  });
});

describe("event: release", () => {
  const release: Event = { type: "release" };
  const rows: ReadonlyArray<Row> = [
    [
      "[HOLD] Next answer releases the hold",
      { hold: "held", spell: "claimed" },
      { hold: "free" },
      [],
    ],
    ["a release with no hold changes nothing", { hold: "free" }, "same", []],
  ];

  it.each(rows)("%#: %s", (_label, before, after, effects) => {
    checkRow(release, before, after, effects);
  });

  it("[HOLD] Next answer hands the body back to a claim", () => {
    const { facts } = step(at({ hold: "held", spell: "claimed" }), release);
    expect(derive(facts)).toBe(AGENT_HAS_THE_BODY);
  });
});

describe("event: newestAnswer", () => {
  const other: Event = { type: "newestAnswer", id: "a-2" };
  /** A row plus the `wasHeld` outcome it returns. */
  const rows: ReadonlyArray<readonly [...EventRow, boolean]> = [
    [
      "the first push only seeds the newest answer",
      other,
      { newest: null, spell: "claimed", hold: "held", starting: true },
      { newest: { id: "a-2" } },
      [],
      false,
    ],
    [
      "a seeding push of null is still a seed",
      { type: "newestAnswer", id: null },
      { newest: null, spell: "quietWindow" },
      { newest: { id: null } },
      [],
      false,
    ],
    [
      "the same id is no arrival",
      { type: "newestAnswer", id: "a-1" },
      { newest: { id: "a-1" }, spell: "claimed", hold: "held" },
      "same",
      [],
      false,
    ],
    [
      "[ADR-0018] an arrival ends the spell",
      other,
      {
        newest: { id: "a-1" },
        spell: "claimed",
        deferred: true,
        starting: true,
        voice: "speaking",
      },
      {
        newest: { id: "a-2" },
        spell: "quiet",
        deferred: false,
        starting: false,
        answered: true,
      },
      ["cancelDebounce", "cancelQuiet"],
      false,
    ],
    [
      "[ADR-0018] an arrival cancels a debounce still weighing the spell",
      other,
      { newest: { id: "a-1" }, spell: "debouncing" },
      { newest: { id: "a-2" }, spell: "quiet", answered: true },
      ["cancelDebounce", "cancelQuiet"],
      false,
    ],
    [
      "[ADR-0018] an arrival cancels the quiet window that would have ended the spell",
      other,
      { activity: "attention", newest: { id: "a-1" }, spell: "quietWindow" },
      { newest: { id: "a-2" }, spell: "quiet", answered: true },
      ["cancelDebounce", "cancelQuiet"],
      false,
    ],
    [
      "an arrival from an id to null is still an arrival",
      { type: "newestAnswer", id: null },
      { newest: { id: "a-1" }, spell: "claimed" },
      { newest: { id: null }, spell: "quiet", answered: true },
      ["cancelDebounce", "cancelQuiet"],
      false,
    ],
    [
      "an arrival leaves the send and the activity alone",
      other,
      { newest: { id: "a-1" }, send: PENDING, activity: "busy" },
      { newest: { id: "a-2" }, answered: true },
      ["cancelDebounce", "cancelQuiet"],
      false,
    ],
    [
      "[HOLD] new utterance: an arriving answer releases the hold and says so",
      other,
      { newest: { id: "a-1" }, hold: "held", spell: "claimed" },
      { newest: { id: "a-2" }, hold: "free", spell: "quiet", answered: true },
      ["cancelDebounce", "cancelQuiet"],
      true,
    ],
  ];

  it.each(rows)("%#: %s", (_label, event, before, after, effects, wasHeld) => {
    checkRow(event, before, after, effects);
    expect(step(at(before), event).outcome).toEqual({ wasHeld });
  });

  it("[ADR-0018] continuing output after an arrival does not re-arm", () => {
    let facts = at({ activity: "busy", spell: "claimed", newest: { id: "a-1" } });
    facts = step(facts, other).facts;
    // The PTY keeps repainting: the server re-broadcasts busy, a remount
    // re-opens the watch, and the cursor reaches the reply after it landed.
    for (const event of [
      { type: "activity", state: "busy" },
      { type: "watch" },
      { type: "debounceElapsed" },
    ] as const) {
      const result = step(facts, event);
      expect(result.effects).toEqual([]);
      facts = result.facts;
      expect(derive(facts)).toBe(SETTLED);
    }
  });

  it("[ADR-0018] a fresh busy spell after leaving busy is debounced again", () => {
    let facts = step(at({ spell: "claimed", newest: { id: "a-1" } }), other).facts;
    facts = step(facts, { type: "activity", state: "attention" }).facts;
    const result = step(facts, { type: "activity", state: "busy" });
    expect(result.facts.spell).toBe("debouncing");
    expect(result.facts.answered).toBe(false);
  });
});

describe("event: forget", () => {
  const forget: Event = { type: "forget" };

  it.each<Spell>(ALL_SPELLS)("cancels every window and leaves none open from %s", (spell) => {
    const before = at({
      spell,
      send: PENDING,
      hold: "held",
      starting: true,
      deferred: true,
      answered: true,
      voice: "speaking",
      newest: { id: "a-1" },
    });
    const result = step(before, forget);
    expect(result.effects).toEqual(["cancelDebounce", "cancelQuiet"]);
    expect(result.facts).toEqual(initialFacts("busy"));
    expect(before.spell).toBe(spell);
  });
});

// ---------------------------------------------------------------------------
// The wave step. Each row reproduces the speech host's `onPrevious`/`onNext`
// before the move: `stepsOffTheWave`/`stepsOntoTheWave` read off the facts
// BEFORE the press, then `noteTransport`, then `hold`/`release`.
// ---------------------------------------------------------------------------

type WaveOutcome = "offWave" | "ontoWave" | "moved" | "none";

describe("event: transportBack", () => {
  const back = (hasAnswerUnderCursor: boolean, hasOlderAnswer: boolean): Event => ({
    type: "transportBack",
    hasAnswerUnderCursor,
    hasOlderAnswer,
  });
  const MARKED: Facts["send"] = { kind: "markOnly", sentOn: "u-1" };
  const rows: ReadonlyArray<readonly [Event, ...Row, WaveOutcome]> = [
    [
      back(true, true),
      "[WAVE-STEP] back from the wave lands on the newest answer",
      { send: PENDING },
      { send: MARKED, hold: "held" },
      [],
      "offWave",
    ],
    [
      back(true, false),
      "[WAVE-STEP] back from the wave lands on the newest answer under an agent claim",
      { spell: "claimed" },
      { hold: "held" },
      [],
      "offWave",
    ],
    [
      back(false, false),
      "a cell that has never spoken adds no wave position",
      { spell: "claimed" },
      "same",
      [],
      "none",
    ],
    [
      back(false, true),
      "with no answer under the cursor the wave is no position: an older answer is a move",
      { send: PENDING },
      { send: MARKED, hold: "held" },
      [],
      "moved",
    ],
    [
      back(true, true),
      "a deferred claim is no wave: the press steps to the older answer",
      { spell: "claimed", deferred: true },
      { hold: "held" },
      [],
      "moved",
    ],
    [
      back(true, true),
      "off the wave, an older answer is a move and takes the hold",
      {},
      { hold: "held" },
      [],
      "moved",
    ],
    [
      back(true, true),
      "a held cell steps further back and keeps its hold",
      { spell: "claimed", hold: "held" },
      "same",
      [],
      "moved",
    ],
    [
      back(true, false),
      "a press with nowhere to go marks the transport and leaves no hold",
      { send: { kind: "markOnly", sentOn: "u-1" } },
      "same",
      [],
      "none",
    ],
    [
      back(true, false),
      "a press with nowhere to go still marks a pending send, and keeps a standing hold",
      { send: PENDING, hold: "held" },
      { send: MARKED },
      [],
      "none",
    ],
  ];

  it.each(rows)("%#: %s", (event, _label, before, after, effects, outcome) => {
    checkRow(event, before, after, effects);
    expect(step(at(before), event).outcome).toEqual({ step: outcome });
  });

  it("[WAVE-STEP] the wave is read before the press marks the send", () => {
    // A pending send owns the body; the mark the press leaves would read as
    // off the wave. Asked afterwards, the press would hold AND step.
    const { facts, outcome } = step(at({ send: PENDING, spell: "quiet" }), back(true, true));
    expect(outcome).toEqual({ step: "offWave" });
    expect(derive(facts)).toBe(MARK_ONLY);
  });

  it("[NO-TIMER] a backward press starts and cancels no window", () => {
    for (const spell of ALL_SPELLS) {
      expect(step(at({ spell, send: PENDING }), back(true, true)).effects).toEqual([]);
    }
  });
});

describe("event: transportForward", () => {
  const forward = (atNewest: boolean, pendingEmpty: boolean): Event => ({
    type: "transportForward",
    atNewest,
    pendingEmpty,
  });
  const MARKED: Facts["send"] = { kind: "markOnly", sentOn: "u-1" };
  const rows: ReadonlyArray<readonly [Event, ...Row, WaveOutcome]> = [
    [
      forward(true, true),
      "[HOLD] step onto the wave releases",
      { spell: "claimed", hold: "held" },
      { hold: "free" },
      [],
      "ontoWave",
    ],
    [
      forward(true, true),
      "[HOLD] step onto the wave releases and marks a pending send",
      { send: PENDING, hold: "held" },
      { send: MARKED, hold: "free" },
      [],
      "ontoWave",
    ],
    [
      forward(false, true),
      "from history the press is a move and the hold survives",
      { send: PENDING, hold: "held" },
      { send: MARKED },
      [],
      "moved",
    ],
    [
      forward(true, false),
      "with a backlog the wave sits above it: the press is a move",
      { spell: "claimed", hold: "held" },
      "same",
      [],
      "moved",
    ],
    [
      forward(true, true),
      "no hold: there is no wave to step onto",
      { spell: "claimed" },
      "same",
      [],
      "moved",
    ],
    [
      forward(false, false),
      "no hold: a pending send is marked and the press is a move",
      { send: PENDING },
      { send: MARKED },
      [],
      "moved",
    ],
  ];

  it.each(rows)("%#: %s", (event, _label, before, after, effects, outcome) => {
    checkRow(event, before, after, effects);
    expect(step(at(before), event).outcome).toEqual({ step: outcome });
  });

  it("[HOLD] step onto the wave hands the body back to a claim", () => {
    const { facts } = step(at({ spell: "claimed", hold: "held" }), forward(true, true));
    expect(derive(facts)).toBe(AGENT_HAS_THE_BODY);
  });

  it("[NO-TIMER] a forward press starts and cancels no window", () => {
    for (const spell of ALL_SPELLS) {
      expect(step(at({ spell, hold: "held" }), forward(true, true)).effects).toEqual([]);
    }
  });
});

describe("[HOLD] agent stopping releases the hold", () => {
  it.each<readonly [string, Facts, Event]>([
    [
      "idle",
      at({ activity: "busy", spell: "claimed", hold: "held" }),
      { type: "activity", state: "idle" },
    ],
    [
      "quiet window elapsed",
      at({ activity: "attention", spell: "quietWindow", hold: "held" }),
      { type: "quietElapsed" },
    ],
  ])("[HOLD] agent stopping (%s) releases the hold", (_label, before, event) => {
    expect(step(before, event).facts.hold).toBe("free");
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
      transportBack: identity,
      transportForward: identity,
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
