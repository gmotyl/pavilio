import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { matchQuery, useQuery } from "@tanstack/react-query";
import { Bot, SquareTerminal } from "lucide-react";
import type { RestoreResult } from "../../../server/lib/session-restore";
import type { SnapshotSession } from "../../../server/lib/session-snapshot";
import type { RestoreIssue } from "../../../shared/api/terminal";
import { apiGet, apiPost, statusMessage } from "../../lib/api/client";
import { TERMINAL_SESSIONS_KEY } from "../../lib/query/keys";
import { queryClient } from "../../lib/query/queryClient";
import { alerts } from "../alerts/store";
import { REALTIME_RECONNECT_FRAME, subscribeRealtime } from "../realtime/channel";
import { setRestorePending } from "./restorePending";
import { refreshSessions, terminalSessionsQuery } from "./sessionStore";
import { useProjectColors } from "./useProjectColors";
import { sessionLabel } from "./useTerminalSessions";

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

/**
 * The offer is a once-per-page-load thing, shared by every instance (so a handover keeps it):
 * `checked` — the first loaded session list has been looked at, so `/restorable` is asked at
 * most once and only if that list was empty; `offer` — its answer; `dismissed` — Cancel, a
 * successful Restore, or sessions going live ended the offer for this page load;
 * `awaitingFresh` — a reconnect re-armed the check and the cached list predates it, so the
 * check waits for the next fetched list; `restoring` — a restore POST is in flight. That one is
 * tab-wide too, so a view mounted before it settles (navigated away and back) cannot send a second
 * one; a re-arm keeps it, because the POST it tracks is still running. `awaitingRestored` — a
 * restore POST succeeded and the grids keep their layout until a fetched list holds the sessions it
 * brought back (see `RESTORED_LIST_LIMIT`).
 *
 * A panel restart does not reload an open page, only its socket reconnects, so a reconnect
 * counts as a new "page load" for the offer: it starts over on the list fetched after it.
 */
interface OfferState {
  checked: boolean;
  offer: SnapshotSession[] | null;
  dismissed: boolean;
  awaitingFresh: boolean;
  restoring: boolean;
  awaitingRestored: { ids: readonly string[]; lists: number } | null;
  /** Which arming this offer belongs to (`offerGeneration` when it was armed); keys the selection. */
  generation: number;
}

const INITIAL_OFFER: OfferState = {
  checked: false,
  offer: null,
  dismissed: false,
  awaitingFresh: false,
  restoring: false,
  awaitingRestored: null,
  generation: 0,
};

/**
 * How many successful session lists may lack a restored session before the grids stop waiting
 * for it. The refresh after the POST can fail, and the lists before the next good one say nothing;
 * but a session that never shows up (it died right after its respawn) must not hold the layout
 * for the page's life.
 */
const RESTORED_LIST_LIMIT = 3;
let offerState: OfferState = INITIAL_OFFER;
/** Bumped on every re-arm so a `/restorable` answer from before it is dropped. */
let offerGeneration = 0;
const offerListeners = new Set<() => void>();

function setOfferState(patch: Partial<OfferState>): void {
  offerState = { ...offerState, ...patch };
  publishPending();
  for (const l of [...offerListeners]) l();
}

/**
 * Whether the offer may still bring sessions back: armed, and a restore is running or the
 * offer is neither ended nor known to be empty. Until then the terminal grids keep the ids
 * a bare list lacks (see `restorePending`), so a restore lands in the arrangement it left.
 */
function publishPending(): void {
  const { checked, offer, dismissed, awaitingFresh, restoring, awaitingRestored } = offerState;
  setRestorePending(
    stopWatching !== null &&
      (restoring ||
        awaitingRestored !== null ||
        (!dismissed && (!checked || awaitingFresh || offer === null || offer.length > 0))),
  );
}

function subscribeOffer(l: () => void): () => void {
  offerListeners.add(l);
  return () => {
    offerListeners.delete(l);
  };
}

const getOfferState = () => offerState;

/** Ends the offer for this page load, in every instance. */
function dismissOffer(): void {
  setOfferState({ dismissed: true });
}

