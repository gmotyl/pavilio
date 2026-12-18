import type { StoryLanguage } from "../../preferences/declarations";

const OPTIONS: { lang: StoryLanguage; label: string }[] = [
  { lang: "en", label: "EN" },
  { lang: "pl", label: "PL" },
];

interface Props {
  lang: StoryLanguage;
  onPick: (lang: StoryLanguage) => void;
  /** Id of the element naming the group (`aria-labelledby`). */
  labelledBy: string;
  /** Each button's test id is `${testIdPrefix}-${lang}`. */
  testIdPrefix: string;
}

/**
 * An EN | PL pair of `aria-pressed` buttons in the `AgentCliSelect` look, for
 * picking an Answer language. Shared by the workspace default (Settings) and
 * the per-project pick (Project settings); the caller owns the value.
 */
export function AnswerLanguageToggle({ lang, onPick, labelledBy, testIdPrefix }: Props) {
  return (
    <div
      role="group"
      aria-labelledby={labelledBy}
      className="inline-flex rounded-md overflow-hidden border border-(--border-default)"
    >
      {OPTIONS.map((option, index) => {
        const on = option.lang === lang;
        return (
          <button
            key={option.lang}
            type="button"
            data-testid={`${testIdPrefix}-${option.lang}`}
            aria-pressed={on}
            onClick={() => onPick(option.lang)}
            className={`text-xs px-3 py-1 ${index === 0 ? "" : "border-l border-(--border-default)"} ${
              on ? "bg-(--accent-dim) text-(--accent)" : "bg-transparent text-(--text-secondary)"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
