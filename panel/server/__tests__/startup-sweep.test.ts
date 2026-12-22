import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextFunction, Request, Response, Router } from "express";

/**
 * The identity-file sweep deletes every file in ~/.panel/terminals that does
 * not belong to a live session — and at boot no session is live, so it wipes
 * the lot. That is only safe once startup is past the point where it can
 * still fail: a failed `pnpm start` (missing bundle) must not take the
 * terminal names of an already-running panel with it.
 *
 * Everything with a side effect is mocked away — this exercises the ordering
 * inside startPanel(), not a real server. No port is bound, no watcher runs.
 */

// A function *declaration*, not a const: vi.mock factories are hoisted above
// every top-level binding, and only declarations are initialised early enough
// for a factory to close over them.
function pass(_req: Request, _res: Response, next: NextFunction): void {
  next();
}
function passRouter(): Router {
  return pass as unknown as Router;
}

vi.mock("../config.js", () => ({
  loadConfig: vi.fn(async () => {}),
  // Port 0 short-circuits findFreePort's probe on the first candidate.
  getConfig: vi.fn(() => ({
    port: 0,
    projectsDir: "/tmp/pavilio-startup-sweep-projects",
    tlsCert: undefined,
    tlsKey: undefined,
  })),
  // Nothing named a port here, so the auto-increment path applies — the same
  // one every case in this file has always taken.
  isPortExplicit: vi.fn(() => false),
}));

vi.mock("../lib/auth.js", () => ({
  authMiddleware: pass,
  loginHandler: pass,
  logoutHandler: pass,
  statusHandler: pass,
}));
vi.mock("../lib/mobile-auth.js", () => ({ loadAuthState: vi.fn(async () => {}) }));
vi.mock("../middleware/mobile-auth.js", () => ({ mobileAuthMiddleware: pass }));

vi.mock("../routes/auth-mobile.js", () => ({ default: passRouter() }));
vi.mock("../routes/mobile-access.js", () => ({ default: passRouter() }));
vi.mock("../routes/projects.js", () => ({ default: passRouter() }));
vi.mock("../routes/files.js", () => ({ default: passRouter() }));
vi.mock("../routes/git.js", () => ({ default: passRouter() }));
vi.mock("../routes/agents.js", () => ({ default: passRouter() }));
vi.mock("../routes/search.js", () => ({ default: passRouter() }));
vi.mock("../routes/images.js", () => ({ default: passRouter() }));
vi.mock("../routes/agent-settings.js", () => ({ default: passRouter() }));
vi.mock("../routes/terminal.js", () => ({ default: passRouter() }));
vi.mock("../routes/scripts.js", () => ({ default: passRouter() }));
vi.mock("../routes/auto-sync.js", () => ({ default: passRouter() }));
vi.mock("../routes/system.js", () => ({ default: passRouter() }));
vi.mock("../routes/archive.js", () => ({ default: passRouter() }));
vi.mock("../routes/time.js", () => ({ mountTimeRoutes: vi.fn() }));

vi.mock("../lib/file-index.js", () => ({ rebuildIndex: vi.fn() }));
vi.mock("../lib/autoSyncScheduler.js", () => ({ startScheduler: vi.fn() }));
vi.mock("../lib/autoSyncState.js", () => ({ isEnabled: vi.fn(() => false) }));
// The real lib/hostname.js runs against the mocked config above, so a test can
// set `machineId` there and see which name startPanel() hands to its writers.
vi.mock("../watcher.js", () => ({
  setupWebSocket: vi.fn(),
  setupFileWatcher: vi.fn(),
  getWss: vi.fn(),
}));
vi.mock("../lib/agent-registry.js", () => ({ pruneDeadAgents: vi.fn() }));
vi.mock("../lib/panel-listener.js", () => ({ registerPanelServer: vi.fn() }));
// The real one binds [::1] with `net`, which the http mock does not reach.
vi.mock("../lib/ipv6-loopback.js", () => ({ listenIpv6Loopback: vi.fn(async () => null) }));
vi.mock("../lib/os-users.js", () => ({ listOsUsers: vi.fn(() => []) }));

// Boot must not read or seed the real workspace's preferences: capture the call.
vi.mock("../lib/preferences-store.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/preferences-store.js")>()),
  loadPreferences: vi.fn(() => ({ version: 1 })),
}));
vi.mock("../lib/syncRole.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/syncRole.js")>()),
  readMirrorIdSync: vi.fn(() => undefined),
}));

