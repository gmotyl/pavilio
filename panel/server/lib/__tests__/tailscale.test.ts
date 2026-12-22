import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { detectTailscale, disableServe, __testing } from "../tailscale";

vi.mock("node:child_process", () => ({
  exec: vi.fn(),
  execFile: vi.fn(),
}));
vi.mock("node:fs", async (orig) => ({
  ...(await orig<typeof import("node:fs")>()),
  existsSync: vi.fn(),
}));

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";

const execMock = vi.mocked(execFile);
const existsMock = vi.mocked(existsSync);

function mockExecOnce(stdout: string, stderr = "", err: Error | null = null) {
  execMock.mockImplementationOnce(((_cmd: string, _args: string[], cb: Function) => {
    cb(err, stdout, stderr);
  }) as never);
}

// `resolveBinary` reads `process.platform` at call time, so the platform is the
// one knob these tests turn. The suite runs on Linux, so every test that wants
// today's macOS candidate-path behaviour has to say so explicitly.
// Both module-level caches have to go between tests: the resolved binary and
// the per-port detection snapshot.
function resetCaches() {
  __testing.resetBinaryCache();
  __testing.resetSnapshotCache();
}

const realPlatform = process.platform;
function stubPlatform(platform: NodeJS.Platform) {
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
}
afterEach(() => {
  Object.defineProperty(process, "platform", { value: realPlatform, configurable: true });
});

describe("enableServe", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCaches();
    stubPlatform("darwin");
    existsMock.mockImplementation((p) => String(p).includes("Applications"));
  });

  it("runs tailscale serve with correct args and returns on state", async () => {
    mockExecOnce(""); // the serve command itself
    mockExecOnce(
      JSON.stringify({ BackendState: "Running", Self: { DNSName: "mac.foo.ts.net." } })
    );
    mockExecOnce(
      JSON.stringify({
        Web: { "mac.foo.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3010" } } } },
      })
    );
    const { enableServe } = await import("../tailscale");
    const res = await enableServe(3010);
    expect(res.state).toBe("on");
    expect(execMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("Tailscale"),
      ["serve", "--bg", "--https=443", "http://127.0.0.1:3010"],
      expect.any(Function)
    );
  });

  it("maps HTTPS-not-enabled stderr to hint", async () => {
    execMock.mockImplementationOnce(((_c: string, _a: string[], cb: Function) => {
      cb(new Error("exit 1"), "", "HTTPS is not enabled for this tailnet");
    }) as never);
    const { enableServe } = await import("../tailscale");
    const res = await enableServe(3010);
    expect(res).toMatchObject({ state: "error", hint: "https_not_enabled" });
  });
});

