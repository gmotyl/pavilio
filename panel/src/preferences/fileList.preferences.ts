/** The `fileList` preferences: one slice of the registry `declarations.ts` assembles. */

import { bool, json, num } from "./codecs";
import { definePreference } from "./types";

import type { SortDir, SortKey } from "../features/projects/fileListControls";

/** The file list's one sort, shared across every tab and project. */
export interface FileListSort {
  sortKey: SortKey;
  sortDir: SortDir;
}

export const fileListPreferences = {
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
};
