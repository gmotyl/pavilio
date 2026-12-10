/** The `shell` preferences: one slice of the registry `declarations.ts` assembles. */

import {
  bool,
  isRecord,
  listOf,
  num,
  strings,
} from "./codecs";
import { definePreference, type PreferenceCodec } from "./types";

import type { SidebarOrder } from "../features/shell/sidebarOrder";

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

export const shellPreferences = {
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
};