vi.mock("../lib/terminal-identity.js", () => ({ sweepNames: vi.fn() }));
vi.mock("../lib/terminal-manager.js", () => ({ listSessions: vi.fn(() => []) }));
vi.mock("../lib/phonebox/instance.js", () => ({ startPanelPhoneBoxBridge: vi.fn() }));
vi.mock("../lib/session-snapshot.js", () => ({ setSnapshotPort: vi.fn() }));
vi.mock("../lib/push/pushState.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/push/pushState.js")>()),
  setPushStatePort: vi.fn(),
}));
vi.mock("../lib/push/instance.js", () => ({ startPanelPushScheduler: vi.fn() }));

// No real socket: the fake server swallows listen() so nothing binds a port.
// Partial mocks — express and node internals still need the rest of these.
vi.mock("http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("http")>()),
  createServer: vi.fn(() => {
    // What the OS hands a listen on port 0; any other port binds as asked.
    let bound = 0;
    return {
      // startPanel registers an `error` listener before listen() so a bind
      // failure becomes PortUnavailableError instead of an unhandled event; a
      // double without it is not a server this code can be started against.
      once: vi.fn(),
      listen: vi.fn((port: number, _host: string, cb?: () => void) => {
        bound = port === 0 ? 45123 : port;
        cb?.();
      }),
      address: vi.fn(() => ({ address: "127.0.0.1", family: "IPv4", port: bound })),
    };
  }),
}));
vi.mock("https", async (importOriginal) => ({
  ...(await importOriginal<typeof import("https")>()),
  createServer: vi.fn(),
}));

import { startPanel } from "../panel-server.js";
import { getConfig } from "../config.js";
import { mountTimeRoutes } from "../routes/time.js";
import { startScheduler } from "../lib/autoSyncScheduler.js";
import { isEnabled } from "../lib/autoSyncState.js";
import { sweepNames } from "../lib/terminal-identity.js";
import { listSessions } from "../lib/terminal-manager.js";
import { setSnapshotPort } from "../lib/session-snapshot.js";
import { setPushStatePort } from "../lib/push/pushState.js";
import { startPanelPhoneBoxBridge } from "../lib/phonebox/instance.js";
import { startPanelPushScheduler } from "../lib/push/instance.js";
import { loadPreferences } from "../lib/preferences-store.js";
import { readMirrorIdSync } from "../lib/syncRole.js";
import { LEGACY_PREFERENCES, preferencesPathFor } from "../lib/preferencesPath.js";
import { WORKSPACE_ROOT } from "../../panel.config.js";
import { join } from "node:path";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { registerPanelServer } from "../lib/panel-listener.js";

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("startPanel terminal identity sweep", () => {
  it("does not sweep terminal identity files when the frontend fails to mount", async () => {
    const boom = new Error("No built frontend at /nope — run `pnpm build` in panel/ first.");

    await expect(
      startPanel(() => {
        throw boom;
      }),
    ).rejects.toThrow(boom);

    expect(sweepNames).not.toHaveBeenCalled();
  });

  it("sweeps terminal identity files once the frontend has mounted", async () => {
    const mountOrder: string[] = [];
    vi.mocked(sweepNames).mockImplementation(() => {
      mountOrder.push("sweep");
    });

    await startPanel(() => {
      mountOrder.push("mount");
    });

    expect(sweepNames).toHaveBeenCalledTimes(1);
    // Same call, same argument: the live-session ids, empty at boot.
    expect(listSessions).toHaveBeenCalled();
    expect(sweepNames).toHaveBeenCalledWith([]);
    expect(mountOrder).toEqual(["mount", "sweep"]);
  });
});

