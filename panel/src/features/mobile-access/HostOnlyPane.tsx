/** Shown by both access modals when the server refuses to manage access from this browser. */
export function HostOnlyPane() {
  return (
    <p className="p-8 text-sm text-(--text-secondary)">
      Access is managed on the computer that runs the panel. Open the panel there on localhost (port
      3010 by default) to change it.
    </p>
  );
}
