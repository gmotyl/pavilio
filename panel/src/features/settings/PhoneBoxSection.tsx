import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, BellRing, Check, Copy } from "lucide-react";
import type { PhoneBoxFailureCode, PhoneBoxStatusResponse } from "../../../shared/api/phonebox";
import { ApiError } from "../../lib/api/client";
import { phoneboxApi } from "../../lib/api/phonebox";
import { copyToClipboard } from "../../lib/clipboard";
import { preferences, type PhoneBoxSettings } from "../../preferences/declarations";
import { preferenceSaved } from "../../preferences/store";
import { usePreference } from "../../preferences/usePreference";
import { useDraft } from "./useDraft";

/** How often the open section asks what the bridge's own sends came to. */
export const STATUS_POLL_MS = 10_000;

/** What to do about a failure; the others are shown in the server's words. */
const ADVICE: Partial<Record<PhoneBoxFailureCode, string>> = {
  "no-key": 'No key is stored. In PhoneBox, open Webhooks, press "Copy key" and paste it here.',
  "no-pin": 'No PhoneBox certificate is trusted yet. Press "Test" to trust it.',
  "untrusted-certificate":
    "PhoneBox shows a new certificate, so nothing is sent. This is expected after PhoneBox was reinstalled. If it was not, check the address first.",
  refused: 'PhoneBox refused the key. In PhoneBox, open Webhooks, press "Copy key" and paste it here again.',
  unreachable:
    'PhoneBox cannot be reached. Start PhoneBox on Windows, turn on "Let the phone connect without the USB cable" (General > Wi-Fi & Tailscale) and check the address.',
};

type Action = "key" | "test" | "trust" | "copy";
const RUNNING: Record<Action, string> = {
  key: "Saving…",
  test: "Testing, this can take half a minute…",
  trust: "Reading the certificate…",
  copy: "Copying…",
};

/** The bridge's errors that a success of the action answers, as the server sees it too. */
const ANSWERS: Record<Action, (code: PhoneBoxFailureCode) => boolean> = {
  key: (code) => code === "no-key" || code === "refused",
  test: () => true,
  trust: (code) => code === "no-pin" || code === "untrusted-certificate" || code === "unreachable",
  copy: () => false,
};

interface Problem {
  code?: PhoneBoxFailureCode;
  text: string;
}
const problemOf = (code: PhoneBoxFailureCode | undefined, message: string): Problem => ({
  code,
  text: (code && ADVICE[code]) || message,
});

function problemFrom(err: unknown): Problem {
  const code = err instanceof ApiError ? (err.body as { code?: PhoneBoxFailureCode } | null)?.code : undefined;
  return problemOf(code, err instanceof Error ? err.message : String(err));
}

const INPUT =
  "text-sm px-2 py-1 rounded border border-(--border-subtle) bg-(--bg-base) text-(--text-primary) w-[220px] max-w-full";
const BUTTON =
  "flex items-center gap-1.5 text-xs px-3 py-1.5 rounded transition-colors border border-(--border-subtle) " +
  "bg-(--bg-surface) text-(--text-secondary) disabled:opacity-50";

/**
 * Settings → "PhoneBox": this machine's `phonebox` preference, the webhook key, which goes to the
 * server and never comes back, and what the last send or test came to.
 */
