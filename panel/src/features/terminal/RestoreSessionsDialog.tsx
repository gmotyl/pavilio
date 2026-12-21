import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { Bot, SquareTerminal } from "lucide-react";
import type { SnapshotSession } from "../../../server/lib/session-snapshot";
import { apiGet, apiPost, statusMessage } from "../../lib/api/client";
import { queryClient } from "../../lib/query/queryClient";
import { alerts } from "../alerts/store";
import { refreshSessions, terminalSessionsQuery } from "./sessionStore";
import { useProjectColors } from "./useProjectColors";
import { sessionLabel, type SessionMeta } from "./useTerminalSessions";

/** `POST /api/terminal/restore` answer. */
interface RestoreResult {
  sessions: SessionMeta[];
  skipped: { id: string; reason: string }[];
}

/**
 * Every terminal view mounts the dialog, and several can be mounted at once (a project's
 * terminals tab plus the drawer, the all-sessions page). The first mounted one owns it; the
 * rest render nothing and fetch nothing. When the owner unmounts, the next in line takes over.
 */
const claimants: symbol[] = [];
const claimListeners = new Set<() => void>();

function notifyClaims(): void {
  for (const l of [...claimListeners]) l();
}

function subscribeClaims(l: () => void): () => void {
  claimListeners.add(l);
  return () => {
    claimListeners.delete(l);
  };
}

const currentOwner = () => claimants[0];

/** Owns the dialog while it is first in line. */
function useIsDialogOwner(): boolean {
  const [token] = useState(() => Symbol("restore-dialog"));
  useEffect(() => {
    claimants.push(token);
    notifyClaims();
    return () => {
      const at = claimants.indexOf(token);
      if (at !== -1) claimants.splice(at, 1);
      notifyClaims();
    };
  }, [token]);
  return useSyncExternalStore(subscribeClaims, currentOwner, currentOwner) === token;
}

const BTN =
  "px-3 py-1.5 rounded-md border text-[13px] cursor-pointer focus-visible:outline-2 " +
  "focus-visible:outline-(--accent) focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50";

/** One line naming each skipped session (by label when the snapshot still knows it) and why. */
function skippedLine(skipped: RestoreResult["skipped"], offered: SnapshotSession[]): string {
  const names = skipped.map(({ id, reason }) => {
    const saved = offered.find((s) => s.id === id);
    return `${saved ? sessionLabel(saved) : id} (${reason})`;
  });
  return `Not restored: ${names.join(", ")}`;
}

/**
 * Offers the sessions of the last run on a bare panel: shown once the session list has loaded
 * empty and the server's snapshot holds at least one session. Every row starts checked;
 * Restore recreates the checked ones, Cancel closes it for as long as this view stays mounted
 * (a refresh with still no sessions offers it again).
 *
 * It only reads the session list's cache, never fetches it: the store every terminal view
 * subscribes to owns that request. Same modal shape as `CloseTaskDialog`: portalled, Escape
 * (capture phase) and a backdrop click cancel, Tab cycles inside.
 */
