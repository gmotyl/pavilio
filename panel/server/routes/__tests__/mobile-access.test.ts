import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import { makeApp, tailscaleServeHeaders } from "../../test-kit";

vi.mock("../../lib/tailscale", () => ({
  detectTailscale: vi.fn(),
  enableServe: vi.fn(),
  disableServe: vi.fn(),
}));
vi.mock("../../lib/mobile-auth", () => ({
  rotateToken: vi.fn(),
  ensureToken: vi.fn(),
  getCurrentToken: vi.fn(),
}));
vi.mock("../../lib/lan", () => ({
  detectLanIp: vi.fn(),
  isWsl: vi.fn(() => false),
  getWslVmIp: vi.fn(() => null),
  getWslHostGatewayIp: vi.fn(() => null),
}));
vi.mock("../../lib/panel-listener", () => ({
  rebindPanel: vi.fn(),
  getCurrentBindHost: vi.fn(),
}));
vi.mock("../../lib/host-platform", () => ({
  detectHostPlatform: vi.fn(() => "linux"),
}));
vi.mock("../../config", () => ({
  getConfig: () => ({ port: 3010 }),
}));

import * as tailscale from "../../lib/tailscale";
import * as auth from "../../lib/mobile-auth";
import * as lan from "../../lib/lan";
import * as listener from "../../lib/panel-listener";
import * as hostPlatform from "../../lib/host-platform";
import mobileAccessRouter from "../mobile-access";

const tailscaleOn = {
  state: "on" as const,
  selfHost: "mac.foo.ts.net",
  url: "https://mac.foo.ts.net",
};

describe("GET /api/mobile-access/status", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns { tailscale, lan } envelope with tailscale qrUrl when on", async () => {
    vi.mocked(tailscale.detectTailscale).mockResolvedValue(tailscaleOn);
    vi.mocked(auth.getCurrentToken).mockReturnValue("T0KEN");
    vi.mocked(lan.detectLanIp).mockReturnValue("192.168.1.42");
    vi.mocked(listener.getCurrentBindHost).mockReturnValue("127.0.0.1");

    const res = await request(makeApp(mobileAccessRouter, "/api/mobile-access")).get("/api/mobile-access/status");

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      tailscale: {
        state: "on",
        url: "https://mac.foo.ts.net",
        qrUrl: "https://mac.foo.ts.net/#mt=T0KEN",
      },
      lan: {
        state: "off",
        lanIp: "192.168.1.42",
      },
    });
  });

  it("reports lan.state='on' when bind host is 0.0.0.0 and LAN IP detected", async () => {
    vi.mocked(tailscale.detectTailscale).mockResolvedValue({ state: "off", selfHost: "x" });
    vi.mocked(auth.getCurrentToken).mockReturnValue("T0KEN");
    vi.mocked(lan.detectLanIp).mockReturnValue("192.168.1.42");
    vi.mocked(listener.getCurrentBindHost).mockReturnValue("0.0.0.0");

    const res = await request(makeApp(mobileAccessRouter, "/api/mobile-access")).get("/api/mobile-access/status");

    expect(res.body.lan).toEqual({
      state: "on",
      lanIp: "192.168.1.42",
      url: "http://192.168.1.42:3010",
      qrUrl: "http://192.168.1.42:3010/#mt=T0KEN",
    });
  });

  it("reports lan.lanIp=null when no LAN interface detected", async () => {
    vi.mocked(tailscale.detectTailscale).mockResolvedValue({ state: "off", selfHost: "x" });
    vi.mocked(auth.getCurrentToken).mockReturnValue("T0KEN");
    vi.mocked(lan.detectLanIp).mockReturnValue(null);
    vi.mocked(listener.getCurrentBindHost).mockReturnValue("127.0.0.1");

    const res = await request(makeApp(mobileAccessRouter, "/api/mobile-access")).get("/api/mobile-access/status");

    expect(res.body.lan).toEqual({ state: "off", lanIp: null });
  });

  it("status reports the host platform", async () => {
    vi.mocked(tailscale.detectTailscale).mockResolvedValue(tailscaleOn);
    vi.mocked(auth.getCurrentToken).mockReturnValue("T0KEN");
    vi.mocked(lan.detectLanIp).mockReturnValue(null);
    vi.mocked(listener.getCurrentBindHost).mockReturnValue("127.0.0.1");
    vi.mocked(lan.isWsl).mockReturnValueOnce(true);
    vi.mocked(lan.getWslVmIp).mockReturnValueOnce("172.26.5.42");
    vi.mocked(hostPlatform.detectHostPlatform).mockReturnValueOnce("wsl");

    const res = await request(makeApp(mobileAccessRouter, "/api/mobile-access")).get("/api/mobile-access/status");

    expect(res.status).toBe(200);
    expect(res.body.host).toEqual({
      wsl: true,
      wslVmIp: "172.26.5.42",
      platform: "wsl",
    });
  });

  it("detects the host platform without pinning it", async () => {
    vi.mocked(tailscale.detectTailscale).mockResolvedValue(tailscaleOn);
    vi.mocked(auth.getCurrentToken).mockReturnValue(null);
    vi.mocked(lan.detectLanIp).mockReturnValue(null);
    vi.mocked(listener.getCurrentBindHost).mockReturnValue("127.0.0.1");

    const res = await request(makeApp(mobileAccessRouter, "/api/mobile-access")).get("/api/mobile-access/status");

    // The mock ignores its arguments, so a route that pinned the platform
    // itself — detectHostPlatform("win32", () => false) — would still produce a
    // correct-looking response. Pin the call shape instead, the same rigor this
    // file already applies to detectTailscale: reading the host is the module's
    // job, not the route's.
    expect(res.status).toBe(200);
    expect(hostPlatform.detectHostPlatform).toHaveBeenCalledWith();
  });

  it("status?fresh=1 forces a fresh detection", async () => {
    vi.mocked(tailscale.detectTailscale).mockResolvedValue({ state: "off", selfHost: "x" });
    vi.mocked(auth.getCurrentToken).mockReturnValue(null);
    vi.mocked(lan.detectLanIp).mockReturnValue(null);
    vi.mocked(listener.getCurrentBindHost).mockReturnValue("127.0.0.1");

    const res = await request(makeApp(mobileAccessRouter, "/api/mobile-access")).get("/api/mobile-access/status?fresh=1");

    expect(res.status).toBe(200);
    expect(tailscale.detectTailscale).toHaveBeenCalledWith(3010, { fresh: true });
  });

  it("status without fresh uses the cached detection path", async () => {
    vi.mocked(tailscale.detectTailscale).mockResolvedValue({ state: "off", selfHost: "x" });
    vi.mocked(auth.getCurrentToken).mockReturnValue(null);
    vi.mocked(lan.detectLanIp).mockReturnValue(null);
    vi.mocked(listener.getCurrentBindHost).mockReturnValue("127.0.0.1");

    const res = await request(makeApp(mobileAccessRouter, "/api/mobile-access")).get("/api/mobile-access/status");

    expect(res.status).toBe(200);
    expect(tailscale.detectTailscale).toHaveBeenCalledWith(3010);
  });
});