export function PhoneBoxSection() {
  const [phonebox, setPhonebox] = usePreference(preferences.phonebox);
  const [status, setStatus] = useState<PhoneBoxStatusResponse | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [key, setKey] = useState("");
  const [widget, setWidget] = useState<string | null>(null);
  const [running, setRunning] = useState<Action | null>(null);
  /** What the last action came to; shown until the bridge has something newer to report. */
  const [outcome, setOutcome] = useState<{ done: string } | { problem: Problem } | null>(null);

  const save = (patch: Partial<PhoneBoxSettings>) => setPhonebox((prev) => ({ ...prev, ...patch }));
  const host = useDraft(phonebox.host, (text) => {
    const trimmed = text.trim(); // empty is the detected host
    save({ host: trimmed });
    return trimmed;
  });

  const busy = useRef(false);
  const lastAsked = useRef(0);
  const lastReport = useRef("");
  /** The next status is the first since an action ended, so what is new in it may be the action's own doing. */
  const afterAction = useRef(false);
  const refresh = useCallback(async () => {
    const asked = ++lastAsked.current;
    let next: PhoneBoxStatusResponse;
    try {
      next = await phoneboxApi.status();
    } catch {
      if (asked === lastAsked.current) setUnavailable(true);
      return;
    }
    if (asked !== lastAsked.current) return;
    const report = JSON.stringify([next.lastSuccessAt, next.lastError]);
    if (!afterAction.current && report !== lastReport.current) setOutcome(null);
    afterAction.current = false;
    lastReport.current = report;
    setStatus(next);
    setUnavailable(false);
  }, []);

  useEffect(() => {
    void refresh();
    const poll = setInterval(() => {
      if (!busy.current) void refresh();
    }, STATUS_POLL_MS);
    return () => clearInterval(poll);
  }, [refresh]);

  // Loaded ahead of the press: Safari refuses a clipboard write that comes after a request.
  useEffect(() => {
    phoneboxApi.widget().then(setWidget, () => {});
  }, []);

  /** One action at a time. `action` resolves with what to report. */
  const run = async (name: Action, action: () => Promise<string>): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setRunning(name);
    setOutcome(null);
    try {
      const done = await action();
      setOutcome({ done });
      // Now, not with the next status, which may take a while.
      setStatus((prev) => (prev?.lastError && ANSWERS[name](prev.lastError.code) ? { ...prev, lastError: null } : prev));
    } catch (err) {
      setOutcome({ problem: problemFrom(err) });
    }
    busy.current = false;
    setRunning(null);
    afterAction.current = true;
    void refresh();
  };

  /** The server reads the address from the preference, which may still be on its way there. */
  const withSavedAddress = async (request: () => Promise<void>): Promise<void> => {
    if (!(await preferenceSaved(preferences.phonebox))) throw new Error("The address could not be saved. Reload the page and try again.");
    await request();
  };

  const saveKey = () =>
    run("key", async () => {
      await phoneboxApi.saveKey(key);
      setKey((draft) => (draft === key ? "" : draft)); // another one may have been typed meanwhile
      return "Key saved";
    });
  const removeKey = () =>
    run("key", async () => {
      await phoneboxApi.saveKey("");
      return "Key removed";
    });
  const test = () =>
    run("test", async () => {
      await withSavedAddress(phoneboxApi.test);
      return "Test notification sent";
    });
  const trust = () =>
    run("trust", async () => {
      await withSavedAddress(phoneboxApi.trust);
      return "The new certificate is trusted";
    });
  const copyWidget = () =>
    run("copy", async () => {
      const code = widget ?? (await phoneboxApi.widget());
      setWidget(code);
      if (!(await copyToClipboard(code))) throw new Error("The browser refused the copy. Press the button again.");
      return "Widget code copied";
    });

  let problem: Problem | null = null;
  if (outcome && "problem" in outcome) problem = outcome.problem;
  else if (status?.lastError) problem = problemOf(status.lastError.code, status.lastError.message);
  else if (!outcome && unavailable && !status) problem = { text: "The panel did not report the PhoneBox status." };
  const untrusted =
    problem?.code === "untrusted-certificate" || status?.lastError?.code === "untrusted-certificate";

  return (
    <div data-testid="phonebox">
      <h3 className="text-sm font-semibold text-(--text-primary)">PhoneBox</h3>
      <p className="text-xs mt-1 text-(--text-muted)">
        Shows this machine&apos;s sessions on a phone that runs PhoneBox, with a banner when one waits for you.
      </p>
      <div className="rounded p-4 mt-2 max-w-[640px] border border-(--border-subtle) bg-(--bg-surface)">
        <label className="flex items-center gap-2 text-sm text-(--text-primary)">
          <input
            type="checkbox"
            data-testid="phonebox-enabled"
            checked={phonebox.enabled}
            onChange={(e) => save({ enabled: e.target.checked })}
          />
          Send session states and banners
        </label>
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 mt-3 text-sm text-(--text-primary)">
          <label htmlFor="phonebox-host">Address</label>
          <input
            id="phonebox-host"
            data-testid="phonebox-host"
            type="text"
            spellCheck={false}
            autoCapitalize="none"
            placeholder={status?.detectedHost ?? undefined}
            {...host}
            className={INPUT}
          />
          <label htmlFor="phonebox-key">Webhook key</label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id="phonebox-key"
              data-testid="phonebox-key"
              type="password"
              autoComplete="off"
              aria-describedby="phonebox-key-saved phonebox-hint"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && key.trim() !== "") void saveKey();
              }}
              className={INPUT}
            />
            <button
              type="button"
              data-testid="phonebox-key-save"
              aria-label="Save key"
              onClick={() => void saveKey()}
              disabled={running !== null || key.trim() === ""}
              className={BUTTON}
            >
              Save
            </button>
            {status?.hasKey && (
              <>
                <button
                  type="button"
                  data-testid="phonebox-key-remove"
                  aria-label="Remove key"
                  onClick={() => void removeKey()}
                  disabled={running !== null}
                  className={BUTTON}
                >
                  Remove
                </button>
                <span id="phonebox-key-saved" className="inline-flex items-center gap-1 text-xs text-(--text-muted)">
                  <Check size={12} aria-hidden />
                  <span>Saved</span>
                </span>
              </>
            )}
          </div>
        </div>
        <p id="phonebox-hint" className="text-xs mt-3 text-(--text-muted)">
          In PhoneBox, first turn on &quot;Let the phone connect without the USB cable&quot; (General &gt; Wi-Fi &amp;
          Tailscale). The key is then under Webhooks, &quot;Copy key&quot;. Paste the widget code into a Custom HTML widget.
        </p>
        <div className="flex flex-wrap items-center gap-2 mt-3">
          <button
            type="button"
            data-testid="phonebox-test"
            onClick={() => void test()}
            disabled={running !== null}
            className={BUTTON}
          >
            <BellRing size={11} aria-hidden />
            Test
          </button>
          <button
            type="button"
            data-testid="phonebox-copy-widget"
            onClick={() => void copyWidget()}
            disabled={running !== null}
            className={BUTTON}
          >
            <Copy size={11} aria-hidden />
            Copy widget code
          </button>
        </div>
        {/* Always mounted, so that screen readers announce what appears in it. */}
        <div role="status" data-testid="phonebox-status" className="text-xs">
          {running ? (
            <p className="mt-2 text-(--text-muted)">{RUNNING[running]}</p>
          ) : (
            <>
              {outcome && "done" in outcome && (
                <p className="flex items-center gap-1 mt-2 text-(--text-muted)">
                  <Check size={12} aria-hidden />
                  <span>{outcome.done}</span>
                </p>
              )}
              {problem && (
                <p className="flex items-start gap-1 mt-2 text-(--red)">
                  <AlertTriangle size={12} aria-hidden className="mt-0.5 shrink-0" />
                  <span>{problem.text}</span>
                </p>
              )}
            </>
          )}
        </div>
        {untrusted && (
          <button
            type="button"
            data-testid="phonebox-trust"
            onClick={() => void trust()}
            disabled={running !== null}
            className={`${BUTTON} mt-2`}
          >
            Trust the new certificate
          </button>
        )}
        {/* Outside the live region: it changes with every heartbeat. */}
        {status?.lastSuccessAt && (
          <p className="text-xs mt-2 text-(--text-muted)">
            Last sent {new Date(status.lastSuccessAt).toLocaleString([], { dateStyle: "medium", timeStyle: "medium" })}
          </p>
        )}
      </div>
    </div>
  );
}
