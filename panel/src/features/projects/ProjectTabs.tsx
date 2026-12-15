import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, Search, Terminal } from "lucide-react";
import { REPOS_LABEL, type ProjectTab } from "./useProjectTabs";

/** Labels whose shown text is not the label itself; `capitalize` would turn `qa` into "Qa". */
const TAB_TEXT: Record<string, string> = { qa: "QA" };

/** The text a tab shows. */
const tabText = (label: string) => TAB_TEXT[label] ?? label;

/** A tab's count after its label, e.g. the Todo tab's todo count. */
function TabCount({ count }: { count: number | undefined }) {
  if (count === undefined) return null;
  return (
    <span data-testid="tab-count" className="text-[11px] text-(--text-tertiary)">
      {count}
    </span>
  );
}

interface ListProps {
  tabs: ProjectTab[];
  /** Called when a tab is picked, after its link navigates. */
  onPick: () => void;
}

/**
 * The menu's items: one link per tab, the active one highlighted. Shared by
 * the breadcrumb `ProjectTabsMenu` and the terminal cell header's project tile.
 */
export function ProjectTabsList({ tabs, onPick }: ListProps) {
  return (
    <>
      {tabs.map((tab) => (
        <Link
          key={tab.label}
          to={tab.to}
          state={tab.state}
          onClick={onPick}
          title={tab.label === "iterm" ? "iTerm" : undefined}
          className="flex items-center gap-2 px-3 py-2 capitalize"
          style={{
            background: tab.active ? "var(--bg-active)" : "transparent",
            color: tab.active
              ? "var(--text-primary)"
              : "var(--text-secondary)",
          }}
        >
          {tab.label === "iterm" ? (
            <Terminal className="w-4 h-4" />
          ) : (
            tabText(tab.label)
          )}
          <TabCount count={tab.count} />
        </Link>
      ))}
    </>
  );
}

interface MenuProps {
  tabs: ProjectTab[];
  activeTab: ProjectTab;
}

export function ProjectTabsMenu({ tabs, activeTab }: MenuProps) {
  const [open, setOpen] = useState(false);
  return (
    <div className="md:hidden relative">
      <button
        type="button"
        data-testid="project-tabs-menu-toggle"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px]"
        style={{
          background: "var(--bg-base)",
          color: "var(--text-primary)",
          border: "1px solid var(--border-subtle)",
        }}
        title={activeTab.label === "iterm" ? "iTerm" : undefined}
      >
        <span className="capitalize">
          {activeTab.label === "iterm" ? (
            <Terminal className="w-3 h-3" />
          ) : (
            tabText(activeTab.label)
          )}
        </span>
        <ChevronDown size={12} />
      </button>
      {open && (
        <>
          <div
            className="fixed inset-0 z-30"
            onClick={() => setOpen(false)}
          />
          <div
            className="absolute right-0 top-full z-40 mt-1 min-w-[140px] rounded-md py-1 shadow-lg"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <ProjectTabsList tabs={tabs} onPick={() => setOpen(false)} />
          </div>
        </>
      )}
    </div>
  );
}

interface BarProps {
  tabs: ProjectTab[];
  onToggleSearch: () => void;
  /**
   * Focus layout: no breadcrumb row above, so the row sticks to the very top
   * instead of below the breadcrumb's 36px.
   */
  focus?: boolean;
  /**
   * Keep the fixed sidebar hamburger's corner clear — set in focus while the
   * left sidebar is collapsed, when the button would otherwise sit on the
   * first tab. The width lives in `index.css`.
   */
  hamburgerInset?: boolean;
  /** Controls after the search button, at the row's right end. */
  trailing?: ReactNode;
}

export function ProjectTabsBar({
  tabs,
  onToggleSearch,
  focus = false,
  hamburgerInset = false,
  trailing,
}: BarProps) {
  return (
    <div
      data-testid="project-tabs-bar"
      className={`hidden md:flex gap-2 mb-4 text-sm items-center sticky ${
        focus ? "top-0" : "top-9"
      } z-20 py-2${hamburgerInset ? " tab-row-hamburger-inset" : ""}`}
      style={{
        background: "var(--bg-base)",
        borderBottom: "1px solid var(--border-subtle)",
      }}
    >
      <div className="flex gap-1">
        {tabs.map((tab) => (
          <Link
            key={tab.label}
            to={tab.to}
            state={tab.state}
            title={tab.label === "iterm" ? "iTerm" : undefined}
            className="px-3 py-1.5 rounded-md capitalize transition-colors flex items-center gap-1.5"
            style={{
              background: tab.active ? "var(--bg-active)" : "transparent",
              color: tab.active
                ? "var(--text-primary)"
                : "var(--text-tertiary)",
            }}
            onMouseEnter={(e) => {
              if (!tab.active)
                e.currentTarget.style.background = "var(--bg-hover)";
            }}
            onMouseLeave={(e) => {
              if (!tab.active)
                e.currentTarget.style.background = tab.active
                  ? "var(--bg-active)"
                  : "transparent";
            }}
          >
            {tab.label === "iterm" ? (
              <Terminal className="w-4 h-4" />
            ) : (
              tabText(tab.label)
            )}
            <TabCount count={tab.count} />
          </Link>
        ))}
      </div>
      <button
        data-testid="project-tabs-toggle-search"
        onClick={onToggleSearch}
        className="ml-auto hidden md:block px-2 py-1.5 rounded-md transition-colors"
        style={{ color: "var(--text-tertiary)" }}
        onMouseEnter={(e) =>
          (e.currentTarget.style.background = "var(--bg-hover)")
        }
        onMouseLeave={(e) =>
          (e.currentTarget.style.background = "transparent")
        }
        // ⌘P is the code file search on the repos tab, not this.
        title={tabs.some((t) => t.active && t.label === REPOS_LABEL) ? "Search notes" : "Search notes (⌘P)"}
      >
        <Search size={14} />
      </button>
      {trailing}
    </div>
  );
}
