import { useMemo } from "react";
import { engineVoiceOf, isCascadeVoiceKey } from "./engines";
import { groupVoices } from "./voiceGroups";
import { useOpenaiVoices } from "./useOpenaiVoices";
import { usePocketVoicesSnapshot, usePrimePocketVoices } from "./usePocketVoices";
import { getProjectVoices, getStoredEngine, setEngineVoice, setProjectEngineVoice } from "./voices";
import { voicesOf } from "./voicesOf";

/**
 * The narrowest Speech row that shows the voice select, in px. A cell's row is
 * the fuller one: the narrowest with the player (`ROW_PLAYER_MIN_WIDTH`, 628),
 * the 41px its trail grows by from 768px up, where the count of waiting answers
 * is a pill beside the eye, and the select's 128px with the rail's 2px gap:
 * 799, and one to spare. That holds for a count of two digits; one of three
 * takes up to 6px of the row's right padding between 800 and 807px, and
 * clips or overlaps nothing. `CellPlayer.layout.test.tsx` holds the row to it.
 * The class below spells the same number: the stylesheet is built from literals.
 */
export const RAIL_VOICE_MIN_WIDTH = 800;

/*
 * Bare, as the rate beside it: no border or fill, the row's small text. A fixed
 * width, so a pick moves no other control; a longer name is cut short, and
 * whole in the title. The options are painted for the popup, which takes the
 * select's own ground, and its scrollbar and highlight go by the dark scheme. A row
 * (the nearest container) under the minimum hides it: every other control has
 * its room first.
 */
const SELECT =
  "h-(--speech-btn,2.75rem) w-32 flex-none rounded-lg border-none bg-transparent px-1 text-[12px] text-ellipsis " +
  "text-(--text-secondary) cursor-pointer transition-[color,background] duration-200 ease-[ease] [color-scheme:dark] " +
  "[&:hover]:bg-[rgba(255,255,255,0.06)] [&:hover]:text-(--text-primary) " +
  "[&_optgroup]:bg-(--bg-elevated) [&_optgroup]:text-(--text-primary) [&_option]:bg-(--bg-elevated) [&_option]:text-(--text-primary) " +
  "@max-[800px]:hidden";

interface RailVoiceSelectProps {
  sourceKey: string;
  /** The voice the host synthesizes the source in, as its `voiceFor` port tells it. */
  voice: string;
  /** The project the source speaks for; none follows the default voice. */
  project: string | undefined;
  /** Told after a pick, once the voice is in effect: the host starts the sentence again in it. */
  onPicked: () => void;
}

/**
 * The voice select on the rail: the voice the run's source speaks with, among
 * its engine's voices in the Settings picker's groups. A pick goes where that
 * voice is kept: to the project's own voice for the engine when it has one
 * (`speech.voiceByProject`), else to the engine's voice on Settings
 * (`speech.voice`). The sentence that speaks starts again in the voice picked
 * (`onRestartUnit`); a held run stays held, and does so when it is resumed.
 *
 * Nothing under the cascade, which has no one voice, nor while the voice is not
 * one of the engine's catalog: an engine with no voices, or a list not loaded yet.
 */
export function RailVoiceSelect({ sourceKey, voice, project, onPicked }: RailVoiceSelectProps) {
  // A project on an engine other than the global one carries it in the key.
  const keyed = engineVoiceOf(voice);
  const engine = keyed?.engine ?? getStoredEngine();
  const id = keyed?.voice ?? voice;
  const { voices: openaiVoices } = useOpenaiVoices(engine === "openai");
  // The workspace voices of a pocket engine arrive from the panel server.
  const pocket = usePocketVoicesSnapshot();
  usePrimePocketVoices(engine === "pocket" || engine === "pocket-pl");
  const catalog = useMemo(() => voicesOf(engine, openaiVoices), [engine, openaiVoices, pocket]);
  const groups = useMemo(
    () => groupVoices(catalog, typeof navigator === "undefined" ? "" : navigator.language),
    [catalog],
  );
  const picked = catalog.find((option) => option.id === id);
  if (isCascadeVoiceKey(voice) || !picked) return null;
  return (
    <select
      aria-label="Voice"
      title={picked.label}
      data-testid={`speech-player-voice-${sourceKey}`}
      value={id}
      className={SELECT}
      onChange={(e) => {
        const own = project !== undefined && getProjectVoices(project)[engine] !== undefined;
        if (own) setProjectEngineVoice(project, engine, e.target.value);
        else setEngineVoice(engine, e.target.value);
        onPicked();
      }}
    >
      {groups.map((group) => (
        <optgroup key={group.label} label={group.label}>
          {group.voices.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