/** Looks at the first loaded session list once: asks for the snapshot only if it is empty. */
function checkFirstList(live: readonly unknown[]): void {
  if (offerState.checked) return;
  if (live.length > 0) {
    setOfferState({ checked: true, dismissed: true });
    return;
  }
  setOfferState({ checked: true });
  askRestorable(offerGeneration, 1);
}

/** How many times `/restorable` is asked before a failure counts as "nothing to offer". */
const RESTORABLE_ATTEMPTS = 3;
/** Delay before the first retry; doubled for each one after it. */
const RESTORABLE_RETRY_MS = 300;
let restorableRetry: ReturnType<typeof setTimeout> | null = null;

/**
 * Asks for the snapshot. A failure says nothing about what the last run had, so the offer stays
 * unknown (and the grids keep their ids) while it is retried with backoff; only once the
 * attempts run out does it settle as empty, so a failing endpoint cannot hold the layout forever.
 */
function askRestorable(generation: number, attempt: number): void {
  // Not tied to the asking instance: a handover mid-request still gets the answer.
  apiGet<{ sessions?: unknown }>("/api/terminal/restorable")
    .then((answer) => {
      if (generation !== offerGeneration) return;
      const sessions = Array.isArray(answer?.sessions) ? (answer.sessions as SnapshotSession[]) : [];
      setOfferState({ offer: sessions });
    })
    .catch((err: unknown) => {
      if (generation !== offerGeneration) return;
      console.warn("[terminal] restorable sessions fetch failed:", err);
      // Sessions went live meanwhile: the offer is over, nothing left to ask.
      if (offerState.dismissed) return;
      if (attempt >= RESTORABLE_ATTEMPTS) {
        // Nothing to offer: settles the pending restore so the grids prune again.
        setOfferState({ offer: [] });
        return;
      }
      restorableRetry = setTimeout(() => {
        restorableRetry = null;
        if (generation === offerGeneration && !offerState.dismissed) askRestorable(generation, attempt + 1);
      }, RESTORABLE_RETRY_MS * 2 ** (attempt - 1));
    });
}

function cancelRestorableRetry(): void {
  if (restorableRetry !== null) clearTimeout(restorableRetry);
  restorableRetry = null;
}

/**
 * Armed by the first dialog owner, then tab-wide for the page's life, owner or not: every
 * successful fetch of the session list is looked at here, so the offer's lifecycle does not
 * depend on a terminal view being mounted. A list fetched while no owner is mounted still
 * settles the first-list check, and a non-empty one still ends a standing offer — a view
 * mounted later only renders what is left.
 *
 * The realtime reconnect re-arms the one-time check; the next successful fetch of the session
 * list started after it releases it (`staleFirstLoad`). Gated on the query cache's `success` event rather than on `dataUpdatedAt`:
 * a timestamp taken at the reconnect can equal the stale list's in the same millisecond.
 *
 * Accepted side effect: the frame cannot tell a panel restart from a network blip, so a blip
 * while the panel is bare after a Cancel offers it once more. Telling them apart would need a
 * server boot id in the frame.
 */
let stopWatching: (() => void) | null = null;

/**
 * A first load of the list that was in flight when the reconnect re-armed the check. The
 * reconnect's invalidation joins such a load instead of replacing it (a load with data is
 * cancelled and replaced, so only one without data can be stale), and the store queues a
 * follow-up GET behind it. Its answer was asked for before the restart and must not settle
 * the re-armed check: only a list from a request started after the reconnect may.
 */
let staleFirstLoad: Promise<unknown> | undefined;

