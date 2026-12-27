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
 * The declarations themselves live in one slice file per key prefix,
 * `<prefix>.preferences.ts`; this file only assembles them. A slice's imports
 * from `features/` are type-only on purpose (the one exception is the
 * `projectIdentity` leaf). The registry sits underneath the features, so
 * pulling a feature module in at runtime would invert that — and would close
 * a cycle the moment those features start reading the registry.
 */

import { alertsPreferences } from "./alerts.preferences";
import { shellPreferences } from "./shell.preferences";
import { projectPreferences } from "./project.preferences";
import { layoutPreferences } from "./layout.preferences";
import { fileListPreferences } from "./fileList.preferences";
import { projectsPreferences } from "./projects.preferences";
import { homePreferences } from "./home.preferences";
import { searchPreferences } from "./search.preferences";
import { plansPreferences } from "./plans.preferences";
import { gitPreferences } from "./git.preferences";
import { reposPreferences } from "./repos.preferences";
import { fileViewerPreferences } from "./fileViewer.preferences";
import { terminalPreferences } from "./terminal.preferences";
import { speechPreferences } from "./speech.preferences";
import { composerPreferences } from "./composer.preferences";
import { notificationsPreferences } from "./notifications.preferences";
import { navPreferences } from "./nav.preferences";
import { preferencesPreferences } from "./preferences.preferences";
import { timePreferences } from "./time.preferences";
import { wikiPreferences } from "./wiki.preferences";
import { researchPreferences } from "./research.preferences";
import { activityLedPreferences } from "./activityLed.preferences";
import { keepAwakePreferences } from "./keepAwake.preferences";
import { phoneboxPreferences } from "./phonebox.preferences";
import { todoPreferences } from "./todo.preferences";
import type { PreferenceDef } from "./types";

export * from "./alerts.preferences";
export * from "./shell.preferences";
export * from "./project.preferences";
export * from "./layout.preferences";
export * from "./fileList.preferences";
export * from "./projects.preferences";
export * from "./home.preferences";
export * from "./search.preferences";
export * from "./plans.preferences";
export * from "./git.preferences";
export * from "./repos.preferences";
export * from "./fileViewer.preferences";
export * from "./terminal.preferences";
export * from "./speech.preferences";
export * from "./composer.preferences";
export * from "./notifications.preferences";
export * from "./nav.preferences";
export * from "./preferences.preferences";
export * from "./time.preferences";
export * from "./wiki.preferences";
export * from "./research.preferences";
export * from "./activityLed.preferences";
export * from "./keepAwake.preferences";
export * from "./phonebox.preferences";
export * from "./todo.preferences";

/**
 * Every row of design.md's portability table is declared in the slice files.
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
  ...alertsPreferences,
  ...shellPreferences,
  ...projectPreferences,
  ...layoutPreferences,
  ...fileListPreferences,
  ...projectsPreferences,
  ...homePreferences,
  ...searchPreferences,
  ...plansPreferences,
  ...gitPreferences,
  ...reposPreferences,
  ...fileViewerPreferences,
  ...terminalPreferences,
  ...speechPreferences,
  ...composerPreferences,
  ...notificationsPreferences,
  ...navPreferences,
  ...preferencesPreferences,
  ...timePreferences,
  ...wikiPreferences,
  ...researchPreferences,
  ...activityLedPreferences,
  ...keepAwakePreferences,
  ...phoneboxPreferences,
  ...todoPreferences,
};

/** Every slice by its key prefix: the value is that slice file's declaration object. */
export const PREFERENCE_SLICES: Readonly<
  Record<string, Readonly<Record<string, PreferenceDef<unknown>>>>
> = {
  alerts: alertsPreferences,
  shell: shellPreferences,
  project: projectPreferences,
  layout: layoutPreferences,
  fileList: fileListPreferences,
  projects: projectsPreferences,
  home: homePreferences,
  search: searchPreferences,
  plans: plansPreferences,
  git: gitPreferences,
  repos: reposPreferences,
  fileViewer: fileViewerPreferences,
  terminal: terminalPreferences,
  speech: speechPreferences,
  composer: composerPreferences,
  notifications: notificationsPreferences,
  nav: navPreferences,
  preferences: preferencesPreferences,
  time: timePreferences,
  wiki: wikiPreferences,
  research: researchPreferences,
  activityLed: activityLedPreferences,
  keepAwake: keepAwakePreferences,
  phonebox: phoneboxPreferences,
  todo: todoPreferences,
};

/** The whole table, for the registry's own invariants and the store's lookups. */
export const ALL_PREFERENCES: readonly PreferenceDef<unknown>[] =
  Object.values(preferences);