describe("POST /api/mobile-access/enable", () => {
  beforeEach(() => vi.clearAllMocks());

  it("ensures a token, runs enableServe, returns { tailscale, lan }", async () => {
    vi.mocked(auth.ensureToken).mockResolvedValue("EXISTING");
    vi.mocked(tailscale.enableServe).mockResolvedValue(tailscaleOn);
    vi.mocked(auth.getCurrentToken).mockReturnValue("EXISTING");
    vi.mocked(lan.detectLanIp).mockReturnValue(null);
    vi.mocked(listener.getCurrentBindHost).mockReturnValue("127.0.0.1");

    const res = await request(makeApp(mobileAccessRouter, "/api/mobile-access")).post("/api/mobile-access/enable");

    expect(res.status).toBe(200);
    expect(auth.ensureToken).toHaveBeenCalled();
    expect(auth.rotateToken).not.toHaveBeenCalled();
    expect(tailscale.enableServe).toHaveBeenCalled();
    expect(res.body.tailscale.qrUrl).toBe("https://mac.foo.ts.net/#mt=EXISTING");
    expect(res.body.lan).toEqual({ state: "off", lanIp: null });
  });
});

describe("POST /api/mobile-access/disable", () => {
  beforeEach(() => vi.clearAllMocks());

  it("runs disableServe; preserves token; returns envelope", async () => {
    vi.mocked(tailscale.disableServe).mockResolvedValue({ state: "off", selfHost: "x" });
    vi.mocked(auth.getCurrentToken).mockReturnValue("STILL_HERE");
    vi.mocked(lan.detectLanIp).mockReturnValue(null);
    vi.mocked(listener.getCurrentBindHost).mockReturnValue("127.0.0.1");

    const res = await request(makeApp(mobileAccessRouter, "/api/mobile-access")).post("/api/mobile-access/disable");

    expect(res.status).toBe(200);
    expect(tailscale.disableServe).toHaveBeenCalled();
    expect(auth.rotateToken).not.toHaveBeenCalled();
    expect(auth.ensureToken).not.toHaveBeenCalled();
    expect(res.body.tailscale.state).toBe("off");
  });
});

