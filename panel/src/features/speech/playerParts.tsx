/** What the speech player is made of, whichever form it takes: the floating bar, the one in a cell's row or the dock. */
import { Square, X } from "lucide-react";
import { createContext } from "react";
import { isDocSpeechKey } from "./docKey";
import { usePlayHint } from "./playHint";
import type { PlayerSourcePort } from "./playerSource";
import { PlayerSourceLabel, usePlayerSource } from "./PlayerSourceLabel";
import { RailVoiceSelect } from "./RailVoiceSelect";
import { RateButton } from "./RateButton";
import { QUEUE_PILL, ROW_BUTTON } from "./rowClasses";
import type { SpeechHost } from "./speechHostTypes";
import { BufferingUnderline, SpeechTransport } from "./SpeechTransport";
import { usePlayerFocus } from "./usePlayerFocus";
import { useVoiceChanges } from "./useVoiceChanges";

export interface Player {
  speech: SpeechHost;
  port: PlayerSourcePort;
  /** The voice the host synthesizes a key in; the underline reads the cache by it. */
  voiceFor: (sourceKey: string) => string;
  /** A press of play/pause: a person at the source, and a press of its transport. */
  onPlayPause: (sourceKey: string) => void;
  /** A person at the source, with no press of its transport. */
  onArrival: (sourceKey: string) => void;
}

/** The panel's player, for the docks; null without a host above. */
export const PlayerContext = createContext<Player | null>(null);

/** What speaks or is paused; null with no run. */
export const playerSourceKey = ({ speech }: Player): string | null =>
  speech.speakingSessionId ?? speech.pausedSessionId ?? null;

interface PartsOptions {
  /** The source is on screen, whatever the route says. */
  inView: boolean;
  /** Whose slot the player stands in or by. */
  place: string;
  /** The rail form: a voice select follows the steps where the row has room. */
  rail?: boolean;
}

const STOP = { answer: "Stop — done with this answer", page: "Stop — done with this page" };
const CLOSE = "Close — stop and clear the queue";

/** What the transport and the underline read of `sourceKey`'s run. */
const transportOf = ({ speech, voiceFor }: Player, sourceKey: string) => ({
  speechKey: sourceKey,
  // The run's own readings: the cell may be showing another of its answers.
  speech: { ...speech, ...speech.runReadings },
  voice: voiceFor(sourceKey),
});

/** The buffering underline of `sourceKey`'s run: the player's own, or its Speech row's bottom edge. */
export function PlayerUnderline({ player, sourceKey }: { player: Player; sourceKey: string }) {
  useVoiceChanges();
  return <BufferingUnderline {...transportOf(player, sourceKey)} hintUnit={usePlayHint(sourceKey)} />;
}

export function usePlayerParts(player: Player, sourceKey: string, { inView, place, rail = false }: PartsOptions) {
  const { speech, port, onPlayPause, onArrival } = player;
  const focus = usePlayerFocus(place);
  useVoiceChanges();
  const source = usePlayerSource(sourceKey, port);
  const stop = isDocSpeechKey(sourceKey) ? STOP.page : STOP.answer;
  const queued = speech.queueFor(sourceKey).pending.length;
  const transport = transportOf(player, sourceKey);
  // A source in view is not elsewhere, whatever the route is (`/terminals` shows every project).
  const elsewhere = !inView && !source.onScreenProject;
  return {
    /** The player's box: its name, and the accent of a source from another project. */
    box: {
      ref: focus.box,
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
        {rail && (
          <RailVoiceSelect
            sourceKey={sourceKey}
            voice={transport.voice}
            project={source.project?.name}
            onPicked={() => speech.onRestartUnit(sourceKey)}
          />
        )}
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
    ends: (
      <>
        <button
          ref={focus.stop}
          type="button"
          title={stop}
          aria-label={stop}
          data-testid={`speech-player-stop-${sourceKey}`}
          className={ROW_BUTTON}
          // The focus follows to the next player's Stop, so a held Enter would
          // mark the whole queue heard.
          onKeyDown={(e) => {
            if (e.repeat && e.key === "Enter") e.preventDefault();
          }}
          onClick={() => {
            // Done with the answer or page: a person is at the source.
            onArrival(sourceKey);
            speech.onDone();
          }}
        >
          <Square size={14} fill="currentColor" />
        </button>
        <button
          type="button"
          title={CLOSE}
          aria-label={CLOSE}
          data-testid={`speech-player-close-${sourceKey}`}
          className={ROW_BUTTON}
          onClick={speech.onClose}
        >
          <X size={18} />
        </button>
      </>
    ),
    underline: <PlayerUnderline player={player} sourceKey={sourceKey} />,
  };
}
