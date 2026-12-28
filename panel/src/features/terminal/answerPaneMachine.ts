/**
 * The answer-pane machine: the pure per-session function from the answer
 * pane's facts and one event to the next facts and the effects to run.
 *
 * It is called only by the waiting store (`answerWaiting.ts`), which owns the
 * timers, the activity subscription and the listeners. Everything here is
 * data in, data out: no timers, no clock, no DOM, and only `import type`
 * imports — the drift gate holds this file to that.
 *
 * The facts fall into four independent regions — the agent spell, the send,
 * the hold and the voice — plus the last activity state seen and the boxed
 * newest-answer id. Why each rule exists is told at length in the header of
 * `answerWaiting.ts`; this file states the rules.
 */
import type { ActivityState } from "./useTerminalActivityChannel";

export interface AnswerWaitingSnapshot {
  /** The pane's body has handed over to the waiting state. */
  readonly waiting: boolean;
  /**
   * A reply to a draft this cell sent is still expected. True for as long as
   * that wait lasts — including after a transport press has taken the body back
   * to the answer, which is what keeps the mark on the play button.
   */
  readonly pending: boolean;
}

/** The shared "nothing is pending here" snapshot — one object, so a cell with no
 *  entry hands `useSyncExternalStore` the same reference every read. */
export const SETTLED: AnswerWaitingSnapshot = Object.freeze({ waiting: false, pending: false });

export const BODY_HANDED_OVER: AnswerWaitingSnapshot = Object.freeze({
  waiting: true,
  pending: true,
});

export const MARK_ONLY: AnswerWaitingSnapshot = Object.freeze({ waiting: false, pending: true });

/** The agent took the body on its own account: no draft of yours is outstanding. */
export const AGENT_HAS_THE_BODY: AnswerWaitingSnapshot = Object.freeze({
  waiting: true,
  pending: false,
});

/**
 * The agent spell region: whether the agent has a claim on the body, and which
 * of the two windows — at most one at a time — is running.
 *
 * - `quiet` — no window running and no claim,
 * - `debouncing` — a busy spell is weighing whether its output is work,
 * - `claimed` — the busy spell outlived the window: the agent has a claim on
 *   the body (the agent claim),
 * - `quietWindow` — still claimed, while a spell of silence is weighing
 *   whether the agent stopped,
 * - `claimedDebouncing` — still claimed, and busy came back during the quiet
 *   window: a fresh debounce runs, and its elapse re-asks the deferral against
 *   the voice at that moment,
 * - `unclaimedQuietWindow` — no claim, yet a spell of silence is being
 *   weighed: `attention` arrived before the debounce elapsed (or on a session
 *   that never went busy), and the elapse still ends the spell — the hold and
 *   a launcher press go with it.
 *
 * The last two are not in the plan's four-state contract; the store's timers
 * reach both today, and each behaves observably differently from its nearest
 * four-state neighbour.
 */
export type Spell =
  | "quiet"
  | "debouncing"
  | "claimed"
  | "quietWindow"
  | "claimedDebouncing"
  | "unclaimedQuietWindow";

export interface Facts {
  /** The last activity state seen. */
  readonly activity: ActivityState;
  readonly spell: Spell;
  /** An arrival ended the spell while the activity may still read busy. */
  readonly answered: boolean;
  /** A launcher press is waiting for the agent it asked for. */
  readonly starting: boolean;
  /** The handover, whoever asked for it, waits for the cell's run to end. */
  readonly deferred: boolean;
  readonly send:
    | { readonly kind: "none" }
    | { readonly kind: "pending" | "markOnly"; readonly sentOn: string | null };
  readonly hold: "free" | "held";
  /** Whether the cell has a run: a paused one still counts as `speaking`. */
  readonly voice: "silent" | "speaking";
  /** The boxed newest-answer id: `null` = never told (the seeding rule). */
  readonly newest: { readonly id: string | null } | null;
}

export type Effect = "startDebounce" | "cancelDebounce" | "startQuiet" | "cancelQuiet";

