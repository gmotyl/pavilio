/**
 * Every setting the panel remembers, declared once.
 *
 * A declaration is the only place a key, a default and a storage decision are
 * written down; the hooks that used to hold all three keep only their public
 * shape. The `// was:` comment on each entry names the raw storage key it
 * replaces, so the migration and the one-time seed have a single map to work
 * from.
 *
 * Defaults reproduce the behavior of the hooks they replaced.
 *
 * NO MIGRATION SHIPS, AND THAT IS THE DESIGN. design.md's Migration section is
 * explicit: "Existing `localStorage` values are not migrated by code. No
 * migration path ships." So after deploy every migrated setting reads its
 * declared default, and the old raw keys each `// was:` names are ORPHANED —
 * left in the browser, read by nothing, including the stored `false` entries
 * inside the old `panel-commits-open` blob. They are not lost by oversight;
 * they are not carried over. The workspace file is seeded by hand instead,
 * from this table's `// was:` map — that is Task 11, and it is the reason the
 * old key is written down next to every declaration rather than deleted.
 *
 * Every import here is type-only on purpose. The registry sits underneath the
 * features, so pulling a feature module in at runtime would invert that — and
 * would close a cycle the moment those features start reading the registry.
 */
import { bool, json, listOf, num, oneOf, optionalStr, str } from "./codecs";
import { PROJECT_COLOR_HEX_RE, parseProjectMark } from "../features/projects/projectIdentity";
import { definePreference, type PreferenceCodec, type PreferenceDef } from "./types";

import type { SortDir, SortKey } from "../features/projects/fileListControls";
import type { SidebarOrder } from "../features/shell/sidebarOrder";
import type { GitViewMode } from "../features/git/useGitViewMode";
import type { DrawerSide } from "../features/terminal/useTerminalDrawer";
import type { TileLayout } from "../features/terminal/tileLayout";
import type { Period } from "../features/time/periodRange";
import type { ReportDetail, ReportFormat } from "../features/time/reportFormatters";
import type { SpeechMode } from "../features/speech/types";

/** The file list's one sort, shared across every tab and project. */
export interface FileListSort {
  sortKey: SortKey;
  sortDir: SortDir;
}

/** A project's remembered choices on the Time tab's report block. */
export interface TimeReportPrefs {
  period: Period;
  format: ReportFormat;
  detail: ReportDetail;
}

/** One button on the speech bar's launcher row: what it reads, and what it runs. */
export interface TerminalLauncher {
  name: string;
  command: string;
  /** How the command takes a start prompt; blank/absent = positional. */
  promptFlag?: string;
  /** Start-prompt text the CLI receives; `{prompt}` is the objective. "" = not offered. */
  runLoop?: string;
}

/** The language a PR story is written in; English unless the user picks Polish. */
export type StoryLanguage = "en" | "pl";

/** A number codec that pulls any stored value into [min, max]. */
function clampedNum(min: number, max: number): PreferenceCodec<number> {
  return {
    parse: (raw) => Math.min(max, Math.max(min, num.parse(raw))),
    serialize: num.serialize,
  };
}

/**
 * A number that must lie in `[min, max]`. Unlike `clampedNum`, a value outside
 * the range is not pulled to the nearest bound: it throws, so the store falls
 * back to the declared default — a hand-edited 500 is a mistake, not "as much
 * as possible".
 */
