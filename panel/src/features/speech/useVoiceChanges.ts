import { preferences } from "../../preferences/declarations";
import { usePreference } from "../../preferences/usePreference";
import { useOpenaiVoicesSnapshot } from "./useOpenaiVoices";
import { usePocketVoicesSnapshot } from "./usePocketVoices";

/**
 * Re-renders the caller when a key's voice may have changed: the engine, both
 * voice preferences, and the live voice lists, which land after a page reload
 * and turn a saved voice from "unknown" into the one in effect. The values are
 * discarded: subscribing IS the point.
 */
export function useVoiceChanges(): void {
  usePreference(preferences.speechEngine);
  usePreference(preferences.speechVoice);
  usePreference(preferences.speechVoiceByProject);
  usePreference(preferences.speechEngineByProject);
  useOpenaiVoicesSnapshot();
  usePocketVoicesSnapshot();
}