export type Event =
  | { type: "activity"; state: ActivityState }
  | { type: "watch" }
  | { type: "beginWaiting"; sentOn: string | null }
  | { type: "agentStarting" }
  | { type: "showWave" }
  | { type: "speaking"; speaking: boolean }
  | { type: "utterance"; id: string | null }
  | { type: "transport" }
  | { type: "transportBack"; hasAnswerUnderCursor: boolean; hasOlderAnswer: boolean }
  | { type: "transportForward"; atNewest: boolean; pendingEmpty: boolean }
  | { type: "hold" }
  | { type: "release" }
  | { type: "newestAnswer"; id: string | null }
  | { type: "forget" }
  | { type: "debounceElapsed" }
  | { type: "quietElapsed" };

export interface StepResult {
  facts: Facts;
  effects: readonly Effect[];
  outcome?: { wasHeld: boolean } | { step: WaveStep };
}

/**
 * What a transport press did to the cell's walk, for the speech host that owns
 * the cursor:
 *
 * - `offWave` — a backward press landed on the answer under the cursor: the
 *   cursor stays where it is;
 * - `ontoWave` — a forward press landed back on the wave: the cursor stays;
 * - `moved` — the cursor is the caller's to move, as before the wave;
 * - `none` — a backward press with nowhere to go.
 */
export type WaveStep = "offWave" | "ontoWave" | "moved" | "none";

/** A fresh session: nothing sent, nothing claimed, nothing held, nothing told. */
export function initialFacts(activity: ActivityState): Facts {
  return {
    activity,
    spell: "quiet",
    answered: false,
    starting: false,
    deferred: false,
    send: { kind: "none" },
    hold: "free",
    voice: "silent",
    newest: null,
  };
}

/** Which timer window a spell has running. */
type Window = "none" | "debounce" | "quiet";

const SPELL_PARTS: Readonly<Record<Spell, { readonly claim: boolean; readonly window: Window }>> = {
  quiet: { claim: false, window: "none" },
  debouncing: { claim: false, window: "debounce" },
  unclaimedQuietWindow: { claim: false, window: "quiet" },
  claimed: { claim: true, window: "none" },
  claimedDebouncing: { claim: true, window: "debounce" },
  quietWindow: { claim: true, window: "quiet" },
};

function spellOf(claim: boolean, window: Window): Spell {
  if (window === "debounce") return claim ? "claimedDebouncing" : "debouncing";
  if (window === "quiet") return claim ? "quietWindow" : "unclaimedQuietWindow";
  return claim ? "claimed" : "quiet";
}

/** Whether the agent has a claim on the body — earned, never read off `activity`. */
function claimed(facts: Facts): boolean {
  return SPELL_PARTS[facts.spell].claim;
}

function windowOf(facts: Facts): Window {
  return SPELL_PARTS[facts.spell].window;
}

/** Nothing happened: the very facts handed in, and nothing to run. */
function same(facts: Facts): StepResult {
  return { facts, effects: [] };
}

/** The given (usually changed) facts, with no timer effect to run. */
function noEffects(facts: Facts): StepResult {
  return { facts, effects: [] };
}

/**
 * Opens the debounce window for a busy spell. A window already running is the
 * window this spell gets: re-arming on every further busy event would push the
 * handover back by one window per byte the agent writes. The claim (if any)
 * is kept; nothing is handed over and nothing deferred until the window
 * elapses.
 */
function openDebounce(facts: Facts): StepResult {
  if (windowOf(facts) === "debounce") return same(facts);
  return {
    facts: { ...facts, spell: spellOf(claimed(facts), "debounce") },
    effects: ["startDebounce"],
  };
}

/**
 * Everything a busy spell owns, given back: the agent's claim on the body, the
 * deferral, the hold the user took against work in progress, and any launcher
 * press still waiting for the agent it asked for. One function because it is
 * ONE event — *the agent stopped* — reached by `idle`, an arriving answer and
 * an elapsed quiet window. Every route closes its window first, so the spell
 * is left `quiet`. The send is deliberately not here (see the store).
 */
function endBusySpell(facts: Facts): Facts {
  return { ...facts, spell: "quiet", deferred: false, hold: "free", starting: false };
}

/**
 * Whether a handover asked for now waits behind the player: the cell has a
 * run. A wave already on the body stays there, since taking it off is not
 * what any trigger asks for.
 */
function waitsBehindPlayer(facts: Facts): boolean {
  return facts.voice === "speaking" && !derive(facts).waiting;
}

