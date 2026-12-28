import { ArrowUpRight } from "lucide-react";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { preferences } from "../../preferences/declarations";
import { subscribePreference } from "../../preferences/store";
import { ProjectMark } from "../projects/ProjectMark";
import type { PlayerSource, PlayerSourcePort } from "./playerSource";

/** The source, live: its name, its project's identity and whether it still exists. */
export function usePlayerSource(sourceKey: string, port: PlayerSourcePort): PlayerSource {
  // As one string, so a read that found nothing new is equal to the last.
  const read = (): string => JSON.stringify(port.sourceFor(sourceKey));
  const project = port.sourceFor(sourceKey).project?.name;
  const subscribe = useCallback(
    (onChange: () => void) => {
      const offs = [port.subscribe(onChange)];
      if (project !== undefined) {
        offs.push(subscribePreference(preferences.projectColor, project, onChange));
        offs.push(subscribePreference(preferences.projectMark, project, onChange));
      }
      return () => offs.forEach((off) => off());
    },
    [port, project],
  );
  const json = useSyncExternalStore(subscribe, read);
  return useMemo(() => JSON.parse(json) as PlayerSource, [json]);
}

const LABEL = "flex h-10 min-w-0 items-center gap-[7px] overflow-hidden rounded-lg border-none bg-transparent pl-1 pr-2 text-left text-[12px] text-(--text-secondary)";
const LINE = "block truncate";

/** Who is speaking, and the way there; plain text once the source is gone. */
export function PlayerSourceLabel({
  sourceKey,
  source,
  openSource,
}: {
  sourceKey: string;
  source: PlayerSource;
  openSource: PlayerSourcePort["openSource"];
}) {
  const { title, project, exists } = source;
  const content = (
    <>
      {project && <ProjectMark project={project.name} color={project.color} mark={project.mark} size={26} />}
      <span className="min-w-0">
        <b className={`${LINE} font-semibold text-(--text-primary)`}>{title}</b>
        {project && <small className={`${LINE} text-[11px]`}>{project.name}</small>}
      </span>
    </>
  );
  if (!exists) return <div className={LABEL}>{content}</div>;
  const name = `Go to ${title}${project ? ` in ${project.name}` : ""}`;
  return (
    <button
      type="button"
      data-testid="speech-player-source"
      title={name}
      aria-label={name}
      className={`${LABEL} cursor-pointer hover:bg-[rgba(255,255,255,0.06)]`}
      onClick={() => openSource(sourceKey)}
    >
      {content}
      <ArrowUpRight size={13} className="flex-none" aria-hidden />
    </button>
  );
}
