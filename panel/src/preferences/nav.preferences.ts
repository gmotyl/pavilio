/** The `nav` preferences: one slice of the registry `declarations.ts` assembles. */

import { json } from "./codecs";
import { definePreference } from "./types";

export const navPreferences = {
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
};