describe("startPanel session snapshot and push state port", () => {
  it("keeps neither on disk for an ephemeral configured port", async () => {
    // Port 0 (see the config mock) is what findFreePort resolves here, and the
    // OS then binds a different ephemeral port every run: a snapshot keyed by
    // it would never be found by the next run, so there is none to write.
    await startPanel(() => {});
    expect(setSnapshotPort).toHaveBeenCalledTimes(1);
    expect(setSnapshotPort).toHaveBeenCalledWith(null);
    expect(vi.mocked(setPushStatePort).mock.calls).toEqual([[null]]);
  });

  it("follows the port findFreePort stepped to when the configured one is taken", async () => {
    // findFreePort is called from inside its own module, so a module mock
    // cannot reach it: hold the configured port with a real listener instead
    // and let the real probe step past it.
    const squatter = createNetServer();
    await new Promise<void>((resolve) => squatter.listen(0, "127.0.0.1", () => resolve()));
    const taken = (squatter.address() as AddressInfo).port;
    vi.mocked(getConfig).mockReturnValue({
      port: taken,
      projectsDir: "/tmp/pavilio-startup-sweep-projects",
      tlsCert: undefined,
      tlsKey: undefined,
    } as unknown as ReturnType<typeof getConfig>);

    try {
      await startPanel(() => {});
    } finally {
      await new Promise<void>((resolve) => squatter.close(() => resolve()));
    }

    const resolved = vi.mocked(registerPanelServer).mock.calls.at(-1)?.[1];
    expect(resolved).toBeGreaterThan(taken);
    expect(setSnapshotPort).toHaveBeenCalledTimes(1);
    expect(setSnapshotPort).toHaveBeenCalledWith(resolved);
    expect(vi.mocked(setPushStatePort).mock.calls).toEqual([[resolved]]);
  });
});

describe("startPanel push scheduler", () => {
  it("starts it with the port actually bound, not the configured one", async () => {
    vi.mocked(getConfig).mockReturnValue({
      port: 0,
      projectsDir: "/tmp/pavilio-startup-sweep-projects",
    } as unknown as ReturnType<typeof getConfig>);

    await startPanel(() => {});

    // 45123 is what the http mock binds for port 0.
    expect(vi.mocked(startPanelPushScheduler).mock.calls).toEqual([[45123]]);
  });
});

describe("startPanel PhoneBox bridge", () => {
  it("starts it", async () => {
    await startPanel(() => {});
    expect(startPanelPhoneBoxBridge).toHaveBeenCalledTimes(1);
  });
});

describe("startPanel machine identity", () => {
  it("keys time files and auto-sync commits by the configured machine id", async () => {
    // A machineId override differs from the OS hostname; every per-machine writer
    // must use the override, or the sync role reads this machine's own history
    // as another machine's.
    vi.mocked(getConfig).mockReturnValue({
      port: 0,
      projectsDir: "/tmp/pavilio-startup-sweep-projects",
      machineId: "Override Box",
      preferencesPath: "/tmp/.pavilio/preferences/override-box.json",
    } as unknown as ReturnType<typeof getConfig>);
    vi.mocked(isEnabled).mockReturnValue(true);

    await startPanel(() => {});

    expect(mountTimeRoutes).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ hostname: "override-box" }),
    );
    expect(startScheduler).toHaveBeenCalledWith(
      expect.objectContaining({
        hostname: "override-box",
        // no autoSync in the config: the defaults apply (design D11)
        intervalMinutes: 60,
        machinePaths: [".pavilio/preferences/override-box.json", ".pavilio/voices/"],
      }),
    );
  });
});

describe("startPanel preferences seeding", () => {
  const withOwnPath = (preferencesPath: string) =>
    vi.mocked(getConfig).mockReturnValue({
      port: 0,
      projectsDir: "/tmp/pavilio-startup-sweep-projects",
      machineId: "Override Box",
      preferencesPath,
    } as unknown as ReturnType<typeof getConfig>);

  it("seeds the own path from the mirror's file, then the legacy one", async () => {
    // A local preferencesPath override is still the own path the seed lands in.
    withOwnPath("/custom/prefs.json");
    vi.mocked(readMirrorIdSync).mockReturnValue("spock");

    await startPanel(() => {});

    expect(readMirrorIdSync).toHaveBeenCalledWith(WORKSPACE_ROOT);
    expect(loadPreferences).toHaveBeenCalledWith("/custom/prefs.json", {
      mirrorPath: preferencesPathFor(WORKSPACE_ROOT, "spock"),
      legacyPath: join(WORKSPACE_ROOT, LEGACY_PREFERENCES),
    });
  });

  it("the mirror machine seeds only from the legacy file", async () => {
    withOwnPath("/tmp/.pavilio/preferences/override-box.json");
    vi.mocked(readMirrorIdSync).mockReturnValue("override-box");

    await startPanel(() => {});

    expect(loadPreferences).toHaveBeenCalledWith("/tmp/.pavilio/preferences/override-box.json", {
      legacyPath: join(WORKSPACE_ROOT, LEGACY_PREFERENCES),
    });
  });
});