/**
 * The agent stopped before a pending send got the body: there is nothing left
 * to wave for, so only its mark stays. A send already on the body keeps it.
 */
function lapseHiddenSend(facts: Facts): Facts {
  return derive(facts).waiting ? facts : withMark(facts);
}

/**
 * The spell with its debounce window spent (the claim, if any, kept): what
 * every user gesture does to a window weighing a question it has answered.
 * The `cancelDebounce` effect is emitted whether or not one was running — the
 * store's cancel is idempotent, as today's was.
 */
function spendDebounce(facts: Facts): Spell {
  return windowOf(facts) === "debounce" ? spellOf(claimed(facts), "none") : facts.spell;
}

/**
 * The send is over — the reply landed, or the agent went idle without one.
 * A still-busy agent whose window the send spent is owed a fresh one, unless a
 * claim already holds the body or an arrival has ended the spell (`answered`):
 * then the session still reading busy is the spell's tail (ADR 0018).
 */
function endSend(facts: Facts): StepResult {
  const ended: Facts = { ...facts, send: { kind: "none" } };
  if (ended.activity !== "busy" || claimed(ended) || ended.answered) return noEffects(ended);
  return openDebounce(ended);
}

/** A pending send shrunk to its mark; the very facts back when none is pending. */
function withMark(facts: Facts): Facts {
  if (facts.send.kind !== "pending") return facts;
  return { ...facts, send: { kind: "markOnly", sentOn: facts.send.sentOn } };
}

/**
 * A transport press, as the send wait sees it: a pending send gives the body
 * back and keeps its mark. The send wait only — giving the body back from a
 * claim is the hold. A deferred send has no body to give back, and a pause
 * pressed while it waits must not cost it the wave.
 */
function markTransport(facts: Facts): Facts {
  return facts.deferred ? facts : withMark(facts);
}

/**
 * The hold taken or released. Taking it is unconditional: a hold taken while
 * nothing has the body is already standing when the agent next goes busy. The
 * very facts back when the hold is already so.
 */
function withHold(facts: Facts, hold: Facts["hold"]): Facts {
  return facts.hold === hold ? facts : { ...facts, hold };
}

/**
 * The user's own step onto the wave: it spends the hold and the deferral, as
 * they asked for the wave itself, not for work that raises it.
 */
function ontoTheWave(facts: Facts): Facts {
  return facts.hold === "held" ? { ...facts, hold: "free", deferred: false } : facts;
}

/** One handler per event type, typed against that event's own shape. */
type Handler<K extends Event["type"]> = (
  facts: Facts,
  event: Extract<Event, { type: K }>,
) => StepResult;

export type StepHandlers = { [K in Event["type"]]: Handler<K> };

