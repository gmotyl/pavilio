/** The `speech` preferences: one slice of the registry `declarations.ts` assembles. */

import {
  bool,
  boundedNum,
  isFilled,
  isRecord,
  json,
  listOf,
  num,
  oneOf,
  str,
  stringEntries,
} from "./codecs";
import { definePreference, type PreferenceCodec } from "./types";

import type { RunPart } from "../features/speech/runPart";
import type { SpeechMode } from "../features/speech/types";

/**
 * `speech.voice`, migrated on read. It used to be ONE voice id, stored as its
 * own text (the codec was `str`); that id was always an Edge voice, so it reads
 * as `{ edge: id }`. A record keeps its string entries. Every other shape is an
 * old id that merely looks like JSON (`"true"`, `"240"`), and reads the same
 * way. Whether an id is in its engine's catalog is `voices.ts`' check — the
 * registry cannot import anytts — so a stale id arrives intact and is dropped
 * there.
 */
const engineVoices: PreferenceCodec<EngineVoices> = {
  parse(raw) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      return { edge: raw };
    }
    if (isRecord(parsed)) return stringEntries(parsed);
    return { edge: typeof parsed === "string" ? parsed : raw };
  },
  serialize(value) {
    return JSON.stringify(value);
  },
};

/**
 * `speech.voiceByProject`, migrated on read: an entry that is a single voice id
 * (the old `{ project: id }`) reads as `{ project: { edge: id } }`; an entry
 * that is a record keeps its string entries; anything else is dropped. A
 * document that is not a record at all throws, so the store answers `{}`.
 */
const projectEngineVoices: PreferenceCodec<Record<string, EngineVoices>> = {
  parse(raw) {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) throw new Error(`not a record: ${raw}`);
    const entries: [string, EngineVoices][] = [];
    for (const [project, voices] of Object.entries(parsed)) {
      if (typeof voices === "string") entries.push([project, { edge: voices }]);
      else if (isRecord(voices)) entries.push([project, stringEntries(voices)]);
    }
    return Object.fromEntries(entries);
  },
  serialize(value) {
    return JSON.stringify(value);
  },
};

/**
 * A playback rate coerced into the supported range: 0.5–2.0, rounded to 0.1;
 * anything that is not a finite number reads as 1.0. Pure and dependency-free
 * so the codec below and `features/speech/rate.ts` share one rule.
 */
export function clampRate(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  return Math.round(Math.min(2, Math.max(0.5, value)) * 10) / 10;
}

/** Project → playback rate; every entry clamped and rounded, a non-number reads as 1.0. */
const projectRates: PreferenceCodec<Record<string, number>> = {
  parse(raw) {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) throw new Error(`not a record: ${raw}`);
    return Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, clampRate(v)]));
  },
  serialize(value) {
    return JSON.stringify(value);
  },
};

/** Project → engine id; a record whose non-string entries are dropped. */
const projectEngines: PreferenceCodec<Record<string, string>> = {
  parse(raw) {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) throw new Error(`not a record: ${raw}`);
    return stringEntries(parsed);
  },
  serialize(value) {
    return JSON.stringify(value);
  },
};

/** A stored cascade entry, or `null`: a non-blank engine id and a boolean `on`. */
function toCascadeEntry(value: unknown): CascadeEntry | null {
  if (!isRecord(value) || !isFilled(value.id) || typeof value.on !== "boolean") return null;
  return { id: value.id, on: value.on };
}

/** Which part of an answer; a stored value outside the three reads as the declared default. */
const runPart = oneOf<RunPart>(["body", "section", "whole"]);

/** Engine id → pronunciation on/off; a record whose non-boolean entries are dropped. */
const enginePronunciation: PreferenceCodec<Record<string, boolean>> = {
  parse(raw) {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) throw new Error(`not a record: ${raw}`);
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
      ),
    );
  },
  serialize(value) {
    return JSON.stringify(value);
  },
};

/**
 * The voice the panel speaks with when nothing is stored. It lives here, not
 * in `features/speech/voices.ts`, because the registry is the lower layer:
 * voices.ts imports it from here, and a future `usePreference` call in
 * voices.ts then adds no cycle.
 */
export const DEFAULT_SPEECH_VOICE = "fr-FR-VivienneMultilingualNeural";

/** Engine id → voice id: one voice per engine (`speech.voice`, and each project's entry). */
export type EngineVoices = Record<string, string>;

/** One engine in the cascade order, and whether it is *In cascade*. */
export interface CascadeEntry {
  id: string;
  on: boolean;
}