describe("host platform on the mutating routes", () => {
  beforeEach(() => vi.clearAllMocks());

  it("enable and disable responses carry the host platform", async () => {
    vi.mocked(auth.ensureToken).mockResolvedValue("T");
    vi.mocked(tailscale.enableServe).mockResolvedValue(tailscaleOn);
    vi.mocked(tailscale.disableServe).mockResolvedValue({ state: "off", selfHost: "x" });
    vi.mocked(auth.getCurrentToken).mockReturnValue("T");
    vi.mocked(lan.detectLanIp).mockReturnValue(null);
    vi.mocked(listener.getCurrentBindHost).mockReturnValue("127.0.0.1");
    vi.mocked(hostPlatform.detectHostPlatform)
      .mockReturnValueOnce("darwin")
      .mockReturnValueOnce("darwin");

    const app = makeApp(mobileAccessRouter, "/api/mobile-access");
    const enabled = await request(app).post("/api/mobile-access/enable");
    const disabled = await request(app).post("/api/mobile-access/disable");

    expect(enabled.body.host.platform).toBe("darwin");
    expect(disabled.body.host.platform).toBe("darwin");
  });
});

describe("POST /api/mobile-access/rotate", () => {
  beforeEach(() => vi.clearAllMocks());

  it("rotates token and reports both channels with fresh qrUrl", async () => {
    vi.mocked(auth.rotateToken).mockResolvedValue("FRESH");
    vi.mocked(tailscale.detectTailscale).mockResolvedValue(tailscaleOn);
    vi.mocked(auth.getCurrentToken).mockReturnValue("FRESH");
    vi.mocked(lan.detectLanIp).mockReturnValue("192.168.1.42");
    vi.mocked(listener.getCurrentBindHost).mockReturnValue("0.0.0.0");

    const res = await request(makeApp(mobileAccessRouter, "/api/mobile-access")).post("/api/mobile-access/rotate");

    expect(res.status).toBe(200);
    expect(auth.rotateToken).toHaveBeenCalled();
    expect(tailscale.enableServe).not.toHaveBeenCalled();
    expect(tailscale.disableServe).not.toHaveBeenCalled();
    expect(res.body.tailscale.qrUrl).toBe("https://mac.foo.ts.net/#mt=FRESH");
    expect(res.body.lan.qrUrl).toBe("http://192.168.1.42:3010/#mt=FRESH");
  });
});

describe("POST /api/mobile-access/lan/enable", () => {
  beforeEach(() => vi.clearAllMocks());

  it("rebinds to 0.0.0.0, ensures token, returns lan.state=on", async () => {
    vi.mocked(lan.detectLanIp).mockReturnValue("192.168.1.42");
    vi.mocked(auth.ensureToken).mockResolvedValue("T");
    vi.mocked(listener.rebindPanel).mockResolvedValue();
    vi.mocked(listener.getCurrentBindHost).mockReturnValue("0.0.0.0");
    vi.mocked(auth.getCurrentToken).mockReturnValue("T");
    vi.mocked(tailscale.detectTailscale).mockResolvedValue({ state: "off", selfHost: "x" });

    const res = await request(makeApp(mobileAccessRouter, "/api/mobile-access")).post("/api/mobile-access/lan/enable");

    expect(res.status).toBe(200);
    expect(auth.ensureToken).toHaveBeenCalled();
    expect(listener.rebindPanel).toHaveBeenCalledWith("0.0.0.0");
    expect(res.body.lan).toEqual({
      state: "on",
      lanIp: "192.168.1.42",
      url: "http://192.168.1.42:3010",
      qrUrl: "http://192.168.1.42:3010/#mt=T",
    });
  });

  it("does not rebind when no LAN interface; returns lan.lanIp=null", async () => {
    vi.mocked(lan.detectLanIp).mockReturnValue(null);
    vi.mocked(tailscale.detectTailscale).mockResolvedValue({ state: "off", selfHost: "x" });
    vi.mocked(auth.getCurrentToken).mockReturnValue(null);

    const res = await request(makeApp(mobileAccessRouter, "/api/mobile-access")).post("/api/mobile-access/lan/enable");

    expect(res.status).toBe(200);
    expect(listener.rebindPanel).not.toHaveBeenCalled();
    expect(res.body.lan).toEqual({ state: "off", lanIp: null });
  });

  it("surfaces rebind failure as 500 with lan.state=off", async () => {
    vi.mocked(lan.detectLanIp).mockReturnValue("192.168.1.42");
    vi.mocked(auth.ensureToken).mockResolvedValue("T");
    vi.mocked(listener.rebindPanel).mockRejectedValue(new Error("Rebind to 0.0.0.0 failed: EADDRINUSE"));
    vi.mocked(tailscale.detectTailscale).mockResolvedValue({ state: "off", selfHost: "x" });
    vi.mocked(auth.getCurrentToken).mockReturnValue("T");

    const res = await request(makeApp(mobileAccessRouter, "/api/mobile-access")).post("/api/mobile-access/lan/enable");

    expect(res.status).toBe(500);
    expect(res.body.lan.state).toBe("off");
    expect(res.body.error).toMatch(/EADDRINUSE/);
  });
});

