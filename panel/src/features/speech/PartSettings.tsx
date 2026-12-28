import { preferences } from "../../preferences/declarations";
import { usePreference } from "../../preferences/usePreference";
import type { RunPart } from "./runPart";

const PART_LABELS: Record<RunPart, string> = {
  body: "Answer body",
  section: "80/20 section",
  whole: "Whole answer",
};

/** Each select lists its own default first. */
const AUTOPLAY_PARTS: readonly RunPart[] = ["section", "body", "whole"];
const ARM_PRELOAD_PARTS: readonly RunPart[] = ["whole", "section", "body"];

interface PartSelectProps {
  id: string;
  label: string;
  parts: readonly RunPart[];
  value: RunPart;
  onPick: (part: RunPart) => void;
}

function PartSelect({ id, label, parts, value, onPick }: PartSelectProps) {
  return (
    <div>
      <label htmlFor={id} className="block text-xs mb-1 text-(--text-muted)">
        {label}
      </label>
      <select
        id={id}
        data-testid={id}
        value={value}
        onChange={(e) => onPick(e.target.value as RunPart)}
        className="text-sm px-2 py-1.5 rounded bg-(--bg-surface) text-(--text-primary) border border-(--border-subtle)"
      >
        {parts.map((part) => (
          <option key={part} value={part}>
            {PART_LABELS[part]}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * Settings → Speech: which part of an answer autoplay speaks, and which part
 * an armed or autoplay cell has synthesized before anyone presses play. Two
 * preferences, because hearing only the 80/20 section unasked and having the
 * whole answer ready for a press is the default combination.
 */
export function PartSettings() {
  const [autoplayPart, setAutoplayPart] = usePreference(preferences.speechAutoplayPart);
  const [armPreloadPart, setArmPreloadPart] = usePreference(preferences.speechArmPreloadPart);

  return (
    <div>
      <div className="flex flex-wrap gap-4">
        <PartSelect
          id="speech-autoplay-part"
          label="Autoplay speaks"
          parts={AUTOPLAY_PARTS}
          value={autoplayPart}
          onPick={setAutoplayPart}
        />
        <PartSelect
          id="speech-arm-preload-part"
          label="Arming prepares"
          parts={ARM_PRELOAD_PARTS}
          value={armPreloadPart}
          onPick={setArmPreloadPart}
        />
      </div>
      <p className="text-xs mt-2 text-(--text-muted)">
        An answer without the chosen part is spoken or prepared whole. A change applies to the
        next run and the next arriving answer.
      </p>
    </div>
  );
}
