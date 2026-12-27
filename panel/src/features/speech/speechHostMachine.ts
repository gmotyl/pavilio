/**
 * The speech-host machine: the pure panel-wide function from the speech host's
 * facts and one event to the next facts and the effects to run.
 *
 * Data in, data out: no timers, no clock, no DOM, no player, and value imports
 * only from the machine's own files. One `step` over one facts record, written
 * as one file per region, because the regions ask about each other's facts.
 * Whoever calls it saves the facts before running an effect, and runs the
 * effects in the order they are listed: a barge-in must have replaced the old
 * run before the new playback stops it.
 */
import { autoplayHandlers, initialAutoplayFacts } from "./speechHostAutoplay";
import type { AutoplayEffect, AutoplayEvent, AutoplayFacts } from "./speechHostAutoplay";
import { initialRunFacts, runHandlers } from "./speechHostRun";
import type { RunEffect, RunEvent, RunFacts } from "./speechHostRun";
import { initialSynthesisFacts, synthesisHandlers } from "./speechHostSynthesis";
import type { SynthesisEffect, SynthesisEvent, SynthesisFacts } from "./speechHostSynthesis";

/** What React shows of the facts. */
export interface HostView {
  /**
   * The cell a run was last started in, however that run ended: the
   * transport's idle target once no autoplay cell is owed an answer
   * (`idleTransportTarget.ts`).
   */
  readonly lastSpokenSessionId: string | null;
  /**
   * The cell whose transport was last stepped by hand, until the next run
   * starts: the idle transport's first pick.
   */
  readonly steppedSessionId: string | null;
  /**
   * How many runs have ended, however they ended: the autoplay queue's turn
   * signal. In the view because the queue is asked only once the ending's own
   * state (the cell marked heard, its backlog advanced) has rendered.
   */
  readonly runEnds: number;
  /** The cells whose first unit is still on its way: the red before any click. */
  readonly preparingSessionIds: ReadonlySet<string>;
}

export interface Facts {
  readonly run: RunFacts;
  readonly synthesis: SynthesisFacts;
  readonly autoplay: AutoplayFacts;
  /** Replaced only when something in it changed; the grid's identity rests on that. */
  readonly view: HostView;
}

/** The events and effects of every region. */
export type Event = RunEvent | SynthesisEvent | AutoplayEvent;
export type Effect = RunEffect | SynthesisEffect | AutoplayEffect;

export interface StepResult {
  readonly facts: Facts;
  readonly effects: readonly Effect[];
}

/** One handler per event type of a region, typed against that event's own shape. */
export type StepHandlers<E extends Event> = {
  readonly [K in E["type"]]: (facts: Facts, event: Extract<E, { type: K }>) => StepResult;
};

/** A panel in which nothing has spoken. */
export const initialFacts: Facts = {
  run: initialRunFacts,
  synthesis: initialSynthesisFacts,
  autoplay: initialAutoplayFacts,
  view: {
    lastSpokenSessionId: null,
    steppedSessionId: null,
    runEnds: 0,
    preparingSessionIds: new Set(),
  },
};

const stepHandlers: StepHandlers<Event> = {
  ...runHandlers,
  ...synthesisHandlers,
  ...autoplayHandlers,
};

/** Every event type the machine handles, read off the handler record (the drift gate's list). */
export const EVENT_TYPES = Object.keys(stepHandlers) as readonly Event["type"][];

/**
 * The next facts and the effects to run for one event. Pure: the facts handed
 * in are never written to, and come back as they are when nothing changed.
 */
export function step(facts: Facts, event: Event): StepResult {
  const handler = stepHandlers[event.type] as (facts: Facts, event: Event) => StepResult;
  return handler(facts, event);
}

/** What React shows: the same reference while nothing in it changed. */
export function view(facts: Facts): HostView {
  return facts.view;
}
