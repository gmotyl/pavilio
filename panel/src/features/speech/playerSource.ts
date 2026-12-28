/** What the speech player says about the terminal or page that speaks. */
import { preferences } from "../../preferences/declarations";
import { readPreference } from "../../preferences/store";
import { isPreferenceScope } from "../../preferences/types";
import { terminalLabel } from "../notifications/notificationText";
import { derivedProjectColor } from "../projects/projectIdentity";
import type { AnswerAlertDeps } from "./answerAlert";
import { isDocSpeechKey, projectOfDocKey } from "./docKey";

export interface PlayerSource {
  /** The terminal's title, else its session name, else the page's file name. */
  title: string;
  project: { name: string; color: string; mark: string } | null;
  /** False: the source belongs to a project other than the one on screen. */
  onScreenProject: boolean;
  exists: boolean;
}

export interface PlayerSourceDeps {
  sessionOf: AnswerAlertDeps["sessionOf"];
  isPageOpen: (key: string) => boolean;
  /** The project whose page the route shows; null on a page of no project. */
  projectOnScreen: string | null;
}

/** The player's way to its source: what it is called, and how to get there. */
export interface PlayerSourcePort {
  sourceFor: (sourceKey: string) => PlayerSource;
  /** Calls `onChange` when a session's name, title or existence may have changed. */
  subscribe: (onChange: () => void) => () => void;
  /** Shows the source. Called by a press on the label, and by nothing else. */
  openSource: (sourceKey: string) => void;
}

/** A pull request description is a page too, keyed `…//pr/<repo>/<number>`: its last segment is no file. */
function pageTitle(key: string): string {
  const name = key.slice(key.lastIndexOf("/") + 1);
  return key.includes("//pr/") ? `PR ${name}` : name;
}

export function playerSource(key: string, deps: PlayerSourceDeps): PlayerSource {
  const isPage = isDocSpeechKey(key);
  const session = isPage ? undefined : deps.sessionOf(key);
  const name = isPage ? projectOfDocKey(key) : session?.project;
  return {
    title: isPage ? pageTitle(key) : session ? terminalLabel(session) : "Terminal",
    project: isPreferenceScope(name)
      ? {
          name,
          color: readPreference(preferences.projectColor, name) || derivedProjectColor(name),
          mark: readPreference(preferences.projectMark, name),
        }
      : null,
    onScreenProject: isPreferenceScope(name) && name === deps.projectOnScreen,
    exists: isPage ? deps.isPageOpen(key) : session !== undefined,
  };
}