function armOffer(): void {
  if (stopWatching) return;
  const stopRealtime = subscribeRealtime((frame) => {
    if (frame.type !== REALTIME_RECONNECT_FRAME.type) return;
    offerGeneration += 1;
    cancelRestorableRetry();
    const query = queryClient.getQueryCache().find({ queryKey: TERMINAL_SESSIONS_KEY, exact: true });
    staleFirstLoad =
      query && query.state.data === undefined && query.state.fetchStatus !== "idle" ? query.promise : undefined;
    setOfferState({ ...INITIAL_OFFER, awaitingFresh: true, restoring: offerState.restoring, generation: offerGeneration });
  });
  const stopCache = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    if (!matchQuery({ queryKey: TERMINAL_SESSIONS_KEY, exact: true }, event.query)) return;
    const live = event.query.state.data;
    if (!Array.isArray(live)) return;
    // `promise` is still the settling fetch's own while its `success` is dispatched.
    if (staleFirstLoad !== undefined) {
      const stale = event.query.promise === staleFirstLoad;
      staleFirstLoad = undefined;
      if (stale) return;
    }
    if (offerState.awaitingFresh) setOfferState({ awaitingFresh: false });
    // The store published this list to the grids before this event (its observer is notified
    // first), so releasing here lets them reconcile against a list that holds the restore.
    const awaiting = offerState.awaitingRestored;
    if (awaiting) {
      const ids = new Set(live.map((s: { id?: unknown }) => s?.id));
      const lists = awaiting.lists + 1;
      setOfferState({
        awaitingRestored:
          awaiting.ids.every((id) => ids.has(id)) || lists >= RESTORED_LIST_LIMIT ? null : { ...awaiting, lists },
      });
    }
    if (!offerState.checked) {
      checkFirstList(live);
      return;
    }
    // Sessions went live after the check: any offer (standing or still being asked for) is
    // stale, never show it again this page load.
    if (live.length > 0 && !offerState.dismissed) dismissOffer();
  });
  stopWatching = () => {
    stopRealtime();
    stopCache();
  };
  publishPending();
}

/** Test-only: what a page reload does — forget the check, the offer and the dismissal. */
export function __resetRestoreDialogForTests(): void {
  stopWatching?.();
  stopWatching = null;
  staleFirstLoad = undefined;
  cancelRestorableRetry();
  offerGeneration += 1;
  offerState = { ...INITIAL_OFFER, generation: offerGeneration };
  publishPending();
  for (const l of [...offerListeners]) l();
}

const BTN =
  "px-3 py-1.5 rounded-md border text-[13px] cursor-pointer focus-visible:outline-2 " +
  "focus-visible:outline-(--accent) focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50";

/**
 * One toast line for what did not fully come back: the skipped sessions, then the ones recreated
 * as a plain shell because their agent could not be resumed. Each is named by its label when the
 * snapshot still knows it, with why. Null when everything came back.
 */
function issuesLine(result: Partial<RestoreResult> | undefined, offered: SnapshotSession[]): string | null {
  const names = (issues: RestoreIssue[] | undefined) =>
    (issues ?? []).map(({ id, reason }) => {
      const saved = offered.find((s) => s.id === id);
      return `${saved ? sessionLabel(saved) : id} (${reason})`;
    });
  const parts: string[] = [];
  const skipped = names(result?.skipped);
  if (skipped.length) parts.push(`Not restored: ${skipped.join(", ")}`);
  const notResumed = names(result?.notes);
  if (notResumed.length) parts.push(`Restored without resuming: ${notResumed.join(", ")}`);
  return parts.length ? parts.join("; ") : null;
}

/**
 * Offers the sessions of the last run on a bare panel, once per page load: only when the first
 * session list this page loads is empty and the server's snapshot holds at least one session.
 * A list that turns empty later (the last terminal closed) never asks. A realtime reconnect
 * (the panel restarted under an open page) counts as a new page load: the first list fetched
 * after it is examined the same way. Every row starts checked;
 * Restore recreates the checked ones. Cancel, a successful Restore, or sessions going live while
 * it is open end the offer for the page load in every terminal view; only a page reload offers
 * it again.
 *
 * It only reads the session list's cache, never fetches it: the store every terminal view
 * subscribes to owns that request. Same modal shape as `CloseTaskDialog`: portalled, Escape
 * (capture phase) and a backdrop click cancel, Tab cycles inside.
 */