describe("disableServe", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCaches();
    stubPlatform("darwin");
    existsMock.mockImplementation((p) => String(p).includes("Applications"));
  });

  const HOST = "mac.foo.ts.net";
  const PANEL = { Proxy: "http://127.0.0.1:3010" };
  const OTHER = { Proxy: "http://127.0.0.1:8891" };

  /**
   * Stands in for the CLI by the command it is asked to run, not by call order.
   * `serve … off` commands succeed and switch the reported config to `after`,
   * unless `offError` makes them fail (all of them, or only the one naming its
   * `flag`). Returns the commands that change serve.
   */
  function mockCli(opts: {
    before: object;
    after?: object;
    offError?: { message: string; stderr: string; flag?: string };
    statusError?: { message: string; stderr: string };
    serveStatusError?: { message: string; stderr: string };
  }) {
    const changes: string[][] = [];
    let config = opts.before;
    execMock.mockImplementation(((_cmd: string, args: string[], cb: Function) => {
      const line = args.join(" ");
      if (line === "status --json") {
        if (opts.statusError) {
          cb(new Error(opts.statusError.message), "", opts.statusError.stderr);
        } else cb(null, JSON.stringify({ BackendState: "Running", Self: { DNSName: `${HOST}.` } }), "");
      } else if (line === "serve status --json") {
        if (opts.serveStatusError) {
          cb(new Error(opts.serveStatusError.message), "", opts.serveStatusError.stderr);
        } else cb(null, JSON.stringify(config), "");
      } else {
        changes.push(args);
        if (opts.offError && (!opts.offError.flag || args.includes(opts.offError.flag))) {
          cb(new Error(opts.offError.message), "", opts.offError.stderr);
        } else {
          config = opts.after ?? {};
          cb(null, "", "");
        }
      }
    }) as never);
    return changes;
  }

  afterEach(() => {
    execMock.mockReset();
  });

  it("turns off only the port that proxies to this panel", async () => {
    const changes = mockCli({
      before: {
        TCP: { "8443": { HTTPS: true } },
        Web: { [`${HOST}:8443`]: { Handlers: { "/": PANEL } } },
      },
    });
    expect(await disableServe(3010)).toEqual({ state: "off", selfHost: HOST });
    expect(changes).toEqual([["serve", "--https=8443", "off"]]);
  });

  it("leaves the other served ports alone", async () => {
    const other = { [`${HOST}:8443`]: { Handlers: { "/": OTHER } } };
    const changes = mockCli({
      before: {
        TCP: { "443": { HTTPS: true }, "8443": { HTTPS: true } },
        Web: { ...other, [`${HOST}:443`]: { Handlers: { "/": PANEL } } },
      },
      after: { TCP: { "8443": { HTTPS: true } }, Web: other },
    });
    expect((await disableServe(3010)).state).toBe("off");
    expect(changes).toEqual([["serve", "--https=443", "off"]]);
  });

  it("runs nothing when the panel is not served", async () => {
    const changes = mockCli({
      before: {
        TCP: { "443": { HTTPS: true } },
        Web: { [`${HOST}:443`]: { Handlers: { "/": OTHER } } },
      },
    });
    expect(await disableServe(3010)).toEqual({ state: "off", selfHost: HOST });
    expect(changes).toEqual([]);
  });

  it("reports the CLI error when turning off fails", async () => {
    const served = { Web: { [`${HOST}:443`]: { Handlers: { "/": PANEL } } } };
    mockCli({ before: served, offError: { message: "exit 1", stderr: "access denied\n" } });
    expect((await detectTailscale(3010)).state).toBe("on");
    expect(await disableServe(3010)).toEqual({ state: "error", error: "access denied" });

    // Inside the snapshot TTL: neither the retry nor the next poll may answer
    // from what was true before it.
    mockCli({ before: served });
    expect((await disableServe(3010)).state).toBe("off");
    expect((await detectTailscale(3010)).state).toBe("off");
  });

  it("does not answer from the old snapshot after a disable that failed part-way", async () => {
    // The second address is already gone by the time its turn comes, so the
    // disable fails although nothing serves the panel any more.
    const changes = mockCli({
      before: {
        TCP: { "443": { HTTPS: true }, "80": { HTTP: true } },
        Web: {
          [`${HOST}:443`]: { Handlers: { "/": PANEL } },
          [`${HOST}:80`]: { Handlers: { "/": PANEL } },
        },
      },
      after: {},
      offError: { message: "exit 1", stderr: "handler does not exist", flag: "--http=80" },
    });
    expect((await detectTailscale(3010)).state).toBe("on");
    expect(await disableServe(3010)).toEqual({ state: "error", error: "handler does not exist" });
    expect(changes).toHaveLength(2);
    expect((await detectTailscale(3010)).state).toBe("off");
  });

  it("reports an error instead of off when tailscale status fails", async () => {
    const changes = mockCli({
      before: { Web: { [`${HOST}:443`]: { Handlers: { "/": PANEL } } } },
      statusError: { message: "exit 1", stderr: "boom" },
    });
    expect(await disableServe(3010)).toEqual({
      state: "error",
      error: "tailscale status failed: exit 1",
    });
    expect(changes).toEqual([]);
  });

  it("turns off every port that proxies to this panel, each with its own scheme", async () => {
    const changes = mockCli({
      before: {
        TCP: { "443": { HTTPS: true }, "80": { HTTP: true } },
        Web: {
          [`${HOST}:443`]: { Handlers: { "/": PANEL } },
          [`${HOST}:80`]: { Handlers: { "/": PANEL } },
        },
      },
    });
    expect((await disableServe(3010)).state).toBe("off");
    expect(changes).toHaveLength(2);
    expect(changes).toContainEqual(["serve", "--https=443", "off"]);
    expect(changes).toContainEqual(["serve", "--http=80", "off"]);
  });

  it("removes only the panel's path when its port also serves other paths", async () => {
    const changes = mockCli({
      before: { Web: { [`${HOST}:443`]: { Handlers: { "/": PANEL, "/docs": OTHER } } } },
      after: { Web: { [`${HOST}:443`]: { Handlers: { "/docs": OTHER } } } },
    });
    expect((await disableServe(3010)).state).toBe("off");
    expect(changes).toEqual([["serve", "--https=443", "--set-path=/", "off"]]);
  });

  it("ignores a handler left under a name this host no longer has", async () => {
    const changes = mockCli({
      before: { Web: { "old-name.foo.ts.net:443": { Handlers: { "/": PANEL } } } },
    });
    expect((await detectTailscale(3010)).state).toBe("off");
    expect((await disableServe(3010)).state).toBe("off");
    expect(changes).toEqual([]);
  });

  it("reports an error instead of off when the serve config cannot be read", async () => {
    const changes = mockCli({
      before: {},
      serveStatusError: { message: "exit 1", stderr: "serve config unavailable" },
    });
    expect(await disableServe(3010)).toEqual({
      state: "error",
      error: "serve config unavailable",
    });
    expect(changes).toEqual([]);
  });
});

