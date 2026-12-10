/** The `terminal` preferences: one slice of the registry `declarations.ts` assembles. */

import {
  bool,
  isFilled,
  isRecord,
  json,
  listOf,
  num,
  oneOf,
} from "./codecs";
import { definePreference } from "./types";

import type { DrawerSide } from "../features/terminal/useTerminalDrawer";
import type { TileLayout } from "../features/terminal/tileLayout";

/** One button on the speech bar's launcher row: what it reads, and what it runs. */
export interface TerminalLauncher {
  name: string;
  command: string;
  /** How the command takes a start prompt; blank/absent = positional. */
  promptFlag?: string;
  /** Start-prompt text the CLI receives; `{prompt}` is the objective. "" = not offered. */
  runLoop?: string;
}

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

export const terminalPreferences = {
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
};