export function RestoreSessionsDialog() {
  const owner = useIsDialogOwner();
  const { data: live, isSuccess } = useQuery({ ...terminalSessionsQuery, enabled: false }, queryClient);
  const {
    checked: listChecked,
    offer,
    dismissed,
    awaitingFresh,
    restoring,
    generation,
  } = useSyncExternalStore(subscribeOffer, getOfferState, getOfferState);
  // Rows the user unticked, keyed by the arming they were unticked in: every row starts checked,
  // here, after a handover, and when a reconnect re-arms a new offer under a mounted view.
  const [selection, setSelection] = useState<{ generation: number; unchecked: ReadonlySet<string> }>(() => ({
    generation,
    unchecked: new Set(),
  }));
  const unchecked: ReadonlySet<string> = selection.generation === generation ? selection.unchecked : new Set();
  const bare = isSuccess && live.length === 0;

  useEffect(() => {
    if (owner) armOffer();
  }, [owner]);

  // The list the first owner finds already cached: no `success` event is coming for it, so the
  // armed watcher never sees it. Every later list reaches the watcher.
  useEffect(() => {
    if (owner && isSuccess && !listChecked && !awaitingFresh) checkFirstList(live);
  }, [owner, isSuccess, live, listChecked, awaitingFresh]);

  const open = owner && bare && !dismissed && offer !== null && offer.length > 0;
  if (!open) return null;

  const checked: ReadonlySet<string> = new Set(offer.filter((s) => !unchecked.has(s.id)).map((s) => s.id));

  const restore = async () => {
    const ids = offer.filter((s) => checked.has(s.id)).map((s) => s.id);
    // Read from the module, not the render: two clicks in one tick see the first one's mark.
    if (ids.length === 0 || offerState.restoring) return;
    setOfferState({ restoring: true });
    try {
      const result = await apiPost<RestoreResult>("/api/terminal/restore", { ids });
      const issues = issuesLine(result, offer);
      if (issues) alerts.warning(issues);
      // Held until a fetched list holds what came back, not until the refresh resolves: a failed
      // refresh leaves the pre-restore list, and pruning against it would lose their places.
      const skipped = new Set((result?.skipped ?? []).map((issue) => issue.id));
      const restored = Array.isArray(result?.sessions)
        ? result.sessions.map((s) => s.id)
        : ids.filter((id) => !skipped.has(id));
      // The server broadcasts while the POST runs, so a list fetched before it answered may
      // already hold every restored session: then there is nothing left to wait for, and arming
      // would hold the layout until another list succeeds if the refresh below fails.
      const cached = queryClient.getQueryData<unknown>(TERMINAL_SESSIONS_KEY);
      const listed = new Set(Array.isArray(cached) ? cached.map((s: { id?: unknown }) => s?.id) : []);
      if (restored.some((id) => !listed.has(id))) {
        setOfferState({ awaitingRestored: { ids: restored, lists: 0 } });
      }
      // The list first, then the dismissal: ending the offer lets the grids prune against the
      // latest list, which must already hold the restored sessions or their places are lost.
      await refreshSessions();
      dismissOffer();
    } catch (err) {
      alerts.error("Restoring sessions failed", { detail: statusMessage(err) });
    } finally {
      setOfferState({ restoring: false });
    }
  };

  const toggle = (id: string) =>
    setSelection((prev) => {
      const next = new Set(prev.generation === generation ? prev.unchecked : []);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return { generation, unchecked: next };
    });

  return (
    <RestoreDialogFrame
      sessions={offer}
      checked={checked}
      restoring={restoring}
      onToggle={toggle}
      onCancel={dismissOffer}
      onRestore={() => void restore()}
    />
  );
}

interface FrameProps {
  sessions: SnapshotSession[];
  checked: ReadonlySet<string>;
  /** A restore POST is in flight: Restore is disabled, and Cancel (which cannot stop it) reads Hide. */
  restoring: boolean;
  onToggle: (id: string) => void;
  onCancel: () => void;
  onRestore: () => void;
}

function RestoreDialogFrame({ sessions, checked, restoring, onToggle, onCancel, onRestore }: FrameProps) {
  const { colorFor } = useProjectColors();
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const onCancelRef = useRef(onCancel);
  useEffect(() => {
    onCancelRef.current = onCancel;
  });

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    // A disabled Restore (mounted while a restore is in flight) cannot take focus, which
    // would leave it outside the modal: Hide gets it instead.
    const restoreButton = restoreRef.current;
    (restoreButton && !restoreButton.disabled ? restoreButton : cancelRef.current)?.focus();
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
            ref={cancelRef}
            type="button"
            data-testid="restore-sessions-cancel"
            onClick={onCancel}
            className={`${BTN} border-(--border-default) bg-transparent text-(--text-secondary) hover:bg-(--bg-hover) hover:text-(--text-primary)`}
          >
            {restoring ? "Hide" : "Cancel"}
          </button>
          <button
            ref={restoreRef}
            type="button"
            data-testid="restore-sessions-restore"
            disabled={none || restoring}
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