describe("POST /api/mobile-access/lan/disable", () => {
  beforeEach(() => vi.clearAllMocks());

  it("rebinds to 127.0.0.1 and returns lan.state=off", async () => {
    vi.mocked(listener.rebindPanel).mockResolvedValue();
    vi.mocked(listener.getCurrentBindHost).mockReturnValue("127.0.0.1");
    vi.mocked(lan.detectLanIp).mockReturnValue("192.168.1.42");
    vi.mocked(tailscale.detectTailscale).mockResolvedValue({ state: "off", selfHost: "x" });
    vi.mocked(auth.getCurrentToken).mockReturnValue("T");

    const res = await request(makeApp(mobileAccessRouter, "/api/mobile-access")).post("/api/mobile-access/lan/disable");

    expect(res.status).toBe(200);
    expect(listener.rebindPanel).toHaveBeenCalledWith("127.0.0.1");
    expect(res.body.lan).toEqual({ state: "off", lanIp: "192.168.1.42" });
  });
});

describe("cached detection on the non-status routes", () => {
  beforeEach(() => vi.clearAllMocks());

  it("rotate and the LAN routes use the cached detection path", async () => {
    // Only `/status?fresh=1` may force a probe. These three answer right after
    // an action the panel itself performed, so the TTL snapshot is current —
    // flipping any of them to `buildResponse(port, true)` would spend a CLI
    // pair per request and passed every other test in this file.
    vi.mocked(tailscale.detectTailscale).mockResolvedValue({ state: "off", selfHost: "x" });
    vi.mocked(auth.rotateToken).mockResolvedValue("FRESH");
    vi.mocked(auth.ensureToken).mockResolvedValue("T");
    vi.mocked(auth.getCurrentToken).mockReturnValue("T");
    vi.mocked(lan.detectLanIp).mockReturnValue("192.168.1.42");
    vi.mocked(listener.rebindPanel).mockResolvedValue();
    vi.mocked(listener.getCurrentBindHost).mockReturnValue("0.0.0.0");

    const app = makeApp(mobileAccessRouter, "/api/mobile-access");
    for (const path of [
      "/api/mobile-access/rotate",
      "/api/mobile-access/lan/enable",
      "/api/mobile-access/lan/disable",
    ]) {
      vi.mocked(tailscale.detectTailscale).mockClear();
      const res = await request(app).post(path);
      expect(res.status, path).toBe(200);
      // Exactly one detection, and without the `fresh` option.
      expect(vi.mocked(tailscale.detectTailscale).mock.calls, path).toEqual([[3010]]);
    }
  });
});

