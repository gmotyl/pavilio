/**
 * Whether the restore offer may still bring back sessions of the last run, tab-wide.
 *
 * While it may, a session list that lacks a stored id says nothing about that id: a panel
 * restart hands every surface an empty list before the user can accept Restore, and the
 * restored sessions come back under the same ids. So the ordering model keeps the ids it
 * has (order, tiling, minimised set) until this turns false, then prunes against the
 * latest list. `RestoreSessionsDialog` owns the offer and is the only writer; this module
 * is a leaf so the ordering hook can read it without pulling in the dialog.
 */
let pending = false;
const listeners = new Set<() => void>();

export function isRestorePending(): boolean {
  return pending;
}

export function setRestorePending(next: boolean): void {
  if (next === pending) return;
  pending = next;
  for (const l of [...listeners]) l();
}

export function subscribeRestorePending(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
