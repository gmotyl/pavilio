import { useEffect, useState, type ReactNode } from "react";
import { PairingGate } from "./PairingGate";

type Phase = "checking" | "paired" | "gate";

function isLocalHost(): boolean {
  const h = window.location.hostname;
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
}

async function tryExchangeFragment(): Promise<boolean> {
  const hash = window.location.hash;
  const m = hash.match(/[#&]mt=([A-Za-z0-9_-]+)/);
  if (!m) return false;
  const token = m[1];
  try {
    const res = await fetch("/api/auth/mobile-login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
      credentials: "include",
    });
    if (!res.ok) return false;
  } catch {
    // Not a verdict: the status request that follows decides.
    return false;
  }
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  return true;
}

async function probeSession(): Promise<boolean> {
  // Only the server can tell a trusted local request from one that merely has a
  // local host name, so the page asks on every host. `/api/auth/status` is
  // behind the pairing gate but ahead of the `PANEL_TOKEN` gate: 401 means
  // unpaired, 200 means let through. Its `authenticated` field is about the
  // panel token and must not decide here, or the login page would never show.
  try {
    const res = await fetch("/api/auth/status", { credentials: "include" });
    if (res.ok) return true;
    if (res.status === 401) return false;
  } catch {
    // Unreachable: handled with the other answers that carry no verdict.
  }
  // No verdict (network failure, server error): the host's own browser gets the
  // panel and its error handling, any other device the gate and its retry button.
  return isLocalHost();
}

export function MobileAuthBootstrap({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>("checking");

  useEffect(() => {
    if (phase !== "checking") return;
    let cancelled = false;
    (async () => {
      const exchanged = await tryExchangeFragment();
      if (cancelled) return;
      if (exchanged) {
        // Reload rather than `setPhase("paired")`. This document was fetched
        // *before* the cookie existed, and `server/middleware/mobile-auth.ts`
        // 401s every untrusted `/api/*` request without one — so the blocking
        // `GET /api/preferences.js` in index.html 401'd and both injected
        // globals are undefined. Mounting the app on it would leave the
        // preference store reading every portable value as its declared
        // default and silently dropping every portable write, for the whole
        // session. Only a reload re-runs a parser-blocking script, this time
        // with the cookie. The phase stays "checking" until it lands.
        window.location.reload();
        return;
      }
      const ok = await probeSession();
      if (cancelled) return;
      setPhase(ok ? "paired" : "gate");
    })();
    return () => {
      cancelled = true;
    };
  }, [phase]);

  if (phase === "paired") return <>{children}</>;
  // Retry by reloading, for the same reason the exchange does: the gate is only
  // shown on a document whose preferences script 401'd or never arrived, so any
  // session adopted from here has to come with a fresh page load.
  if (phase === "gate") return <PairingGate onRetry={() => window.location.reload()} />;
  return <div className="min-h-screen flex items-center justify-center">Checking pairing…</div>;
}