describe("trusted local guard", () => {
  /** Every admin endpoint, with the mocks that stand for what it does or reveals. */
  const ENDPOINTS = [
    { method: "get", path: "/status", actions: [tailscale.detectTailscale, auth.getCurrentToken] },
    { method: "post", path: "/enable", actions: [auth.ensureToken, tailscale.enableServe] },
    { method: "post", path: "/disable", actions: [tailscale.disableServe] },
    { method: "post", path: "/rotate", actions: [auth.rotateToken] },
    { method: "post", path: "/lan/enable", actions: [auth.ensureToken, listener.rebindPanel] },
    { method: "post", path: "/lan/disable", actions: [listener.rebindPanel] },
  ] as const;

  beforeEach(() => {
    vi.clearAllMocks();
    // Every action would succeed, so only the guard can refuse a request.
    vi.mocked(tailscale.detectTailscale).mockResolvedValue({ state: "off", selfHost: "x" });
    vi.mocked(tailscale.enableServe).mockResolvedValue({ state: "off", selfHost: "x" });
    vi.mocked(tailscale.disableServe).mockResolvedValue({ state: "off", selfHost: "x" });
    vi.mocked(auth.rotateToken).mockResolvedValue("FRESH");
    vi.mocked(auth.ensureToken).mockResolvedValue("T0KEN");
    vi.mocked(auth.getCurrentToken).mockReturnValue("T0KEN");
    vi.mocked(lan.detectLanIp).mockReturnValue("192.168.1.42");
    vi.mocked(lan.getWslHostGatewayIp).mockReturnValue(null);
    vi.mocked(listener.rebindPanel).mockResolvedValue();
    vi.mocked(listener.getCurrentBindHost).mockReturnValue("127.0.0.1");
  });

  /** A real request to the router; `peer` replaces only the address of the socket. */
  function getStatus(peer?: string) {
    const app = express();
    app.use((req, _res, next) => {
      if (peer) Object.defineProperty(req.socket, "remoteAddress", { value: peer });
      next();
    });
    app.use("/api/mobile-access", mobileAccessRouter);
    return request(app).get("/api/mobile-access/status");
  }

  it("serves a trusted local request", async () => {
    const res = await getStatus();
    expect(res.status).toBe(200);
    expect(res.body.lan).toEqual({ state: "off", lanIp: "192.168.1.42" });
  });

  // Proves that ENDPOINTS names the right mocks, so the refusal test below cannot pass on a wrong one.
  it.each(ENDPOINTS)("runs $method $path for a trusted local request", async ({ method, path, actions }) => {
    const res = await request(makeApp(mobileAccessRouter, "/api/mobile-access"))[method](`/api/mobile-access${path}`);
    expect(res.status).toBe(200);
    for (const action of actions) expect(action).toHaveBeenCalled();
  });

  it("rejects non-loopback remoteAddress with 403", async () => {
    const res = await getStatus("192.168.1.5");
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "loopback only" });
  });

  it("accepts 127.0.0.1", async () => {
    expect((await getStatus("127.0.0.1")).status).toBe(200);
  });

  it("accepts ::ffff:127.0.0.1 (IPv4-mapped IPv6 loopback)", async () => {
    expect((await getStatus("::ffff:127.0.0.1")).status).toBe(200);
  });

  it("refuses the WSL host gateway address", async () => {
    // Reported on purpose: LAN devices behind the Windows port forwarding share this address.
    vi.mocked(lan.getWslHostGatewayIp).mockReturnValue("172.26.0.1");
    const res = await getStatus("172.26.0.1");
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "loopback only" });
  });

  it("still rejects non-gateway WSL VM addresses", async () => {
    vi.mocked(lan.getWslHostGatewayIp).mockReturnValue("172.26.0.1");
    expect((await getStatus("172.26.5.42")).status).toBe(403);
  });

  it("refuses a proxied request to every endpoint, even with a paired session", async () => {
    // The real module: the cookie has to be one that the pairing gate accepts.
    const realAuth = await vi.importActual<typeof import("../../lib/mobile-auth")>("../../lib/mobile-auth");
    const stateDir = mkdtempSync(join(tmpdir(), "pavilio-mobile-access-"));
    vi.stubEnv("PANEL_AUTH_STATE_DIR", stateDir);
    try {
      await realAuth.loadAuthState();
      const paired: boolean[] = [];
      const app = express();
      app.post("/pair", (req, res) => {
        realAuth.issueSessionCookie(req, res);
        res.end();
      });
      app.use((req, _res, next) => {
        paired.push(realAuth.verifySessionCookie(req));
        next();
      });
      app.use("/api/mobile-access", mobileAccessRouter);
      const cookie = (await request(app).post("/pair")).headers["set-cookie"][0].split(";")[0];

      // `tailscale serve` passes the client's Host on, so a forged one arrives too.
      for (const host of ["panel.example.ts.net", "localhost"]) {
        for (const { method, path, actions } of ENDPOINTS) {
          const res = await request(app)
            [method](`/api/mobile-access${path}`)
            .set({ ...tailscaleServeHeaders(host), Host: host, Cookie: cookie });
          expect(res.status, `${path} on ${host}`).toBe(403);
          expect(res.body, `${path} on ${host}`).toEqual({ error: "loopback only" });
          for (const action of actions) expect(action, `${path} on ${host}`).not.toHaveBeenCalled();
        }
      }
      expect(paired).toEqual(Array(2 * ENDPOINTS.length).fill(true));
    } finally {
      vi.unstubAllEnvs();
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it("refuses a foreign page and does not rebind the panel", async () => {
    const res = await request(makeApp(mobileAccessRouter, "/api/mobile-access"))
      .post("/api/mobile-access/lan/enable")
      .set({ Host: "localhost:3010", Origin: "https://example.com" });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "loopback only" });
    expect(listener.rebindPanel).not.toHaveBeenCalled();
  });
});
