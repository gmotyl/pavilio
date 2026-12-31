import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Pencil } from "lucide-react";
import type { StoryLanguage } from "../../preferences/declarations";

const OPTIONS: { lang: StoryLanguage; label: string }[] = [
  { lang: "pl", label: "Polski — PL" },
  { lang: "en", label: "English — EN" },
];

const NAME: Record<StoryLanguage, string> = { en: "English", pl: "Polish" };

interface Props {
  lang: StoryLanguage;
  onPick: (lang: StoryLanguage) => void;
  /** The agent Explain and ↻ start, in one line; `own` when it is Explain's own, not the default. */
  agent: { text: string; own: boolean };
  /**
   * The pencil's click, with the language half, which has focus by then. The menu has closed, so
   * the window it opens must be rendered outside it.
   */
  onEditAgent: (half: HTMLElement | null) => void;
  /** While the row's story is being written: the half shows the language but does not open. */
  disabled?: boolean;
  tabIndex?: number;
  testId?: string;
}

/**
 * The right half of a story launch split button: `EN ▾` / `PL ▾`, opening the
 * story-language menu. The choice is the Project language, so the caller holds
 * the value and every half in the project's list reads the same one. Under the
 * languages the menu names Explain's agent, with a pencil that edits it.
 *
 * Same open/close shape as `LayoutPresetMenu` (an invisible backdrop closes it
 * on click, Escape on the keyboard), with arrow keys between the languages and the
 * pencil as in `SidebarRowMenu`. Keys stop here, so the PR list's roving focus never sees an
 * arrow pressed inside the menu.
 *
 * The menu hangs leftwards from the half; when that would cut it off at the
 * left edge of its pane (the `.prs-view` container, else the window), as for a
 * lone Explain in a narrow pane, it opens rightwards instead.
 */
export function StoryLanguageMenu({
  lang,
  onPick,
  agent,
  onEditAgent,
  disabled = false,
  tabIndex,
  testId,
}: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // The languages in order, then the pencil.
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const agentId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const [alignStart, setAlignStart] = useState(false);
  // A half that turns disabled while its menu is open (its story just started) shuts the menu.
  if (disabled && open) setOpen(false);

  useLayoutEffect(() => {
    if (!open) return setAlignStart(false);
    const el = menu.current;
    if (!el) return;
    const pane = el.closest(".prs-view")?.getBoundingClientRect().left ?? 0;
    setAlignStart(el.getBoundingClientRect().left < pane);
  }, [open]);

  useEffect(() => {
    // Opening puts focus on the current choice.
    if (open) items.current[OPTIONS.findIndex((o) => o.lang === lang)]?.focus();
  }, [open, lang]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const at = items.current.indexOf(document.activeElement as HTMLButtonElement);
    const n = OPTIONS.length + 1;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const step = e.key === "ArrowDown" ? 1 : -1;
      items.current[(at + step + n) % n]?.focus();
    } else if (e.key === "Home") items.current[0]?.focus();
    else if (e.key === "End") items.current[n - 1]?.focus();
    else if (e.key === "Escape") close();
    else if (e.key === "Tab") setOpen(false);
    else return;
    if (e.key !== "Tab") e.preventDefault();
  };

  return (
    <span className="pr-lang-wrap">
      <button
        ref={trigger}
        type="button"
        className="pr-act pr-lang"
        data-testid={testId}
        tabIndex={tabIndex}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Story language: ${NAME[lang]}`}
        title={`Story language: ${NAME[lang]}`}
        onClick={() => !disabled && setOpen((o) => !o)}
      >
        {lang.toUpperCase()} <span className="pr-caret">{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <>
          <span className="pr-lang-backdrop" aria-hidden="true" onClick={close} />
          <div
            ref={menu}
            className="pr-lang-menu"
            data-align={alignStart ? "start" : undefined}
            role="menu" aria-label="Story language" onKeyDown={onMenuKey}>
            <div className="pr-lang-hd">Story language</div>
            {OPTIONS.map((o, i) => (
              <button
                key={o.lang}
                data-testid={`story-lang-${o.lang}`}
                ref={(el) => {
                  items.current[i] = el;
                }}
                type="button"
                role="menuitemradio"
                aria-checked={o.lang === lang}
                tabIndex={-1}
                onClick={() => {
                  onPick(o.lang);
                  close();
                }}
              >
                {o.label}
              </button>
            ))}
            <div role="separator" className="pr-lang-sep" />
            {/* Not a menu item: it only says which agent runs, and the pencil is its one control. */}
            <div role="none" className="pr-lang-agent" data-testid="story-agent">
              <span>
                <span aria-hidden="true">✦</span> Explain
                <small id={agentId} data-own={agent.own || undefined}>
                  {agent.text}
                </small>
              </span>
              <button
                data-testid="story-agent-edit"
                ref={(el) => {
                  items.current[OPTIONS.length] = el;
                }}
                type="button"
                role="menuitem"
                aria-label="Edit Explain's agent"
                aria-describedby={agentId}
                aria-haspopup="dialog"
                tabIndex={-1}
                onClick={() => {
                  // Close first: its focus return must not take focus from the opened window.
                  close();
                  onEditAgent(trigger.current);
                }}
              >
                <Pencil size={12} aria-hidden="true" />
              </button>
            </div>
            <div className="pr-lang-ft">Applies to this project</div>
          </div>
        </>
      )}
    </span>
  );
}