const stepHandlers = {
  activity(facts, { state }) {
    // The transition, not the reading: a re-broadcast of the state a session
    // was already in has neither started nor finished anything.
    if (state === facts.activity) return same(facts);
    if (state === "busy") {
      // A fresh spell: whatever answer ended the last one says nothing about
      // it. Busy is the one answer a quiet window waits for — the silence was
      // a gap, the claim (if any) stays — and output opens the debounce.
      const gap: Facts = {
        ...facts,
        activity: state,
        answered: false,
        spell: windowOf(facts) === "quiet" ? spellOf(claimed(facts), "none") : facts.spell,
      };
      const opened = openDebounce(gap);
      return { facts: opened.facts, effects: ["cancelQuiet", ...opened.effects] };
    }
    if (state === "idle") {
      // Authoritative: both windows go, the spell ends, and so does the send
      // (whose re-open can never fire from here — the session just left busy).
      return {
        facts: { ...endBusySpell({ ...facts, activity: state }), send: { kind: "none" } },
        effects: ["cancelQuiet", "cancelDebounce"],
      };
    }
    // `attention`: ambiguous, so nothing is given back here. The debounce goes
    // (a spell that stopped producing output has not earned a claim) and the
    // quiet window decides whether the agent stopped.
    const claim = claimed(facts);
    const alreadyQuiet = windowOf(facts) === "quiet";
    return {
      facts: { ...facts, activity: state, spell: spellOf(claim, "quiet") },
      effects: alreadyQuiet ? ["cancelDebounce"] : ["cancelDebounce", "startQuiet"],
    };
  },

  watch(facts) {
    // A session already busy when its watch opens gets a window, never the
    // claim outright — unless a user gesture (a send, a launcher press) has
    // already handed the body over, a claim already holds it, or an arrival
    // has ended the spell. A hold needs no guard: it outranks every claim.
    if (
      facts.activity !== "busy" ||
      facts.send.kind !== "none" ||
      facts.starting ||
      claimed(facts) ||
      facts.answered
    ) {
      return same(facts);
    }
    return openDebounce(facts);
  },

  debounceElapsed(facts) {
    // A closed window is a stale timer: nothing to decide.
    if (windowOf(facts) !== "debounce") return same(facts);
    if (facts.activity !== "busy") {
      return noEffects({ ...facts, spell: spellOf(claimed(facts), "none") });
    }
    // Still busy: the output was work. The claim is granted (or kept), and
    // the deferral is asked against the run at this moment, unless the user's
    // own send or launcher press already has the body.
    const usersWave =
      (facts.send.kind === "pending" || facts.starting) && derive(facts).waiting;
    return noEffects({
      ...facts,
      spell: "claimed",
      deferred: facts.voice === "speaking" && !usersWave,
    });
  },

  quietElapsed(facts) {
    if (windowOf(facts) !== "quiet") return same(facts);
    // A session busy right now never stopped at all.
    if (facts.activity === "busy") {
      return noEffects({ ...facts, spell: spellOf(claimed(facts), "none") });
    }
    return noEffects(endBusySpell(lapseHiddenSend(facts)));
  },

  beginWaiting(facts, { sentOn }) {
    // The user's own decision: no window (a running one is spent, and `endSend`
    // pays it back), and neither a standing hold nor an earlier arrival speaks
    // for this new work. Only the player holds the body back.
    return {
      facts: {
        ...facts,
        spell: spendDebounce(facts),
        send: { kind: "pending", sentOn },
        deferred: waitsBehindPlayer(facts),
        hold: "free",
        answered: false,
      },
      effects: ["cancelDebounce"],
    };
  },

  agentStarting(facts) {
    // A launcher press is a send in every respect but the mark. Its window is
    // spent for good: the wait ends only with the agent stopping.
    return {
      facts: {
        ...facts,
        spell: spendDebounce(facts),
        starting: true,
        deferred: waitsBehindPlayer(facts),
        hold: "free",
      },
      effects: ["cancelDebounce"],
    };
  },

  showWave(facts) {
    if (facts.activity !== "busy") return same(facts);
    // The claim is granted now rather than after the window. A wave already on
    // the body stays there (PR #251); otherwise the run is asked about now.
    return {
      facts: {
        ...facts,
        spell: spellOf(true, windowOf(facts) === "debounce" ? "none" : windowOf(facts)),
        deferred: waitsBehindPlayer(facts),
        hold: "free",
      },
      effects: ["cancelDebounce"],
    };
  },

  speaking(facts, { speaking }) {
    const voice = speaking ? "speaking" : "silent";
    if (voice === facts.voice) return same(facts);
    // The run the deferral waited on has ended. One starting later never
    // defers a handover already made.
    return noEffects({ ...facts, voice, deferred: speaking ? facts.deferred : false });
  },

  utterance(facts, { id }) {
    // Any outstanding send — a mark-only one too — ends on an id other than
    // the one it was sent on.
    if (facts.send.kind === "none" || id === facts.send.sentOn) return same(facts);
    return endSend(facts);
  },

  transport(facts) {
    return noEffects(markTransport(facts));
  },

  transportBack(facts, { hasAnswerUnderCursor, hasOlderAnswer }) {
    // THE WAVE IS A POSITION: one above the newest answer the cell holds, not a
    // lid over it. A backward press from the wave lands on the answer under the
    // cursor and moves it no step; a cell that has never spoken has nothing for
    // the wave to sit on, so there it adds no position.
    //
    // Read BEFORE the press marks the send: a mark-only send no longer owns
    // the body, so asked afterwards the ordinary "sent a draft, pressed
    // Previous to re-read" would hold AND step past the newest answer.
    const offWave = derive(facts).waiting && facts.hold !== "held" && hasAnswerUnderCursor;
    const marked = markTransport(facts);
    // A real move, or the step off the wave, takes the hold. A press with
    // nowhere to go takes none: nothing in that run would clear it, and a
    // standing hold stops the pane handing over to the wave altogether.
    if (!offWave && !hasOlderAnswer) {
      return { facts: marked, effects: [], outcome: { step: "none" } };
    }
    return {
      facts: withHold(marked, "held"),
      effects: [],
      outcome: { step: offWave ? "offWave" : "moved" },
    };
  },

  transportForward(facts, { atNewest, pendingEmpty }) {
    // The last step back onto the wave. The gate is "nothing ahead of the
    // cursor", not "the cursor is on `current`": with a backlog the wave sits
    // above the backlog, and releasing on a queued cell would spend the hold
    // without moving. Read before the press marks the send, as going back.
    const ontoWave = facts.hold === "held" && atNewest && pendingEmpty;
    const marked = markTransport(facts);
    // Anywhere else the hold survives: it stands for exactly as long as the
    // cursor is below the wave.
    if (!ontoWave) return { facts: marked, effects: [], outcome: { step: "moved" } };
    return {
      facts: ontoTheWave(marked),
      effects: [],
      outcome: { step: "ontoWave" },
    };
  },

  hold(facts) {
    return noEffects(withHold(facts, "held"));
  },

  release(facts) {
    return noEffects(ontoTheWave(facts));
  },

  newestAnswer(facts, { id }) {
    const told = facts.newest;
    // `null` is the seeding push: the first thing the surface says is where
    // it stands, not an answer landing — a hold made a moment ago survives it.
    if (told === null) {
      return { facts: { ...facts, newest: { id } }, effects: [], outcome: { wasHeld: false } };
    }
    if (id === told.id) return { facts, effects: [], outcome: { wasHeld: false } };
    // An arrival IS the agent stopping (ADR 0018): both windows go, the spell
    // ends and nothing re-opens on its tail (`answered`). The activity is left
    // as it is, and so is a send, unless the answer beat it to the body. The
    // answer it was sent on is not its reply, so then it goes on waiting.
    const stale = facts.send.kind === "pending" && id === facts.send.sentOn;
    const ended = endBusySpell(stale ? facts : lapseHiddenSend(facts));
    return {
      facts: {
        ...ended,
        deferred: stale && facts.deferred,
        newest: { id },
        answered: true,
      },
      effects: ["cancelDebounce", "cancelQuiet"],
      outcome: { wasHeld: facts.hold === "held" },
    };
  },

  forget(facts) {
    // The store drops the session: both windows go, and a session recreated
    // under the same id starts from nothing.
    return { facts: initialFacts(facts.activity), effects: ["cancelDebounce", "cancelQuiet"] };
  },
} satisfies StepHandlers;