describe("detectTailscale", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCaches();
    stubPlatform("darwin");
  });

  it("returns not_installed when no tailscale binary found", async () => {
    existsMock.mockReturnValue(false);
    execMock.mockImplementationOnce(((_c: string, _a: string[], cb: Function) => {
      cb(new Error("not found"), "", "");
    }) as never);
    const res = await detectTailscale(3010);
    expect(res.state).toBe("not_installed");
  });

  it("returns not_logged_in when status reports NeedsLogin", async () => {
    existsMock.mockImplementation((p) => String(p).includes("Applications"));
    mockExecOnce(JSON.stringify({ BackendState: "NeedsLogin" }));
    const res = await detectTailscale(3010);
    expect(res.state).toBe("not_logged_in");
  });

  it("returns off when logged in but no serve config", async () => {
    existsMock.mockImplementation((p) => String(p).includes("Applications"));
    mockExecOnce(
      JSON.stringify({
        BackendState: "Running",
        Self: { DNSName: "mac.tail-abcd.ts.net." },
      })
    );
    mockExecOnce(JSON.stringify({}));
    const res = await detectTailscale(3010);
    expect(res).toMatchObject({ state: "off", selfHost: "mac.tail-abcd.ts.net" });
  });

  it("returns on when serve config points at our port", async () => {
    existsMock.mockImplementation((p) => String(p).includes("Applications"));
    mockExecOnce(
      JSON.stringify({
        BackendState: "Running",
        Self: { DNSName: "mac.tail-abcd.ts.net." },
      })
    );
    mockExecOnce(
      JSON.stringify({
        TCP: { "443": { HTTPS: true } },
        Web: { "mac.tail-abcd.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3010" } } } },
      })
    );
    const res = await detectTailscale(3010);
    expect(res).toMatchObject({
      state: "on",
      selfHost: "mac.tail-abcd.ts.net",
      url: "https://mac.tail-abcd.ts.net",
    });
  });
});