function boundedNum(min: number, max: number): PreferenceCodec<number> {
  return {
    parse(raw) {
      const value = num.parse(raw);
      if (value < min || value > max) throw new Error(`out of range ${min}–${max}: ${raw}`);
      return value;
    },
    serialize: num.serialize,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFilled(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** The string-valued entries of `value`, built by `fromEntries` so a `__proto__` key stays an entry. */
function stringEntries(value: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/** Not an object → throw (default); malformed entries are dropped, the rest kept. */
const sidebarOrderCodec: PreferenceCodec<SidebarOrder> = {
  parse(raw) {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) throw new Error(`not a sidebar order: ${raw}`);
    const groups = isRecord(parsed.groups) ? parsed.groups : {};
    return {
      top: strings(parsed.top),
      groups: Object.fromEntries(
        Object.entries(groups)
          .filter(([, m]) => Array.isArray(m))
          .map(([g, m]) => [g, strings(m)]),
      ),
    };
  },
  serialize: (value) => JSON.stringify(value),
};

const groupCollapsedCodec: PreferenceCodec<Record<string, boolean>> = {
  parse(raw) {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) throw new Error(`not a collapse map: ${raw}`);
    return Object.fromEntries(
      Object.entries(parsed).filter(([, v]) => typeof v === "boolean"),
    ) as Record<string, boolean>;
  },
  serialize: (value) => JSON.stringify(value),
};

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
 * A stored launcher, rebuilt from its known fields, or `null` when it is not
 * one: the name and the command are required non-blank strings (a pill with no
 * label or no command is not a launcher). An optional field that is not a
 * string is dropped rather than failing the entry — its absence already means
 * "use this name's default" — and `""` is kept, since it means something.
 */
function toTerminalLauncher(value: unknown): TerminalLauncher | null {
  if (!isRecord(value) || !isFilled(value.name) || !isFilled(value.command)) return null;
  const entry: TerminalLauncher = { name: value.name, command: value.command };
  if (typeof value.promptFlag === "string") entry.promptFlag = value.promptFlag;
  if (typeof value.runLoop === "string") entry.runLoop = value.runLoop;
  return entry;
}

/**
 * The launcher row an empty workspace opens with — the three agents the panel
 * is used to drive, each named after its own binary. Each carries the run
 * loop a task run hands its CLI: plain start-prompt text, never shell syntax.
 * The panel builds the shell line itself as `command [promptFlag] '<text>'`,
 * so the only per-agent differences left here are the CLI's own mode syntax
 * (`/goal`) and whether the prompt is positional or behind a flag.
 *
 * `features/agents/launcherRunLoop.ts` also reads this list BY NAME as the
 * shipped default for an entry stored without a `runLoop` / `promptFlag` key.
 *
 * Exported so the settings surface can offer "back to the defaults" without a
 * second copy of the list. Treat it as frozen: `readPreference` hands the
 * declared default back BY REFERENCE when nothing is stored, so an editor that
 * pushes onto the value it read would rewrite the defaults for the session.
 */
export const DEFAULT_TERMINAL_LAUNCHERS: TerminalLauncher[] = [
  { name: "claude", command: "claude", runLoop: "/goal {prompt}" },
  { name: "codex", command: "codex", runLoop: "/goal {prompt}" },
  { name: "opencode", command: "opencode", promptFlag: "--prompt", runLoop: "{prompt}" },
];

/** One quick-reply chip in the answer composer: what it reads, and what it sends. */
export interface ComposerShortcut {
  label: string;
  text: string;
}

/**
 * The longest label a shortcut keeps: the label is a chip in the composer's
 * row, and a sentence-long chip pushes the others out of it. Enforced by the
 * editor (the field's `maxLength`, and a cut on save), not by the codec — a
 * longer hand-edited label still reads back as written.
 */
export const COMPOSER_SHORTCUT_LABEL_MAX = 24;

/** A stored shortcut rebuilt from its two fields, or `null`: both must be non-blank strings. */
function toComposerShortcut(value: unknown): ComposerShortcut | null {
  if (!isRecord(value) || !isFilled(value.label) || !isFilled(value.text)) return null;
  return { label: value.label, text: value.text };
}

/**
 * The quick replies an empty workspace opens with. Treat it as frozen, like
 * `DEFAULT_TERMINAL_LAUNCHERS`: `readPreference` hands it back BY REFERENCE
 * when nothing is stored, so every editor builds a new array and new entries.
 */
export const DEFAULT_COMPOSER_SHORTCUTS: ComposerShortcut[] = [
  { label: "Yes", text: "yes" },
  { label: "OK", text: "ok" },
];

/**
 * One home-page action: a labelled button that starts a `runner` (a launcher
 * name, or `"shell"`) with `text` in `project`.
 */
export interface HomeAction {
  label: string;
  runner: string;
  text: string;
  project: string;
  /** Model for the runner's CLI; absent = the CLI's default. */
  model?: string;
}

/**
 * A stored action rebuilt from its four fields, or `null`: all must be
 * non-blank strings. An optional `model` is kept only as a non-blank string;
 * otherwise the field (not the action) is dropped, so older lists still load.
 */
function toHomeAction(value: unknown): HomeAction | null {
  if (
    !isRecord(value) ||
    !isFilled(value.label) ||
    !isFilled(value.runner) ||
    !isFilled(value.text) ||
    !isFilled(value.project)
  ) {
    return null;
  }
  const action: HomeAction = {
    label: value.label,
    runner: value.runner,
    text: value.text,
    project: value.project,
  };
  if (isFilled(value.model)) action.model = value.model;
  return action;
}

/**
 * The actions an empty workspace opens the home page with. Treat it as
 * frozen, like `DEFAULT_COMPOSER_SHORTCUTS`: `readPreference` hands it back BY
 * REFERENCE when nothing is stored.
 */
export const DEFAULT_HOME_ACTIONS: HomeAction[] = [
  {
    label: "Process meetings",
    runner: "claude",
    text: "pavilio-note-batch",
    project: "workspace",
    model: "sonnet",
  },
  {
    label: "Knowledge harvest",
    runner: "claude",
    text: "pavilio-wiki-ingest-knowledge",
    project: "workspace",
    model: "sonnet",
  },
];

/**
 * The objective a task run hands its agent when neither the workspace nor the
 * project has written one. The OBJECTIVE only: no `/goal` and no quotes, which
 * belong to the launcher's run loop. `{change}`, `{path}` and `{project}` are
 * substituted at send time. It opens with the skill that executes a plan, so
 * the agent is told HOW to work the tasks as well as which file holds them;
 * the path is left to `{path}` so it names the file actually on screen.
 */
export const DEFAULT_TASK_PROMPT =
  "pavilio-execute-plan Implement all tasks in {path}; done when every task is checked and tests + lint pass.";

/**
 * The voice the panel speaks with when nothing is stored. It lives here, not
 * in `features/speech/voices.ts`, because the registry is the lower layer:
 * voices.ts imports it from here, and a future `usePreference` call in
 * voices.ts then adds no cycle.
 */
export const DEFAULT_SPEECH_VOICE = "fr-FR-VivienneMultilingualNeural";

/** Which view the project's Repos tab opens on. */
export type ReposView = "review" | "code" | "prs";
export const REPOS_VIEWS: readonly ReposView[] = ["review", "code", "prs"];

/** The PRs view's filter: a preset chip plus an optional author narrowing it. */
export type PrFilterPreset = "mine" | "review" | "all";
export interface PrFilter {
  preset: PrFilterPreset;
  author: string | null;
}
const PR_FILTER_PRESETS: readonly string[] = ["mine", "review", "all"];

/** Whole-value: an unknown preset or a non-string author reads as the default. */
const prFilterCodec: PreferenceCodec<PrFilter> = {
  parse(raw) {
    const parsed = JSON.parse(raw) as unknown;
    if (
      !isRecord(parsed) ||
      typeof parsed.preset !== "string" ||
      !PR_FILTER_PRESETS.includes(parsed.preset) ||
      !(parsed.author === null || typeof parsed.author === "string")
    ) {
      throw new Error(`not a PR filter: ${raw}`);
    }
    return { preset: parsed.preset as PrFilterPreset, author: parsed.author };
  },
  serialize: (value) => JSON.stringify(value),
};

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

/** Activity LED reporting, per machine. Mirrors server/lib/activityLed/report.ts. */
export interface ActivityLedSettings {
  enabled: boolean;
  host: string;
  port: number;
  colourAttention: string; // "#RRGGBB"
  colourBusy: string; // "#RRGGBB"
  brightness: number;
  blinkMs: number;
  pauseMs: number;
}

export const ACTIVITY_LED_DEFAULTS: ActivityLedSettings = {
  enabled: false,
  host: "192.168.10.156",
  port: 4210,
  colourAttention: "#00FF00",
  colourBusy: "#FF0000",
  brightness: 20,
  blinkMs: 150,
  pauseMs: 2000,
};

/** Inclusive bounds per numeric field — the report's wire ranges. */
export const ACTIVITY_LED_BOUNDS = {
  port: [1, 65535],
  brightness: [0, 100],
  blinkMs: [50, 1000],
  pauseMs: [500, 10000],
} as const;

const ACTIVITY_LED_COLOUR_RE = /^#[0-9a-fA-F]{6}$/;

export function clampActivityLedNumber(field: keyof typeof ACTIVITY_LED_BOUNDS, value: number): number {
  const [min, max] = ACTIVITY_LED_BOUNDS[field];
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Same rules as the server's `normaliseSettings`: bad fields fall back, numbers clamp. */
export function normaliseActivityLed(raw: unknown): ActivityLedSettings {
  const r = isRecord(raw) ? raw : {};
  const d = ACTIVITY_LED_DEFAULTS;
  const n = (field: keyof typeof ACTIVITY_LED_BOUNDS) => {
    const v = r[field];
    return typeof v === "number" && Number.isFinite(v) ? clampActivityLedNumber(field, v) : d[field];
  };
  const colour = (v: unknown, fallback: string) =>
    typeof v === "string" && ACTIVITY_LED_COLOUR_RE.test(v) ? v : fallback;
  return {
    enabled: typeof r.enabled === "boolean" ? r.enabled : d.enabled,
    host: isFilled(r.host) ? r.host.trim() : d.host,
    port: n("port"),
    colourAttention: colour(r.colourAttention, d.colourAttention),
    colourBusy: colour(r.colourBusy, d.colourBusy),
    brightness: n("brightness"),
    blinkMs: n("blinkMs"),
    pauseMs: n("pauseMs"),
  };
}

/** Not an object → throw (default); otherwise field-by-field normalised. */
const activityLedCodec: PreferenceCodec<ActivityLedSettings> = {
  parse(raw) {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) throw new Error(`not activity LED settings: ${raw}`);
    return normaliseActivityLed(parsed);
  },
  serialize: (value) => JSON.stringify(value),
};

/**
 * Every row of design.md's portability table is now declared below.
 *
 * Two of them used to be listed here as deliberately absent — a declaration
 * with no writer is dead weight — and both have since landed. "Pane widths"
 * went first, when the file list and the git-history tree each got a rail.
 * "Sidebar expanded / width, both sides" is the last: only the two `expanded`
 * flags existed until `2026-09-21-panel-ui-polish` Task 4 added the handles,
 * and `shell.leftSidebar.width` and `shell.rightSidebar.width` arrive with
 * them. `declarations.test.ts`'s NOT_YET_DECLARED list is empty as a result,
 * and stays in place: the next row the design names but nothing writes yet
 * goes there rather than turning this paragraph back into prose.
 */

/**
 * ===========================================================================
 *  ADDING A DECLARATION WHOSE VALUE NAMES A LIVE SESSION?
 *
 *  Set `portable: false` — AND add its key to `SESSION_NAMING` in
 *  `preferences/__tests__/portability-guard.test.ts`.
 *
 *  A session id, a session ORDER, a tiling keyed by session, an armed speech
 *  cell, a bookmark into a live pane: each names something that exists on
 *  THIS machine, in THIS browser, right now. `.pavilio/preferences/<machineId>.json`
 *  is committed to a notes repo and copied to another machine, where every one
 *  of them is a dangling reference.
 *
 *  `SESSION_NAMING` is a hand list and nothing forces it to grow with this
 *  table. That gap is known and deliberate. Deriving it from a marker on the
 *  declaration (`sessionBearing: true`) would MOVE the gap rather than close
 *  it: an author who forgets the list forgets the marker just as easily, and
 *  a forgotten marker makes the declaration vanish from the guard SILENTLY,
 *  while a stale hand list fails loudly the moment a key is renamed or
 *  dropped. The list is also the one assertion in that file that does not
 *  read `portable` off the declaration — which is exactly what lets it catch
 *  a flag flipped on one of these.
 * ===========================================================================
 */
export const preferences = {
  // ── Alerts ───────────────────────────────────────────────────────────────
  /**
   * How long a transient alert stays up, in seconds — one value for every
   * kind (it replaces the old per-kind 4/4/6/8 s table). Persistent alerts
   * ignore it. The codec clamps on read, so a hand-edited workspace file with
   * 0 or 500 still yields 2 s or 60 s rather than an instant or endless alert.
   */
  alertsDurationSeconds: definePreference({
    key: "alerts.durationSeconds", // was: nothing — a hard-coded per-kind table
    scope: "global",
    default: 15,
    codec: clampedNum(2, 60),
    portable: true,
  }),
  // ── Shell ────────────────────────────────────────────────────────────────
  leftSidebarExpanded: definePreference({
    key: "shell.leftSidebar.expanded", // was: panel:leftSidebar
    scope: "global",
    default: true,
    codec: bool,
    portable: true,
  }),
  rightSidebarExpanded: definePreference({
    key: "shell.rightSidebar.expanded", // was: panel:rightSidebar
    scope: "global",
    default: true,
    codec: bool,
    portable: true,
  }),
  /**
   * The left sidebar's width. No `// was:` line: nothing stored it before,
   * because the pane took a fixed 240px from the stylesheet — so a workspace
   * with no entry opens exactly as it always has. This default is now that
   * number's only home; `index.css` keeps no copy of it.
   *
   * Global, like the `expanded` flag above it: how wide you like your
   * navigation column is a habit, not a fact about one project.
   */
  leftSidebarWidth: definePreference({
    key: "shell.leftSidebar.width", // was: nothing — the sidebar had a fixed width
    scope: "global",
    default: 240,
    codec: num,
    portable: true,
  }),
  /**
   * The right sidebar's width, and a SECOND declaration rather than one keyed
   * by side — for the reason `useSidebarState` already gives about the two
   * `expanded` flags: the sides are not a list. They are also not the same
   * number. 264 was the width the layout hard-coded before the sidebar became
   * resizable; this declaration is its only home now, and it is wider than the
   * left on purpose: this side holds file trees, which indent.
   */
  rightSidebarWidth: definePreference({
    key: "shell.rightSidebar.width", // was: nothing — the sidebar had a fixed width
    scope: "global",
    default: 264,
    codec: num,
    portable: true,
  }),
  /** Scope argument: the right sidebar's section key, e.g. "skills". */
  rightSidebarSectionExpanded: definePreference({
    key: "shell.rightSidebar.section.expanded", // was: rightSidebar.<section>.expanded
    scope: "project",
    default: true,
    codec: bool,
    portable: true,
  }),
  /**
   * The project's colour as a hex string; "" = none stored, and readers fall
   * back to the colour derived from the name (nothing is written for it).
   * Scope argument: the project name.
   */
  projectColor: definePreference({
    key: "project.color", // was: <projectsDir>/.panel/project-colors.json (imported at boot)
    scope: "project",
    default: "",
    codec: {
      parse: (raw) => (PROJECT_COLOR_HEX_RE.test(raw) ? raw : ""),
      serialize: (value) => value,
      storesText: true,
    } satisfies PreferenceCodec<string>,
    portable: true,
  }),
  /**
   * The project's mark: "" | "lucide:<registered icon>" | "emoji:<one emoji>".
   * Anything else reads as "". Scope argument: the project name.
   */
  projectMark: definePreference({
    key: "project.mark", // was: nothing — new with project identity
    scope: "project",
    default: "",
    codec: {
      parse: (raw) => parseProjectMark(raw),
      serialize: (value) => value,
      storesText: true,
    } satisfies PreferenceCodec<string>,
    portable: true,
  }),
  projectExpanded: definePreference({
    key: "shell.project.expanded", // was: panel-project-expanded-<project>
    scope: "project",
    default: false,
    codec: bool,
    portable: true,
  }),
  /** The left sidebar's Research section; unset = expanded. */
  researchSectionCollapsed: definePreference({
    key: "shell.research.collapsed", // was: nothing — new with the Research section
    scope: "global",
    default: false,
    codec: bool,
    portable: true,
  }),
  /**
   * The focus layout: on `md` and up, the shell breadcrumb row and the project
   * title row are hidden. One switch for every tab and project — it replaced
   * the per-view wide/compact toggle (`view.wide`), whose stored values stay in
   * the workspace file, read by nothing.
   */
  focusLayout: definePreference({
    key: "layout.focus", // was: nothing — new with the focus layout
    scope: "global",
    default: false,
    codec: bool,
    portable: true,
  }),

  // ── File list and project lists ──────────────────────────────────────────
  fileListSort: definePreference<FileListSort>({
    key: "fileList.sort", // was: panel:fileList.sort
    scope: "global",
    default: { sortKey: "date", sortDir: "desc" },
    codec: json<FileListSort>(),
    portable: true,
  }),
  fileListSidebarCollapsed: definePreference({
    key: "fileList.sidebarCollapsed", // was: panel:fileListSidebar.collapsed
    scope: "global",
    default: false,
    codec: bool,
    portable: true,
  }),
  /**
   * The pinned-open file list's width. No `// was:` line: nothing stored it
   * before, because the pane was the fixed `md:w-72` — 18rem, hence 288, so a
   * workspace with no entry opens exactly as it always has.
   *
   * Global, like the collapse flag above it: how wide you like to read a file
   * list is a habit, not a fact about one project.
   */
  fileListPaneWidth: definePreference({
    key: "fileList.paneWidth", // was: nothing — the pane had a fixed width
    scope: "global",
    default: 288,
    codec: num,
    portable: true,
  }),
  favoriteProjects: definePreference<string[]>({
    key: "projects.favorites", // was: panel:favoriteProjects
    scope: "global",
    default: [],
    codec: json<string[]>(),
    portable: true,
  }),
  /**
   * The sidebar's drag order: top-level `g:<group>` / `p:<project>` entries and
   * each group's member order. Merged with discovery at render time
   * (`features/shell/sidebarOrder.ts`), so stale entries are harmless.
   */
  sidebarOrder: definePreference<SidebarOrder>({
    key: "shell.sidebarOrder", // was: nothing — new with project groups
    scope: "global",
    default: { top: [], groups: {} },
    codec: sidebarOrderCodec,
    portable: true,
  }),
  /** Collapsed sidebar groups by name; absent means expanded. */
  groupCollapsed: definePreference<Record<string, boolean>>({
    key: "shell.groupCollapsed", // was: nothing — new with project groups
    scope: "global",
    default: {},
    codec: groupCollapsedCodec,
    portable: true,
  }),
  /** Actions on the home page, edited in a modal. Habits of their owner, so portable. */
  homeActions: definePreference<HomeAction[]>({
    key: "home.actions", // was: nothing — new with home actions
    scope: "global",
    default: DEFAULT_HOME_ACTIONS,
    codec: listOf(toHomeAction),
    portable: true,
  }),
  /** The project group the home page is filtered to; `null` shows every group. */
  homeGroupFilter: definePreference<string | null>({
    key: "home.groupFilter", // was: nothing — new with home groups
    scope: "global",
    default: null,
    codec: optionalStr,
    portable: true,
  }),
  /** Drag order of the starred section's projects; merged with favorites at render time. */
  starredOrder: definePreference<string[]>({
    key: "shell.starredOrder", // was: nothing — new with the starred section
    scope: "global",
    default: [],
    codec: listOf((v) => (typeof v === "string" ? v : null)),
    portable: true,
  }),
  /** Whether the sidebar's starred section is folded. */
  starredCollapsed: definePreference({
    key: "shell.starredCollapsed", // was: nothing — new with the starred section
    scope: "global",
    default: false,
    codec: bool,
    portable: true,
  }),
  /** Whether the sidebar's projects section is folded. */
  projectsCollapsed: definePreference({
    key: "shell.projectsCollapsed", // was: nothing — new with section folds
    scope: "global",
    default: false,
    codec: bool,
    portable: true,
  }),
  searchIncludeArchived: definePreference({
    key: "search.includeArchived", // was: panel-search-include-archived
    scope: "global",
    default: true,
    codec: bool,
    portable: true,
  }),

  // ── Plans ────────────────────────────────────────────────────────────────
  // The task-run objective is the panel's first TWO-LEVEL preference: a
  // workspace default and a per-project override, two declarations read
  // through `readOverridable` (`./overridable`). `readPreference` alone falls
  // back to the STATIC default, never to a value stored at a wider scope, so
  // the pair cannot be one declaration. Keys differ by more than the scope
  // suffix because every declared key is unique.
  /** The workspace-wide objective template. */
  taskPromptDefault: definePreference({
    key: "plans.taskPrompt", // was: nothing — new with the run banner
    scope: "global",
    default: DEFAULT_TASK_PROMPT,
    codec: str,
    portable: true,
  }),
  /**
   * A project's own objective template. `null` means "no override": the read
   * falls through to `plans.taskPrompt`. Reset CLEARS this key (see
   * `clearOverride`) rather than writing the default into it, or the project
   * would stop tracking later edits to the default.
   */
  taskPromptOverride: definePreference<string | null>({
    key: "plans.taskPrompt.override", // was: nothing — new with the run banner
    scope: "project",
    default: null,
    codec: optionalStr,
    portable: true,
  }),
  /**
   * The run banner's chevron. One remembered toggle for every change, open
   * until the user collapses it — the same shape as `terminal.drawer.open`.
   */
  plansBannerExpanded: definePreference({
    key: "plans.runBanner.expanded", // was: nothing — new with the run banner
    scope: "global",
    default: true,
    codec: bool,
    portable: true,
  }),
  /**
   * The CLI the run banner's switch last picked, by launcher NAME, so a run is
   * not a question asked every time. A name rather than a position: a
   * reordered or shortened launcher list must not silently move the pick.
   * `null` (stored blank) is "nothing picked yet": the banner takes the first
   * launcher with a run loop, and does the same when the remembered one has
   * gone or lost its run loop.
   */
  plansRunLauncher: definePreference<string | null>({
    key: "plans.runBanner.launcher", // was: nothing — new with the run banner
    scope: "global",
    default: null,
    codec: optionalStr,
    portable: true,
  }),
  /**
   * A project's own agent CLI, by launcher NAME, for the same reason as
   * `plansRunLauncher`. `null` (stored blank) is "no pick": the project
   * follows `plansRunLauncher`, then the first launcher with a ready run loop.
   * A pick that names a launcher no longer offered falls through the same way.
   */
  projectRunLauncher: definePreference<string | null>({
    key: "project.runLauncher", // was: nothing — new with the per-project agent CLI
    scope: "project",
    default: null,
    codec: optionalStr,
    portable: true,
  }),

  // ── Git ──────────────────────────────────────────────────────────────────
  gitViewMode: definePreference<GitViewMode>({
    key: "git.viewMode", // was: panel-git-view-mode
    scope: "global",
    default: "flat",
    codec: oneOf<GitViewMode>(["flat", "tree"]),
    portable: true,
  }),
  /**
   * The width of every repo file tree — the changed-path list the git views
   * render beside a diff. One of those trees did store a width before: the
   * history tree, under the git-history-only `git.history.paneWidth`. The two
   * working-tree trees stored nothing, because their pane was the hardcoded
   * `w-[240px]`. The default is 280 — the history tree's own — so the only
   * width anyone could have dragged carries over by value, and a workspace
   * with no entry opens at the number the history tree always opened at.
   *
   * One key for all of them, not one per view: the trees are the same tree in
   * several places, and a width dragged in one is the width you want in the
   * next. `git.history.paneWidth` is retired with no migration, per the
   * registry's standing policy — a dragged handle simply opens at 280 once.
   * Its orphan is not the usual quiet one, though: the key was `portable`, so
   * it sits as a line in the workspace's `.pavilio/preferences/<machineId>.json`
   * rather than only in a browser, and hand-seeding this key means deleting that
   * line.
   *
   * Global, not `repo`, even though a tree only ever appears beside a repo's
   * diff. How wide you like to read a list of changed paths is a habit; it
   * does not become a different preference because you switched repository.
   * The scope is also load-bearing for the key: a `repo` scope would append
   * `@<repo>` to the storage key, and this one is read under the bare key.
   */
  repoTreePaneWidth: definePreference({
    key: "repos.tree.paneWidth", // was: git.history.paneWidth (history tree only; the working-tree trees had a fixed width)
    scope: "global",
    default: 280,
    codec: num,
    portable: true,
  }),

  // ── Repos tab ────────────────────────────────────────────────────────────
  /** Per project: one project is mostly reviewed, another mostly coded in. */
  reposView: definePreference<ReposView>({
    key: "repos.view", // was: nothing — new with the Repos tab views
    scope: "project",
    default: "code",
    codec: oneOf(REPOS_VIEWS),
    portable: true,
  }),
  reposPrFilter: definePreference<PrFilter>({
    key: "repos.prFilter", // was: nothing — new with the PRs view
    scope: "project",
    default: { preset: "review", author: null },
    codec: prFilterCodec,
    portable: true,
  }),
  /** Split vs unified is a reading habit, not a property of the file. */
  fileViewerDiffLayout: definePreference<"split" | "unified">({
    key: "fileViewer.diffLayout", // was: nothing — new with the file viewer
    scope: "global",
    default: "split",
    codec: oneOf(["split", "unified"] as const),
    portable: true,
  }),
  /**
   * The language Explain and ↻ ask a PR story for. Global, not per project:
   * it is the reader's language, and the menu says "Applies to every project".
   */
  storyLanguage: definePreference<StoryLanguage>({
    key: "repos.storyLanguage", // was: nothing — new with story languages
    scope: "global",
    default: "en",
    codec: oneOf<StoryLanguage>(["en", "pl"]),
    portable: true,
  }),

  // ── Terminal ─────────────────────────────────────────────────────────────
  /**
   * The launcher row, one JSON value rather than a key per entry: the list is
   * ordered and its length is the user's, so there is no stable per-entry key
   * to scope by.
   *
   * Portable, though a command names a binary the other machine may not have —
   * the same SHAPE of dangling reference as a `repos.json` path, and carried
   * anyway because the failure mode differs: a missing binary is a
   * `command not found` printed in the terminal the user is already looking at,
   * where the repo path failed as an opaque 500 naming neither path nor reason.
   * A launcher row is a habit, and habits travel with their owner.
   */
  terminalLaunchers: definePreference<TerminalLauncher[]>({
    key: "terminal.launchers", // was: nothing — the row was a hardcoded array
    scope: "global",
    default: DEFAULT_TERMINAL_LAUNCHERS,
    // Validated, not `json`: the list is hand-editable and every reader maps it.
    codec: listOf(toTerminalLauncher),
    portable: true,
  }),
  terminalDrawerOpen: definePreference({
    key: "terminal.drawer.open", // was: panel:terminalDrawer:open
    scope: "global",
    default: false,
    codec: bool,
    portable: true,
  }),
  terminalDrawerSide: definePreference<DrawerSide>({
    key: "terminal.drawer.side", // was: panel:terminalDrawer:side
    scope: "global",
    default: "left",
    codec: oneOf<DrawerSide>(["left", "right"]),
    portable: true,
  }),
  /** DRAWER_DEFAULT_WIDTH. The live viewport clamp stays in the hook. */
  terminalDrawerWidth: definePreference({
    key: "terminal.drawer.width", // was: panel:terminalDrawer:width
    scope: "global",
    default: 480,
    codec: num,
    portable: true,
  }),
  /** Scope argument: a project name, or "__all__" for the cross-project grid. */
  terminalMaximized: definePreference({
    key: "terminal.maximized", // was: panel-terminal-maximized-<project>
    scope: "project",
    default: false,
    codec: bool,
    portable: true,
  }),

  // ── Machine local: values naming a live session ──────────────────────────
  /** A session id, so it means nothing on another machine. */
  terminalFocus: definePreference<string | null>({
    key: "terminal.focus", // was: panel-terminal-focus-<project>
    scope: "project",
    default: null,
    codec: json<string | null>(),
    portable: false,
  }),
  terminalOrder: definePreference<string[]>({
    key: "terminal.order", // was: panel-terminal-order-<project|__all__>
    scope: "project",
    default: [],
    codec: json<string[]>(),
    portable: false,
  }),
  terminalGrid: definePreference<TileLayout>({
    key: "terminal.grid", // was: panel-terminal-grid-<project|__all__>
    scope: "project",
    default: [],
    codec: json<TileLayout>(),
    portable: false,
  }),
  terminalMinimised: definePreference<string[]>({
    key: "terminal.minimised",
    scope: "project", // project name, or "__all__" for the global view
    default: [],
    codec: json<string[]>(),
    portable: false, // session ids are machine-local
  }),

  // ── Speech ───────────────────────────────────────────────────────────────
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
   * The composer's quick-reply chips, one JSON value like the launcher row:
   * the list is ordered and its length is the user's. Global and portable —
   * a reply like "yes" is a habit of its owner, not a fact about a project.
   */
  composerShortcuts: definePreference<ComposerShortcut[]>({
    key: "composer.shortcuts", // was: nothing — the chips are new
    scope: "global",
    default: DEFAULT_COMPOSER_SHORTCUTS,
    // Validated, not `json`: the list is hand-editable and every reader maps it.
    codec: listOf(toComposerShortcut),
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

  // ── Notifications ────────────────────────────────────────────────────────
  /**
   * Whether this device raises a system notification when a hidden cell needs
   * attention. OFF by default: the switch is only useful once the browser has
   * granted permission, and that prompt is the user's to raise.
   *
   * NOT portable: the permission it pairs with is per device. Carried to a
   * machine that never granted it, an "on" would be a switch that does
   * nothing — or one that prompts on a device the user never chose.
   */
  notificationsOn: definePreference({
    key: "notifications.on", // was: nothing — notifications are new
    scope: "global",
    default: false,
    codec: bool,
    portable: false,
  }),
  // ── Navigation memory ────────────────────────────────────────────────────
  // Machine local, and narrower still: `sessionStorage`, not `localStorage`.
  // `features/shell/lastPath.ts` uses the session store on purpose, and
  // panel-shell's spec makes it normative — "a second browser tab keeps its
  // own independent bookmark, and a fully closed browser starts fresh".
  // Routing these to `localStorage` because they are merely non-portable
  // would break both clauses, so they declare the session tier explicitly.
  // `null` — not "" — is the default, because the readers distinguish
  // "nothing remembered" from a remembered empty query.
  lastPath: definePreference<string | null>({
    key: "nav.lastPath", // was: panel:lastPath:<project>
    scope: "project",
    default: null,
    codec: json<string | null>(),
    portable: false,
    browserStore: "session",
  }),
  /** Scope argument: "<project>:<section>", mirroring the old key exactly. */
  lastSectionFile: definePreference<string | null>({
    key: "nav.lastFile", // was: panel:lastFile:<project>:<section>
    scope: "project",
    default: null,
    codec: json<string | null>(),
    portable: false,
    browserStore: "session",
  }),
  lastReposQuery: definePreference<string | null>({
    key: "nav.lastReposQuery", // was: panel:lastReposQuery:<project>
    scope: "project",
    default: null,
    codec: json<string | null>(),
    portable: false,
    browserStore: "session",
  }),

  // ── Preferences file ─────────────────────────────────────────────────────
  /**
   * Whether this tab has dismissed the "preferences are read-only" alert.
   * Session tier on purpose: the dismissal lasts one tab session, so a fresh
   * tab opened while the file is still read-only says so again. Never
   * portable — and it could not be: a read-only file is exactly the one the
   * server will not write.
   */
  readOnlyAlertDismissed: definePreference({
    key: "preferences.readOnlyAlert.dismissed", // was: nothing — the alert is new
    scope: "global",
    default: false,
    codec: bool,
    portable: false,
    browserStore: "session",
  }),

  // ── Time ─────────────────────────────────────────────────────────────────
  // Both share the busy accumulator's `pavilio.time.` prefix and neither is the
  // accumulator: `pavilio.time.<project>` stays raw localStorage, undeclared.
  timeReport: definePreference<TimeReportPrefs>({
    key: "time.report", // was: pavilio.time.report.<project>
    scope: "project",
    default: { period: "this-week", format: "text", detail: "detailed" },
    codec: json<TimeReportPrefs>(),
    portable: true,
  }),
  timeFormResetAutoOnSave: definePreference({
    key: "time.form.resetAutoOnSave", // was: pavilio.time.form.<project>.resetAutoOnSave
    scope: "project",
    default: false,
    codec: bool,
    portable: true,
  }),

  // ── Wiki ─────────────────────────────────────────────────────────────────
  // Read by the server, not the panel UI: `server/lib/wiki/config.ts` takes
  // both defaults from here and `scripts/wiki config` prints them. Portable,
  // because that reader only ever sees the machine's `.pavilio/preferences/<machineId>.json`.
  /**
   * Whether session start catches the wiki up on records written since the
   * last ingest. `false` leaves ingest to note, session end and explicit runs
   * — the escape hatch design.md's Cost section names.
   */
  wikiSessionStartIngest: definePreference({
    key: "wiki.sessionStartIngest", // was: nothing — the wiki is new
    scope: "global",
    default: true,
    codec: bool,
    portable: true,
  }),
  /** The model every wiki writer subagent runs on. */
  wikiWriterModel: definePreference({
    key: "wiki.writerModel", // was: nothing — the wiki is new
    scope: "global",
    default: "haiku",
    codec: str,
    portable: true,
  }),
  /**
   * The directory under which `scripts/project spike-repo` creates each project's
   * spikes repo (research or ordinary). Kept as written (`~` unexpanded); a
   * blank value reads as the default. Portable: the CLI reads it off `.pavilio/preferences/<machineId>.json`.
   */
  researchSpikesRoot: definePreference({
    key: "research.spikesRoot", // was: nothing — new with spikes repos
    scope: "global",
    default: "~/git/prv/spikes",
    codec: str,
    portable: true,
  }),
  /**
   * Activity LED reporting (Settings → Activity LED). Key matches what the
   * server reads off the per-machine document; it re-normalises on its side.
   */
  activityLed: definePreference<ActivityLedSettings>({
    key: "activityLed", // was: nothing — new with the activity LED
    scope: "global",
    default: ACTIVITY_LED_DEFAULTS,
    codec: activityLedCodec,
    portable: true,
  }),
};

/** The whole table, for the registry's own invariants and the store's lookups. */
export const ALL_PREFERENCES: readonly PreferenceDef<unknown>[] =
  Object.values(preferences);
