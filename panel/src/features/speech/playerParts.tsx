/** What the speech player is made of, whichever form it takes: the floating bar or the dock. */
import { createContext } from "react";
import { usePlayHint } from "./playHint";
import type { PlayerSourcePort } from "./playerSource";
import { PlayerSourceLabel, usePlayerSource } from "./PlayerSourceLabel";
import { RateButton } from "./RateButton";
import { QUEUE_PILL } from "./rowClasses";
import type { SpeechHost } from "./speechHostTypes";
import { BufferingUnderline, SpeechTransport } from "./SpeechTransport";
import { useVoiceChanges } from "./useVoiceChanges";

export interface Player {
  speech: SpeechHost;
  port: PlayerSourcePort;
  /** The voice the host synthesizes a key in; the underline reads the cache by it. */
  voiceFor: (sourceKey: string) => string;
  /** A press of play/pause: a person at the source, and a press of its transport. */
  onPlayPause: (sourceKey: string) => void;
}

/** The panel's player, for the docks; null without a host above. */
export const PlayerContext = createContext<Player | null>(null);

/** What speaks or is paused; null with no run. */
export const playerSourceKey = ({ speech }: Player): string | null =>
  speech.speakingSessionId ?? speech.pausedSessionId ?? null;

export function usePlayerParts({ speech, port, voiceFor, onPlayPause }: Player, sourceKey: string, inView: boolean) {
  useVoiceChanges();
  const source = usePlayerSource(sourceKey, port);
  const hintUnit = usePlayHint(sourceKey);
  const queued = speech.queueFor(sourceKey).pending.length;
  const transport = {
    speechKey: sourceKey,
    // The run's own readings: the cell may be showing another of its answers.
    speech: { ...speech, ...speech.runReadings },
    voice: voiceFor(sourceKey),
  };
  // A source in view is not elsewhere, whatever the route is (`/terminals` shows every project).
  const elsewhere = !inView && !source.onScreenProject;
  return {
    /** The player's box: its name, and the accent of a source from another project. */
    box: {
      role: "group",
      "aria-label": "Speech player",
      "data-speech-player": sourceKey,
      "data-elsewhere": elsewhere ? "" : undefined,
      style: elsewhere ? { borderColor: source.project?.color ?? "var(--accent)" } : undefined,
    },
    label: <PlayerSourceLabel sourceKey={sourceKey} source={source} openSource={port.openSource} />,
    controls: (
      <>
        <SpeechTransport
          {...transport}
          state={
            speech.pausedSessionId === sourceKey
              ? "paused"
              : speech.stateFor(sourceKey) === "stalled"
                ? "stalled"
                : "speaking"
          }
          onPress={() => onPlayPause(sourceKey)}
        />
        {source.project && (
          <RateButton project={source.project.name} testId={`speech-player-rate-${sourceKey}`} />
        )}
      </>
    ),
    queue: queued > 0 && (
      <span
        data-testid={`speech-player-queue-${sourceKey}`}
        // On the label's line where the bar takes two (`SpeechPlayer`).
        className={`${QUEUE_PILL} bg-[rgba(255,255,255,0.08)] @max-[360px]/player:-order-2`}
      >
        +{queued}
      </span>
    ),
    underline: <BufferingUnderline {...transport} hintUnit={hintUnit} />,
  };
}