describe("detectTailscale daemon_down", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCaches();
    stubPlatform("darwin");
    existsMock.mockImplementation((p) => String(p).includes("Applications"));
  });

  // Rows: the CLI's two connect-failure phrasings, on the error or on stderr.
  // - stderr-only, mixed case on purpose: the match must be case-insensitive,
  //   and the CLI puts this wording on stderr while the error itself is only
  //   "exit 1".
  // - is-tailscaled-running alone: the CLI does not always print both
  //   connect-failure phrasings together, so this alternative has to be pinned
  //   on its own: no "failed to connect to local tailscaled" anywhere in the text.
  it.each<[string, string, string]>([
    ["the error message", "", "failed to connect to local tailscaled; is tailscaled running?"],
    ["stderr only (case-insensitive)", "Failed to connect to local Tailscaled", "exit 1"],
    ["the is-tailscaled-running phrasing alone", "cannot reach the backend; is tailscaled running?", "exit 1"],
  ])("flags a stopped daemon from %s with the daemon_down hint", async (_label, stderr, msg) => {
    mockExecOnce("", stderr, new Error(msg));
    const res = await detectTailscale(3010);
    expect(res).toMatchObject({ state: "error", hint: "daemon_down" });
  });

  it("carries the CLI text alongside the daemon_down sentence", async () => {
    // The CLI prints the same connect-failure wording when the daemon IS up but
    // its socket is not readable by this user (the `tailscale set --operator`
    // case). The friendly sentence is wrong there, so the CLI's own words are
    // the only evidence that tells the two situations apart — keep them.
    mockExecOnce(
      "",
      "failed to connect to local tailscaled; permission denied on /var/run/tailscale/tailscaled.sock",
      new Error("exit 1")
    );
    const res = await detectTailscale(3010);
    expect(res).toMatchObject({ state: "error", hint: "daemon_down" });
    const { error } = res as { error: string };
    expect(error).toMatch(
      /^tailscaled is not running on this host\. Start it, then try again\./
    );
    expect(error).toContain("permission denied on /var/run/tailscale/tailscaled.sock");
  });

  // `enableServe` logs every failure; a status failure that is not
  // `daemon_down` used to leave no server-side trace at all, which is the
  // one case where the CLI's own words are the only diagnostic there is.
  it.each<[string, string, string, { msg: string; stderr: string }]>([
    [
      "the underlying daemon failure",
      "failed to connect to local tailscaled",
      "exit 1",
      { msg: "exit 1", stderr: "failed to connect to local tailscaled" },
    ],
    [
      "an unrelated status failure too",
      "some unrelated stderr",
      "boom",
      { msg: "boom", stderr: "some unrelated stderr" },
    ],
  ])("logs %s", async (_label, stderr, msg, logged) => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    mockExecOnce("", stderr, new Error(msg));
    await detectTailscale(3010);
    expect(errorLog).toHaveBeenCalledWith("[tailscale] status failed", logged);
    errorLog.mockRestore();
  });

  it("leaves an unrelated status failure without a hint", async () => {
    mockExecOnce("", "", new Error("boom"));
    const res = await detectTailscale(3010);
    expect(res.state).toBe("error");
    expect(res).not.toHaveProperty("hint");
    expect((res as { error: string }).error).toContain("tailscale status failed: boom");
  });
});

describe("resolveBinary platform scoping", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCaches();
  });

  it("skips the macOS candidate paths on a non-darwin host", async () => {
    stubPlatform("linux");
    // Would resolve every candidate path if they were probed at all.
    existsMock.mockReturnValue(true);
    mockExecOnce("/usr/bin/tailscale\n"); // which tailscale
    mockExecOnce(JSON.stringify({ BackendState: "NeedsLogin" }));
    const res = await detectTailscale(3010);
    expect(res.state).toBe("not_logged_in");
    expect(existsMock).not.toHaveBeenCalled();
    expect(execMock).toHaveBeenNthCalledWith(1, "which", ["tailscale"], expect.any(Function));
  });

  it("still probes the macOS candidate paths on darwin", async () => {
    stubPlatform("darwin");
    existsMock.mockImplementation((p) => String(p).includes("Applications"));
    mockExecOnce(JSON.stringify({ BackendState: "NeedsLogin" }));
    const res = await detectTailscale(3010);
    expect(res.state).toBe("not_logged_in");
    expect(existsMock).toHaveBeenCalledWith("/Applications/Tailscale.app/Contents/MacOS/Tailscale");
    expect(execMock).toHaveBeenNthCalledWith(
      1,
      "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
      ["status", "--json"],
      expect.any(Function)
    );
  });

  it("resolves the binary from which on a Linux host", async () => {
    stubPlatform("linux");
    existsMock.mockReturnValue(false);
    mockExecOnce("/usr/bin/tailscale\n"); // which tailscale
    mockExecOnce(JSON.stringify({ BackendState: "NeedsLogin" }));
    mockExecOnce(JSON.stringify({ BackendState: "NeedsLogin" }));
    // Two different ports so a later per-port state cache cannot absorb the
    // second call — the point here is that `which` runs only once.
    expect((await detectTailscale(3010)).state).toBe("not_logged_in");
    expect((await detectTailscale(3011)).state).toBe("not_logged_in");
    expect(execMock).toHaveBeenCalledTimes(3);
    expect(execMock.mock.calls.filter((c) => c[0] === "which")).toHaveLength(1);
    expect(execMock).toHaveBeenNthCalledWith(
      2,
      "/usr/bin/tailscale",
      ["status", "--json"],
      expect.any(Function)
    );
  });
});