/** Every event type the machine handles, read off the handler record (the drift gate's list). */
export const EVENT_TYPES = Object.keys(stepHandlers) as readonly Event["type"][];

/**
 * The next facts and the effects to run for one event. Pure: the facts handed
 * in are never written to.
 */
export function step(facts: Facts, event: Event): StepResult {
  const handler = stepHandlers[event.type] as (facts: Facts, event: Event) => StepResult;
  return handler(facts, event);
}

/** What the facts add up to, as one of the four shared snapshots. */
export function derive(facts: Facts): AnswerWaitingSnapshot {
  // The hold and the deferral, ahead of every trigger rather than inside one.
  // The hold: the user asked for the text. The deferral: the player is reading
  // it to them. A send still outstanding keeps its mark on the play button,
  // exactly as a transport press leaves it.
  const sent = facts.send.kind !== "none";
  if (facts.hold === "held" || facts.deferred) return sent ? MARK_ONLY : SETTLED;
  // The claim, not `activity === "busy"`: a busy spell has a claim on the body
  // only once it has outlived the debounce window.
  const agentHasTheBody = claimed(facts);
  if (sent) return facts.send.kind === "pending" || agentHasTheBody ? BODY_HANDED_OVER : MARK_ONLY;
  // The launcher press sits beside the agent's own claim and yields the same
  // snapshot, because it IS the same fact told one moment earlier: work is
  // coming and the body has nothing to show.
  return facts.starting || agentHasTheBody ? AGENT_HAS_THE_BODY : SETTLED;
}
