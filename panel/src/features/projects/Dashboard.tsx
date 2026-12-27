import { type KeyboardEvent, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useIsMobile } from "../shell/useIsMobile";
import HomeProjects from "./HomeProjects";
import { openProjectTile } from "./openProjectTile";
import { ProjectTiles } from "./ProjectTiles";

const TABS = [
  { id: "tiles", label: "Tiles", to: "/" },
  { id: "projects", label: "Projects", to: "/?tab=projects" },
] as const;
type TabId = (typeof TABS)[number]["id"];

const PANEL_ID = "home-panel";
const tabDomId = (id: TabId) => `home-tab-${id}`;

/** Home. The URL alone says which tab is shown, so `/` always opens on the tiles. */
export default function Dashboard() {
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const [params] = useSearchParams();
  const selected: TabId = params.get("tab") === "projects" ? "projects" : "tiles";
  const buttons = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});

  const select = (tab: (typeof TABS)[number]) => {
    if (tab.id !== selected) navigate(tab.to);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    // Alt+Left, for one, is the browser's Back.
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    // With two tabs both arrows lead to the other one.
    const other = TABS.find((tab) => tab.id !== selected)!;
    select(other);
    buttons.current[other.id]?.focus();
  };

  const tiles = selected === "tiles";
  return (
    // The tiles share what the breadcrumb bar leaves of the page, and on a phone of the part the
    // browser's own bars leave visible. The Projects tab scrolls with the page.
    <div
      className={
        tiles
          ? "flex h-[calc(100%-var(--breadcrumb-h,0px))] max-h-[calc(100dvh-var(--breadcrumb-h,0px))] flex-col"
          : ""
      }
    >
      {/* On a phone the left padding clears the corner menu button. */}
      <div className="sticky top-[var(--breadcrumb-h,0px)] z-20 flex h-[52px] shrink-0 items-center bg-(--bg-base) pr-3 pl-12 md:px-6">
        <div
          role="tablist"
          aria-label="Home"
          onKeyDown={onKeyDown}
          className="flex flex-1 gap-1 rounded-[10px] bg-(--bg-surface) p-[3px] md:max-w-xs"
        >
          {TABS.map((tab) => {
            const active = tab.id === selected;
            return (
              <button
                key={tab.id}
                data-testid={`home-tab-${tab.id}`}
                ref={(el) => {
                  buttons.current[tab.id] = el;
                }}
                type="button"
                role="tab"
                id={tabDomId(tab.id)}
                aria-selected={active}
                aria-controls={PANEL_ID}
                tabIndex={active ? 0 : -1}
                onClick={() => select(tab)}
                className={`h-[34px] flex-1 rounded-lg text-sm focus-visible:outline-2 focus-visible:outline-(--accent) ${
                  active
                    ? "bg-(--bg-active) font-semibold text-(--text-primary)"
                    : "text-(--text-secondary)"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>
      <div
        role="tabpanel"
        id={PANEL_ID}
        aria-labelledby={tabDomId(selected)}
        className={tiles ? "flex min-h-0 flex-1 flex-col" : ""}
      >
        {tiles ? (
          <ProjectTiles
            onOpen={(tile) => openProjectTile(tile, navigate, { openPane: isMobile })}
            onGoToProjects={() => navigate("/?tab=projects")}
          />
        ) : (
          <HomeProjects />
        )}
      </div>
    </div>
  );
}
