import { usePlayerParts, type Player } from "./playerParts";

/**
 * The rail form of the speech player, in the Speech row of the cell or page that speaks: no box,
 * spacing alone groups it, and play/pause is the row's one filled control. Option A of
 * `projects/pavilio/mockups/2026-12-30-docked-speech-player-options.html`. The row names the
 * source and the pill by the eye the count of answers, so it does neither, and it counts no
 * sentences: the underline tells the position. Where the row has room, the voice the source speaks
 * with is picked here (`RailVoiceSelect`). The buffering underline is the row's bottom edge and not the
 * player's (`RowUnderline`), and the player is centred in the row's free space: its auto margins
 * take it all, as the trail gives up its own in a row with `data-rail` (`TRAIL`).
 */
export function RailPlayer({ player, sourceKey }: { player: Player; sourceKey: string }) {
  const { box, controls, ends } = usePlayerParts(player, sourceKey, {
    inView: true,
    place: sourceKey,
    rail: true,
  });
  return (
    <div {...box} className="mx-auto flex flex-none items-center gap-[2px] [--speech-btn:40px]">
      {controls}
      <span className="w-4 flex-none" />
      {ends}
    </div>
  );
}
