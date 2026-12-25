import { useQuery } from "@tanstack/react-query";
import { useEffect, useReducer, useState } from "react";
import { projectsQueries } from "../../lib/query/keys";
import { queryClient } from "../../lib/query/queryClient";
import { preferences } from "../../preferences/declarations";
import { usePreference } from "../../preferences/usePreference";
import { orderProjects } from "../shell/sidebarOrder";
import { terminalSessionsQuery } from "../terminal/sessionStore";
import { useAllTerminalSessions } from "../terminal/useAllTerminalSessions";
import { useProjectColors } from "../terminal/useProjectColors";
import {
  type ActivityState,
  getActivityState,
  getAttentionSinceAt,
  subscribeActivity,
} from "../terminal/useTerminalActivityChannel";
import { nameColor, usePanelTheme } from "./nameColor";
import { ProjectMark } from "./ProjectMark";
import { buildProjectTiles, type ProjectTile, waitedFor } from "./projectTileModel";

const MINUTE_MS = 60_000;

/** The longest the tiles wait for the project list; after it they show in the order known so far. */
export const ORDER_WAIT_MS = 2_000;

/** The most dots of full size that fit on one line of a phone's low tile. */
const LOW_TILE_DOTS = 7;

const DOT: Record<ActivityState, string> = {
  attention:
    "bg-[#4ade80] animate-[tile-dot-attention_1.6s_ease-in-out_infinite] motion-reduce:animate-none",
  busy: "bg-[#f87171] animate-[tile-dot-busy_1.6s_ease-in-out_infinite] motion-reduce:animate-none",
  idle: "border-2 border-[#64748b]",
};

/** Re-renders on every activity event of `ids`, and once a minute for the waiting times. */
function useActivityRender(ids: string[]): void {
  const [, render] = useReducer((n: number) => n + 1, 0);
  const key = ids.join("|");
  useEffect(() => {
    render(); // an event may have arrived between the render and this subscription
    const unsubscribe = ids.map((id) => subscribeActivity(id, render));
    return () => unsubscribe.forEach((off) => off());
    // `key` stands for the ids: the array is new on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => {
    const timer = setInterval(render, MINUTE_MS);
    return () => clearInterval(timer);
  }, []);
}

