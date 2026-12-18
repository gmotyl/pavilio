import { AnswerLanguageToggle } from "../repos/AnswerLanguageToggle";
import { useProjectLanguage } from "./useProjectLanguage";

/**
 * The project's Answer language, for Project settings: an EN | PL pair
 * (`AnswerLanguageToggle`). The pressed one is the Project language — the
 * project's own pick, else the workspace default — and
 * the "overrides default" tag shows only while the own pick is set. Picking
 * the workspace default clears the pick.
 */
export function ProjectLanguageSelect({ project }: { project: string }) {
  const { lang, overridden, setLang } = useProjectLanguage(project);
  const labelId = `project-language-${project}`;

  return (
    <div data-testid="project-settings-language-row">
      <div className="flex items-center gap-2 mb-1">
        <span id={labelId} className="block text-xs text-(--text-muted)">
          Answer language
        </span>
        {overridden && (
          <span
            data-testid="project-language-override"
            className="text-[11px] px-2 rounded-full text-(--accent) bg-(--accent-dim)"
          >
            overrides default
          </span>
        )}
      </div>
      <AnswerLanguageToggle lang={lang} onPick={setLang} labelledBy={labelId} testIdPrefix="project-language" />
      <p className="text-xs mt-2 text-(--text-muted)">
        The language this project's agents answer in: todo runs, PR stories and the terminal start pill.
      </p>
    </div>
  );
}
