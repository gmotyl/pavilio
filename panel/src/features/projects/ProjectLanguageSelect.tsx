import type { StoryLanguage } from "../../preferences/declarations";
import { useProjectLanguage } from "./useProjectLanguage";

const OPTIONS: { lang: StoryLanguage; label: string }[] = [
  { lang: "en", label: "EN" },
  { lang: "pl", label: "PL" },
];

/**
 * The project's Answer language, for Project settings: an EN | PL pair of
 * `aria-pressed` buttons in the `AgentCliSelect` look. The pressed one is the
 * Project language — the project's own pick, else the workspace default — and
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
      <div
        role="group"
        aria-labelledby={labelId}
        className="inline-flex rounded-md overflow-hidden border border-(--border-default)"
      >
        {OPTIONS.map((option, index) => {
          const on = option.lang === lang;
          return (
            <button
              key={option.lang}
              type="button"
              data-testid={`project-language-${option.lang}`}
              aria-pressed={on}
              onClick={() => setLang(option.lang)}
              className={`text-xs px-3 py-1 ${index === 0 ? "" : "border-l border-(--border-default)"} ${
                on ? "bg-(--accent-dim) text-(--accent)" : "bg-transparent text-(--text-secondary)"
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </div>
      <p className="text-xs mt-2 text-(--text-muted)">
        The language this project's agents answer in: todo runs, PR stories and the terminal start pill.
      </p>
    </div>
  );
}