/** True once `ms` have passed since the mount. */
function useElapsed(ms: number): boolean {
  const [elapsed, setElapsed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setElapsed(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return elapsed;
}

/** The state line in two parts: `name` may be cut, `rest` always shows. */
function lineText(line: ProjectTile["line"], now: number): { name?: string; rest: string } {
  if (line.kind === "idle") return { rest: "idle" };
  if (line.kind === "working") return { rest: `${line.count} working` };
  const waited = line.since === null ? "" : ` · ${waitedFor(line.since, now)}`;
  return { name: line.name, rest: `${waited}${line.more > 0 ? ` +${line.more}` : ""}` };
}

interface Props {
  onOpen: (tile: ProjectTile) => void;
  onGoToProjects: () => void;
}

/** One tile per project with an open terminal, in the sidebar's order. */
export function ProjectTiles({ onOpen, onGoToProjects }: Props) {
  const { sessions } = useAllTerminalSessions();
  const { data: projects, isPending: orderPending } = useQuery(projectsQueries.list());
  const waitedForOrder = useElapsed(ORDER_WAIT_MS);
  const [sidebarOrder] = usePreference(preferences.sidebarOrder);
  const { colorFor } = useProjectColors();
  const theme = usePanelTheme();
  useActivityRender(sessions.map((s) => s.id));
  // The store publishes an empty list before its first answer, so an empty one is read off the
  // cache. A passive observer: the store owns the fetching, on the app's own client.
  const noneOpen = useQuery(
    { ...terminalSessionsQuery, enabled: false, select: (list) => list.length === 0 },
    queryClient,
  ).data;

  if (sessions.length === 0) {
    if (!noneOpen) return null;
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-(--text-secondary)">
        <p className="text-[17px]">No open terminals</p>
        <button
          type="button"
          data-testid="project-tiles-go-to-projects"
          onClick={onGoToProjects}
          className="rounded-full border border-(--border-strong) bg-(--bg-surface) px-4 py-2 text-(--text-primary)"
        >
          Go to Projects
        </button>
      </div>
    );
  }
  // Drawn before the projects are known, the tiles would change places under a finger.
  if (orderPending && !waitedForOrder) return null;

  const now = Date.now();
  const known = projects ?? [];
  const tiles = buildProjectTiles({
    sessions,
    activityOf: getActivityState,
    attentionSince: getAttentionSinceAt,
    order: orderProjects(
      known.map((p) => ({ name: p.name, group: p.group || null, kind: p.kind ?? "project" })),
      sidebarOrder,
    ),
  });

  return (
    <ul className="grid min-h-0 flex-1 auto-rows-[minmax(84px,150px)] grid-cols-2 content-start gap-2.5 overflow-y-auto px-3 pt-2 pb-5 md:grid-cols-[repeat(auto-fill,minmax(240px,1fr))] md:px-6">
      {tiles.map((tile) => {
        const { name, rest } = lineText(tile.line, now);
        const waiting = tile.line.kind === "waiting";
        const many = tile.dots.length > LOW_TILE_DOTS;
        return (
          // The size container lets the tile tighten when its row is low.
          <li key={tile.project} className="min-w-0 [container-type:size]">
            <button
              type="button"
              data-testid={`project-tile-${tile.project}`}
              aria-label={`${tile.project}: ${name ?? ""}${rest}`}
              onClick={() => onOpen(tile)}
              className={`flex h-full w-full min-w-0 flex-col rounded-xl border p-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent) [@container(max-height:125px)]:px-[11px] [@container(max-height:125px)]:py-[9px] ${
                waiting
                  ? "border-(--green) bg-[#10241a]"
                  : "border-(--border-subtle) bg-(--bg-surface)"
              }`}
            >
              <span className="flex min-w-0 shrink-0 items-center gap-2">
                <ProjectMark
                  project={tile.project}
                  size={26}
                  kind={known.find((p) => p.name === tile.project)?.kind}
                />
                <span
                  className="min-w-0 truncate text-base font-bold"
                  style={{ color: nameColor(colorFor(tile.project), theme) }}
                >
                  {tile.project}
                </span>
              </span>
              {/* Shows as many whole lines of dots as the tile has room for and hides the rest; a low
                  tile has room for one, with smaller dots when there are many. The padding, and the
                  10 px between lines, keep the 5 px rings whole and those of hidden dots out of sight.
                  The rest of a full tile takes 72 px, and a line 26 px. */}
              <span
                data-testid="project-tile-dots"
                className={`-mx-[5px] mt-[9px] -mb-[5px] flex max-h-[round(down,100cqh-72px,26px)] shrink-0 flex-wrap gap-x-2 gap-y-2.5 overflow-hidden p-[5px] [@container(max-height:125px)]:mt-[3px] ${
                  many
                    ? "[@container(max-height:125px)]:max-h-[18px] [@container(max-height:125px)]:gap-x-1"
                    : "[@container(max-height:125px)]:max-h-[23px]"
                }`}
              >
                {tile.dots.map((dot) => (
                  <i
                    key={dot.sessionId}
                    data-state={dot.state}
                    className={`aspect-square w-4 rounded-full ${
                      many
                        ? "[@container(max-height:125px)]:w-2"
                        : "[@container(max-height:125px)]:w-[13px]"
                    } ${DOT[dot.state]}`}
                  />
                ))}
              </span>
              <span
                data-testid="project-tile-line"
                className={`mt-auto flex min-w-0 shrink-0 text-[13px] leading-4 ${
                  waiting ? "text-(--green)" : "text-(--text-secondary)"
                }`}
              >
                {name !== undefined && <span className="min-w-0 truncate">{name}</span>}
                <span className="shrink-0 whitespace-pre">{rest}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
