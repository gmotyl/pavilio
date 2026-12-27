import { useEffect, useState } from "react";
import { keepAwakeApi } from "../../lib/api/keepAwake";
import { preferences } from "../../preferences/declarations";
import { usePreference } from "../../preferences/usePreference";

/**
 * Settings → "Keep awake": this machine's `keepAwake` preference. Drawn only once the server
 * says it can hold off sleep here.
 */
export function KeepAwakeSection() {
  const [keepAwake, setKeepAwake] = usePreference(preferences.keepAwake);
  const [supported, setSupported] = useState(false);

  useEffect(() => {
    keepAwakeApi
      .get()
      .then((answer) => setSupported(answer.supported === true))
      .catch(() => {});
  }, []);

  if (!supported) return null;

  return (
    <div data-testid="keep-awake">
      <h3 className="text-sm font-semibold text-(--text-primary)">Keep awake</h3>
      <div className="rounded p-4 mt-2 max-w-[640px] border border-(--border-subtle) bg-(--bg-surface)">
        <label className="flex items-center gap-2 text-sm text-(--text-primary)">
          <input
            type="checkbox"
            data-testid="keep-awake-enabled"
            checked={keepAwake.enabled}
            onChange={(e) => setKeepAwake({ enabled: e.target.checked })}
          />
          Keep this PC awake while agents work
        </label>
      </div>
    </div>
  );
}