/**
 * The cascade's member engines in the order a fresh workspace tries them.
 *
 * A COPY of the server's `CASCADE_ORDER` (`server/lib/speech/ttsHolder.ts`):
 * the browser cannot import server code, and the registry imports nothing at
 * runtime from the features above it. `voices.cascade.test.ts` reads the
 * server file and fails when the two drift apart.
 */
export const DEFAULT_CASCADE_ORDER: readonly string[] = [
  "openai",
  "pocket",
  "kokoro",
  "elevenlabs",
  "cartesia",
  "speechify",
  "azure",
  "edge",
  "pocket-pl",
];

/**
 * Cascade members that start *off*: the Polish pocket voices are checked one by one
 * with a test sample before they are trusted to speak. Applies to a fresh workspace and
 * to a saved order that does not name the engine yet.
 */
export const DEFAULT_CASCADE_OFF: readonly string[] = ["pocket-pl"];

/**
 * The answer pane's height when nothing has been dragged: taller than any
 * terminal area a cell can have on the displays this is opened on today.
 *
 * So it is not really a height — it is the word "full" written as a number,
 * because the declaration table holds numbers. The pane clamps itself to the
 * area it is absolutely positioned within, so this value resolves to exactly
 * that area and the unresized pane covers the terminal. See the declaration
 * for why a plausible-looking pixel default would be the wrong answer.
 *
 * ## The limit, stated honestly
 *
 * "Taller than any area" is a claim about a number, and this number is 4000,
 * so it is true only up to 4000 CSS pixels of terminal area. Above that the
 * clamp stops biting and the pane opens 4000px tall inside a taller cell — a
 * 4600px area would leave a 600px strip of live terminal below the composer,
 * which is precisely what change #115 rejected.
 *
 * That is accepted today rather than fixed, because a cell's terminal area is
 * a fraction of the viewport — the grid divides it, and the speech row and the
 * cell header come off the top — so reaching 4000 needs a browser window
 * around 4300 CSS pixels tall with a single maximized cell in it. CSS pixels,
 * not device pixels: an 8K display at the 200% scaling such a display is
 * actually used at is a ~2160px viewport, comfortably inside the number. A
 * portrait-rotated 8K panel at 100% would not be, and that is the shape of
 * display this would first break on.
 *
 * The honest fix is a default of `null` meaning "unset", which would make the
 * absent case a state rather than a very large number — see the note on the
 * declaration. It is a wider change than raising a constant, and raising the
 * constant only moves the same cliff further away, so the number stays and the
 * limit is written down instead of implied.
 */
export const ANSWER_PANE_FULL_HEIGHT = 4000;

