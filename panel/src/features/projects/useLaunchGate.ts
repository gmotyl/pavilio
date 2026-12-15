import { useRef, useState } from "react";

/**
 * One launch at a time: every control sharing the gate is disabled while a launch's returned
 * promise is pending, so one click (or a double click) cannot start two sessions. `start` calls
 * the launch and closes the gate until a returned promise settles; a plain return leaves it open.
 * A `start` while the gate is closed does nothing, even before `busy` has re-rendered.
 */
export function useLaunchGate() {
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const start = (launch: () => void | Promise<unknown>) => {
    if (pending.current) return;
    const result = launch();
    if (result && typeof (result as Promise<unknown>).finally === "function") {
      pending.current = true;
      setBusy(true);
      void (result as Promise<unknown>)
        .catch(() => undefined)
        .finally(() => {
          pending.current = false;
          setBusy(false);
        });
    }
  };
  return { busy, start };
}

export type LaunchGate = ReturnType<typeof useLaunchGate>;