describe("detectTailscale TTL cache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCaches();
    stubPlatform("darwin");
    existsMock.mockImplementation((p) => String(p).includes("Applications"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // One full probe: `status --json` then `serve status --json`, no serve config.
  function mockOffProbe() {
    mockExecOnce(
      JSON.stringify({ BackendState: "Running", Self: { DNSName: "host.foo.ts.net." } })
    );
    mockExecOnce(JSON.stringify({}));
  }

  // The same probe with the panel served.
  function mockOnProbe() {
    mockExecOnce(
      JSON.stringify({ BackendState: "Running", Self: { DNSName: "host.foo.ts.net." } })
    );
    mockExecOnce(
      JSON.stringify({
        Web: { "host.foo.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3010" } } } },
      })
    );
  }

  it("runs the CLI once for repeated calls inside the TTL", async () => {
    mockOffProbe();
    const first = await detectTailscale(3010);
    const second = await detectTailscale(3010);
    expect(first).toMatchObject({ state: "off", selfHost: "host.foo.ts.net" });
    expect(second).toEqual(first);
    expect(execMock).toHaveBeenCalledTimes(2);
  });

  it("re-runs the CLI when fresh is requested", async () => {
    mockOffProbe();
    await detectTailscale(3010);
    mockOffProbe();
    expect((await detectTailscale(3010, { fresh: true })).state).toBe("off");
    expect(execMock).toHaveBeenCalledTimes(4);
  });

  it("re-runs the CLI after the TTL elapses", async () => {
    vi.useFakeTimers();
    mockOffProbe();
    await detectTailscale(3010);
    vi.advanceTimersByTime(2600);
    mockOffProbe();
    expect((await detectTailscale(3010)).state).toBe("off");
    expect(execMock).toHaveBeenCalledTimes(4);
  });

  it("does not reuse a snapshot across ports", async () => {
    mockOffProbe();
    await detectTailscale(3010);
    mockOffProbe();
    expect((await detectTailscale(3011)).state).toBe("off");
    expect(execMock).toHaveBeenCalledTimes(4);
  });

  it("invalidates the snapshot after enabling serve", async () => {
    mockOffProbe();
    expect((await detectTailscale(3010)).state).toBe("off");
    mockExecOnce(""); // the serve command itself
    mockExecOnce(
      JSON.stringify({ BackendState: "Running", Self: { DNSName: "host.foo.ts.net." } })
    );
    mockExecOnce(
      JSON.stringify({
        Web: { "host.foo.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3010" } } } },
      })
    );
    const { enableServe } = await import("../tailscale");
    // Would still report the stale `off` snapshot if enabling did not invalidate.
    expect(await enableServe(3010)).toMatchObject({ state: "on" });
  });

  it("invalidates the snapshot after disabling serve", async () => {
    // Prime an `on` snapshot first: without the invalidation, `disableServe`
    // would hand back that stale `on` right after turning serve off.
    mockOnProbe();
    expect((await detectTailscale(3010)).state).toBe("on");
    mockOnProbe(); // disabling looks up which port to turn off
    mockExecOnce(""); // serve --https=443 off
    mockOffProbe();
    expect(await disableServe(3010)).toMatchObject({ state: "off" });
  });

  it("caches a not_installed result for the TTL", async () => {
    stubPlatform("linux");
    existsMock.mockReturnValue(false);
    mockExecOnce("", "", new Error("not found")); // which tailscale
    expect((await detectTailscale(3010)).state).toBe("not_installed");
    expect((await detectTailscale(3010)).state).toBe("not_installed");
    expect(execMock).toHaveBeenCalledTimes(1);
  });
});