export const speechPreferences = {
  /**
   * The default voice of each engine — `engine → voice id`; an engine with no
   * entry speaks with its catalog default. The codec checks the SHAPE only and
   * migrates the old single Edge voice (`engineVoices` above): the voice list
   * is anytts' catalog, which a codec would have to duplicate, and `voices.ts`
   * drops an id outside its engine's catalog at the boundary. The Edge default
   * lives here and `voices.ts` imports it — upward, from the lower layer — so
   * there is one copy. The other direction is what would close a cycle once
   * voices.ts reads the registry.
   *
   * Treat the default as frozen: `readPreference` hands it back BY REFERENCE.
   */
  speechVoice: definePreference<EngineVoices>({
    key: "speech.voice", // was: panel-speech-voice (one Edge voice id, migrated on read)
    scope: "global",
    default: { edge: DEFAULT_SPEECH_VOICE },
    codec: engineVoices,
    portable: true,
  }),
  /**
   * Which anytts engine synthesizes. Typed `string` for the same reason
   * `speech.voice` is: the engine list is the library's, and `voices.ts` /
   * `synth.ts` map an engine it does not list onto the default.
   */
  speechEngine: definePreference({
    key: "speech.engine", // was: nothing — anytts brought engines
    scope: "global",
    default: "edge",
    codec: str,
    portable: true,
  }),
  /**
   * How Edge synthesis reaches Microsoft: `auto` (straight from the browser in
   * Edge, through the panel server's `/api/tts` relay elsewhere) or `server`
   * (always the relay). Non-portable: whether a browser can open the Edge
   * socket itself is a fact about this device, not about the workspace. It
   * names no session, so it is not on the portability guard's SESSION_NAMING
   * list. Typed `string`; `speech/route.ts` maps an unknown value onto `auto`.
   */
  speechRoute: definePreference({
    key: "speech.route", // was: nothing — the route is new
    scope: "global",
    default: "auto",
    codec: str,
    portable: false,
  }),
  /**
   * Whether newly synthesized page units are written to the page audio cache
   * (`speech/pageCache.ts`). ON by default — today's behaviour. Off stops the
   * writes only: units already on disk are still played from it, and Clear
   * cache is the way to drop them. Lives in the per-machine file with the other
   * speech preferences; it names no session.
   */
  speechPageCacheEnabled: definePreference({
    key: "speech.pageCacheEnabled", // was: nothing — the toggle is new
    scope: "global",
    default: true,
    codec: bool,
    portable: true,
  }),
  /**
   * Each project's own voices — `project → engine → voice id`; a project, or
   * an engine within it, that follows the default voice has no entry.
   * Portable, unlike `speech.modes`: the keys are project and engine names,
   * which mean the same thing on every machine. The codec checks the shape and
   * migrates the old `project → Edge voice id` (`projectEngineVoices` above),
   * for the reason `speech.voice`'s does — `voices.ts` drops a stale id on the
   * way out.
   */
  speechVoiceByProject: definePreference<Record<string, EngineVoices>>({
    key: "speech.voiceByProject", // was: project → one Edge voice id (migrated on read)
    scope: "global",
    default: {},
    codec: projectEngineVoices,
    portable: true,
  }),
  /**
   * A project's own engine — `project → engine id`, absent for a project that
   * follows `speech.engine`. Portable for the reason `speech.voiceByProject`
   * is: project and engine names mean the same on every machine. The codec
   * checks only the shape; `voices.ts` (`engineFor`) drops an id the seam does
   * not configure.
   */
  speechEngineByProject: definePreference<Record<string, string>>({
    key: "speech.engineByProject", // was: nothing — a project used the global engine
    scope: "global",
    default: {},
    codec: projectEngines,
    portable: true,
  }),
  /**
   * A project's playback speed — `project → rate` (0.5–2.0, step 0.1), absent
   * for a project at 1.0. Portable like `speech.voiceByProject`. The codec
   * clamps and rounds; speed is the audio element's `playbackRate` only and is
   * never sent to synthesis.
   */
  speechRateByProject: definePreference<Record<string, number>>({
    key: "speech.rateByProject", // was: nothing — every project played at 1.0
    scope: "global",
    default: {},
    codec: projectRates,
    portable: true,
  }),
  /**
   * The cascade's member engines in the order they are tried, each *In
   * cascade* or not. The default is every engine in the server's order, on except `DEFAULT_CASCADE_OFF`.
   * Unknown ids and missing engines are `voices.ts`' to repair, against the
   * engine list it owns. Treat the default as frozen, like the launchers'.
   */
  speechCascadeOrder: definePreference<CascadeEntry[]>({
    key: "speech.cascadeOrder", // was: nothing — the cascade is new
    scope: "global",
    default: DEFAULT_CASCADE_ORDER.map((id) => ({ id, on: !DEFAULT_CASCADE_OFF.includes(id) })),
    codec: listOf(toCascadeEntry),
    portable: true,
  }),
  /**
   * Whether anytts applies its pronunciation rules per engine —
   * `engine → boolean`. An engine with no entry keeps anytts' own default
   * (Edge on, the others off), so the empty record is the default.
   */
  speechPronunciationByEngine: definePreference<Record<string, boolean>>({
    key: "speech.pronunciationByEngine", // was: nothing — the panel used to respell itself
    scope: "global",
    default: {},
    codec: enginePronunciation,
    portable: true,
  }),
  /**
   * ON by default: an answer the user just asked for is the thing they are
   * waiting for, so the pane that holds it opens itself rather than asking for
   * a click on the eye. It stays a preference — the Settings page's box clears
   * it, and a cleared box is remembered, beating this default.
   */
  answerPaneAutoOpen: definePreference({
    key: "speech.answerPane.autoOpen", // was: panel-answer-pane-auto-open
    scope: "global",
    default: true,
    codec: bool,
    portable: true,
  }),
  /**
   * The part of an answer an autoplay turn speaks. The 80/20 section by
   * default: an answer that arrives unasked is worth its summary, not its
   * whole length.
   */
  speechAutoplayPart: definePreference<RunPart>({
    key: "speech.autoplayPart", // was: nothing — autoplay spoke the whole answer
    scope: "global",
    default: "section",
    codec: runPart,
    portable: true,
  }),
  /**
   * The part an armed or autoplay cell has synthesized ahead for its newest
   * unheard answer. The whole answer by default, so either start plays at once.
   */
  speechArmPreloadPart: definePreference<RunPart>({
    key: "speech.armPreloadPart", // was: nothing — arming prepared the whole answer
    scope: "global",
    default: "whole",
    codec: runPart,
    portable: true,
  }),
  /**
   * The composer's height, and the FIRST measurement declared non-portable.
   *
   * The pane widths above it all travel, and this one deliberately does not: a
   * width is a reading habit, while this height is spent against the answer
   * pane's own remaining space — how much of THIS window the user is willing to
   * give a text box. Carried to a machine with a different screen it is not a
   * habit reproduced, it is a pane sized for a window that is not there.
   *
   * `local`, not the session tier: a remembered height should survive closing
   * the browser. 62 is the two-line box the composer opens at.
   *
   * Scope argument: the project the cell belongs to. How much of a cell you
   * hand to the reply box is a fact about the work in front of you — a project
   * driven by long answers wants a different box from one driven from the
   * terminal — so the two axes here are independent: `project` says how many of
   * these one browser keeps, `portable: false` says that none of them travels.
   * The scope is the project rather than the SESSION on purpose: a session id
   * names nothing after a restart, so a per-cell height would be forgotten
   * every time the agent was relaunched. The cost is that two cells of one
   * project share the number, which is accepted and asserted.
   */
  answerComposerHeight: definePreference({
    key: "speech.answerComposer.height", // was: nothing — the composer is new
    scope: "project",
    default: 62,
    codec: num,
    portable: false,
  }),
  /**
   * The answer pane's own height — what the handle on its bottom edge drags.
   *
   * Non-portable for the reason the composer's height is, and more so: the
   * pane covers a terminal, and how much of THIS window the user is willing to
   * hand it is a fact about this screen. Carried to a machine with a different
   * one it is not a habit reproduced, it is a pane sized for a window that is
   * not there.
   *
   * Scope argument: the project the cell belongs to, for the reason the
   * composer's height above it is project-scoped — and more so, because this
   * is the number that decides how much terminal a project's cells show at all.
   *
   * The default is {@link ANSWER_PANE_FULL_HEIGHT} — "full", written as a
   * number. An unresized pane is clamped to the terminal area it sits in and
   * so covers it, which is what change #115 settled and what Greg asked for in
   * as many words ("blend all the way to bottom, form on bottom no terminal
   * visible"). A plausible-looking pixel default — 400, say — would instead
   * open every pane short of the cell's bottom edge on a tall screen,
   * uncovering a strip of live terminal that nobody asked to see.
   *
   * Writing "full" as a very large number rather than as `null` is the known
   * compromise, and the limit it carries is spelt out on
   * {@link ANSWER_PANE_FULL_HEIGHT}. A `number | null` default would say
   * "unset" in the type instead of approximating it, at the cost of widening
   * the codec, the row hook's arithmetic and every reader of both.
   */
  answerPaneHeight: definePreference({
    key: "speech.answerPane.height", // was: nothing — the handle is new
    scope: "project",
    default: ANSWER_PANE_FULL_HEIGHT,
    codec: num,
    portable: false,
  }),
  /**
   * Opacity (0–100) of the answer body's bottom edge; the top edge is always
   * solid. One global value, portable, unlike the pane's height: it is a matter
   * of taste, not of this window's viewport. Older per-project values
   * (`key@<project>`) are simply never read. 100 renders the solid pane; a
   * stored value outside 0–100 or not a number reads as 100.
   */
  answerOpacityBottom: definePreference({
    key: "speech.answerPane.opacityBottom", // was: nothing — new with the slider
    scope: "global",
    default: 100,
    codec: boundedNum(0, 100),
    portable: true,
  }),
  /**
   * LEGACY: the one cell that used to be allowed to speak on its own — a
   * session id. Superseded by {@link preferences.speechModes}, and read only to
   * migrate: while no speech-mode record has ever been written, a stored id
   * here reads as that cell in `autoplay`. The first write of the record
   * clears it, and nothing consults it after that.
   */
  speechArmedCell: definePreference<string | null>({
    key: "speech.armedCell", // was: panel-speech-armed
    scope: "global",
    default: null,
    codec: json<string | null>(),
    portable: false,
  }),
  /**
   * Each cell's speech mode — `sessionId → "armed" | "autoplay"`; a cell that
   * is `off` has no entry. `null` means the record has never been written,
   * which is what lets the legacy armed id above migrate on read.
   *
   * Machine-local for the reason the armed id was: every key is a LIVE
   * SESSION ID, meaningless in a workspace file carried to another machine.
   */
  speechModes: definePreference<Record<string, SpeechMode> | null>({
    key: "speech.modes", // was: speech.armedCell (migrated on read)
    scope: "global",
    default: null,
    codec: json<Record<string, SpeechMode> | null>(),
    portable: false,
  }),
};
