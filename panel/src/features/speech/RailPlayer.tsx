import { usePlayerParts, type Player } from "./playerParts";

/**
 * The rail form of the speech player, in the Speech row of the cell or page that speaks: no box,
 * spacing alone groups it, and play/pause is the row's one filled control. Option A of
 * `projects/pavilio/mockups/2026-12-30-docked-speech-player-options.html`. The row names the
 * source and the pill by the eye the count of answers, so it does neither; its own counter is
 * of sentences (`SentenceCounter`).
 */
export function RailPlayer({ player, sourceKey }: { player: Player; sourceKey: string }) {
  const { box, controls, ends, underline } = usePlayerParts(player, sourceKey, {
    inView: true,
    place: sourceKey,
    rail: true,
  });
  return (
    // As tall as the row's buttons: 40px ones over the underline's 4px.
    <div {...box} className="relative flex h-11 flex-none items-center gap-[2px] pb-1 [--speech-btn:40px]">
      {controls}
      <span className="w-4 flex-none" />
      {ends}
      {underline}
    </div>
  );
}