export function RestoreSessionsDialog() {
  const owner = useIsDialogOwner();
  const { data: live, isSuccess } = useQuery({ ...terminalSessionsQuery, enabled: false }, queryClient);
  const bare = isSuccess && live.length === 0;
  const [dismissed, setDismissed] = useState(false);
  const [offer, setOffer] = useState<SnapshotSession[] | null>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!owner || !bare || dismissed) return;
    const controller = new AbortController();
    apiGet<{ sessions?: unknown }>("/api/terminal/restorable", { signal: controller.signal })
      .then((answer) => {
        const sessions = Array.isArray(answer?.sessions) ? (answer.sessions as SnapshotSession[]) : [];
        setOffer(sessions);
        setChecked(new Set(sessions.map((s) => s.id)));
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) console.warn("[terminal] restorable sessions fetch failed:", err);
      });
    return () => {
      controller.abort();
      // A list that turned live and empty again must be asked anew, never offered from memory.
      setOffer(null);
    };
  }, [owner, bare, dismissed]);

  const open = owner && bare && !dismissed && offer !== null && offer.length > 0;
  if (!open) return null;

  const cancel = () => setDismissed(true);

  const restore = async () => {
    const ids = offer.filter((s) => checked.has(s.id)).map((s) => s.id);
    if (ids.length === 0 || busy) return;
    setBusy(true);
    try {
      const result = await apiPost<RestoreResult>("/api/terminal/restore", { ids });
      if (result?.skipped?.length) alerts.warning(skippedLine(result.skipped, offer));
      setDismissed(true);
      // The terminal-sessions frame brings the new list too; this does not wait for it.
      void refreshSessions();
    } catch (err) {
      alerts.error("Restoring sessions failed", { detail: statusMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <RestoreDialogFrame
      sessions={offer}
      checked={checked}
      busy={busy}
      onToggle={toggle}
      onCancel={cancel}
      onRestore={() => void restore()}
    />
  );
}

interface FrameProps {
  sessions: SnapshotSession[];
  checked: ReadonlySet<string>;
  busy: boolean;
  onToggle: (id: string) => void;
  onCancel: () => void;
  onRestore: () => void;
}

function RestoreDialogFrame({ sessions, checked, busy, onToggle, onCancel, onRestore }: FrameProps) {
  const { colorFor } = useProjectColors();
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLButtonElement>(null);
  const onCancelRef = useRef(onCancel);
  useEffect(() => {
    onCancelRef.current = onCancel;
  });

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    restoreRef.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onCancelRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // aria-modal: keep Tab / Shift+Tab cycling inside the dialog.
  const trapTab = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const items = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled])") ?? [],
    );
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === dialogRef.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const none = sessions.every((s) => !checked.has(s.id));

  return createPortal(
    <div
      data-testid="restore-sessions-backdrop"
      onClick={onCancel}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50"
    >
      <div
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby="restore-sessions-title"
        aria-describedby="restore-sessions-body"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={trapTab}
        className="w-full max-w-[min(460px,calc(100vw-32px))] rounded-[10px] border border-(--border-default) bg-(--bg-elevated) px-4 py-3.5 text-(--text-primary) outline-none"
      >
        <h2 id="restore-sessions-title" className="m-0 mb-1.5 text-sm font-semibold">
          Restore terminal sessions
        </h2>
        <p id="restore-sessions-body" className="m-0 mb-3 text-[13px] text-(--text-secondary)">
          These terminals were open when the panel last stopped. Restore them and resume their agents?
        </p>
        <ul className="m-0 mb-3 flex max-h-[50vh] list-none flex-col gap-0.5 overflow-y-auto p-0">
          {sessions.map((s) => {
            const label = sessionLabel(s);
            const kind = s.agent?.kind;
            const Icon = kind ? Bot : SquareTerminal;
            return (
              <li key={s.id} data-testid={`restore-row-${s.id}`}>
                <label className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[13px] hover:bg-(--bg-hover)">
                  <input
                    type="checkbox"
                    checked={checked.has(s.id)}
                    onChange={() => onToggle(s.id)}
                    aria-label={label}
                  />
                  <span
                    data-testid={`restore-dot-${s.id}`}
                    aria-hidden
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ background: colorFor(s.project) }}
                  />
                  <span className="min-w-0 flex-1 truncate" title={label}>
                    {label}
                  </span>
                  <span className="flex shrink-0 items-center gap-1 text-[12px] text-(--text-secondary)">
                    <Icon size={13} aria-hidden />
                    {kind ?? "shell"}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            data-testid="restore-sessions-cancel"
            onClick={onCancel}
            className={`${BTN} border-(--border-default) bg-transparent text-(--text-secondary) hover:bg-(--bg-hover) hover:text-(--text-primary)`}
          >
            Cancel
          </button>
          <button
            ref={restoreRef}
            type="button"
            data-testid="restore-sessions-restore"
            disabled={none || busy}
            onClick={onRestore}
            className={`${BTN} font-semibold border-(--accent) bg-(--accent-dim) text-(--accent)`}
          >
            Restore
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
