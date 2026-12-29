import { HostOnlyPane } from "../HostOnlyPane";
import { useMobileAccessStatus } from "../useMobileAccessStatus";
import { NotInstalledPane } from "./NotInstalledPane";
import { NotLoggedInPane } from "./NotLoggedInPane";
import { AccessPane } from "./AccessPane";
import { ErrorPane } from "./ErrorPane";

export function MobileAccessModal({ onClose }: { onClose: () => void }) {
  const { status, refused, refresh, enable, disable, rotate } = useMobileAccessStatus(true);

  const ts = status?.tailscale ?? null;
  // A payload without host info (older server, partial response) must still render.
  const platform = status?.host?.platform ?? "linux";
  const onOff =
    ts?.state === "off" || ts?.state === "on" ? ts : null;

  return (
    <div
      className="fixed inset-0 flex items-center justify-center z-50 backdrop-blur-sm"
      style={{ background: "rgba(10, 10, 12, 0.72)" }}
      onClick={onClose}
    >
      <div
        className="relative rounded-2xl w-[26rem] max-w-[92vw] max-h-[86vh] overflow-hidden"
        style={{
          background: "var(--bg-elevated)",
          color: "var(--text-primary)",
          border: "1px solid var(--border-default)",
          boxShadow:
            "0 24px 60px -20px rgba(0,0,0,0.7), 0 0 0 1px rgba(255,255,255,0.02)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          data-testid="mobile-access-modal-close"
          onClick={onClose}
          aria-label="Close"
          className="absolute top-2 left-2 text-[10px] w-5 h-5 rounded-full flex items-center justify-center transition-colors"
          style={{
            color: "var(--text-tertiary)",
            background: "transparent",
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.color = "var(--text-primary)";
            e.currentTarget.style.background = "var(--bg-hover)";
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.color = "var(--text-tertiary)";
            e.currentTarget.style.background = "transparent";
          }}
        >
          ✕
        </button>

        <div className="overflow-auto max-h-[86vh]">
          {refused && <HostOnlyPane />}
          {!status && !refused && (
            <div
              className="p-8 text-sm"
              style={{ color: "var(--text-tertiary)" }}
            >
              Loading…
            </div>
          )}
          {status && ts?.state === "not_installed" && (
            <NotInstalledPane
              platform={platform}
              onRefresh={refresh}
            />
          )}
          {status && ts?.state === "not_logged_in" && (
            <NotLoggedInPane
              platform={platform}
              onRefresh={refresh}
            />
          )}
          {onOff && (
            <AccessPane
              status={onOff}
              onEnable={enable}
              onDisable={disable}
              onRegenerate={rotate}
            />
          )}
          {ts?.state === "error" && (
            <ErrorPane error={ts.error} hint={ts.hint} platform={platform} />
          )}
        </div>
      </div>
    </div>
  );
}
