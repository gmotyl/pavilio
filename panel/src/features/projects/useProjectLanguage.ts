import { preferences, type StoryLanguage } from "../../preferences/declarations";
import { readPreference } from "../../preferences/store";
import { isPreferenceScope } from "../../preferences/types";
import { usePreference, useScopedPreference } from "../../preferences/usePreference";

/**
 * The Project language without a hook, for click-time reads: the project's
 * own pick, else the workspace default (`storyLanguage`). A missing project
 * reads the workspace default.
 */
export function readProjectLanguage(project: string | null | undefined): StoryLanguage {
  const fallback = readPreference(preferences.storyLanguage);
  if (!isPreferenceScope(project)) return fallback;
  return readPreference(preferences.projectLanguage, project) ?? fallback;
}

export interface ProjectLanguage {
  /** The project's own pick, else the workspace default. */
  lang: StoryLanguage;
  /** Whether the project has its own pick. */
  overridden: boolean;
  /** Stores `lang` for this project; picking the workspace default clears the pick. */
  setLang: (lang: StoryLanguage) => void;
}

/** The language a project's agents are asked to answer in. */
export function useProjectLanguage(project: string): ProjectLanguage {
  const [fallback] = usePreference(preferences.storyLanguage);
  const [own, setOwn] = useScopedPreference(preferences.projectLanguage, project);
  return {
    lang: own ?? fallback,
    overridden: own !== null,
    setLang: (lang) => setOwn(lang === fallback ? null : lang),
  };
}
