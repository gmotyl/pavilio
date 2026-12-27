import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Both auth gates, in front of the real routes: the app `startPanel` assembles, on an ephemeral
 * port, asked with raw request targets that a URL-parsing client would tidy up first. Only what
 * would touch the machine is mocked; the home directory and the auth state are temporary.
 */
const { home, TOKEN } = await vi.hoisted(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pavilio-auth-gates-home-"));
  // `lib/auth.ts` reads the token when it is imported.
  const token = "panel-token-for-tests";
  Object.assign(process.env, { HOME: dir, PANEL_AUTH_STATE_DIR: dir, PANEL_TOKEN: token });
  return { home: dir, TOKEN: token };
});

vi.mock("../config.js", () => ({
  loadConfig: vi.fn(async () => {}),
  getConfig: () => ({ port: 0, projectsDir: join(home, "projects"), preferencesPath: join(home, "prefs.json") }),
  isPortExplicit: () => false,
}));
vi.mock("../lib/preferences-store.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/preferences-store.js")>()),
  loadPreferences: vi.fn(() => ({ version: 1 })),
  adoptProjectIdentity: vi.fn(),
}));
vi.mock("../lib/import-legacy-colors.js", () => ({ importLegacyColors: vi.fn() }));
vi.mock("../lib/file-index.js", () => ({ rebuildIndex: vi.fn(), getFileIndex: () => [] }));
vi.mock("../lib/autoSyncState.js", () => ({ isEnabled: () => false }));
vi.mock("../lib/activityLed/instance.js", () => ({ startPanelActivityLed: vi.fn() }));
vi.mock("../lib/agent-registry.js", () => ({ pruneDeadAgents: vi.fn() }));
vi.mock("../lib/ipv6-loopback.js", () => ({ listenIpv6Loopback: vi.fn(async () => null) }));
vi.mock("../lib/panel-listener.js", () => ({ registerPanelServer: vi.fn() }));
vi.mock("../watcher.js", () => ({ setupWebSocket: vi.fn(), setupFileWatcher: vi.fn(), getWss: vi.fn() }));

import { ensureToken } from "../lib/mobile-auth.js";
import { registerPanelServer } from "../lib/panel-listener.js";
import { mountStaticFrontend } from "../lib/static-frontend.js";
import { startPanel } from "../panel-server.js";
import { tailscaleServeHeaders } from "../test-kit.js";

const REMOTE = "panel.example.ts.net";
const SHELL = "<!doctype html><title>panel shell</title>";
const SUBSCRIPTION = JSON.stringify({
  endpoint: "https://push.example.com/send/abc",
  keys: { p256dh: "p256dh-key", auth: "auth-key" },
});
const bearer = { authorization: `Bearer ${TOKEN}` };
/** What a tailnet client that writes `Host: localhost` looks like once it reaches the panel. */
const forgedOverServe = { ...bearer, host: "localhost", ...tailscaleServeHeaders("localhost") };
/** A web page from elsewhere, open in this machine's own browser. */
const foreignPage = { ...bearer, host: "localhost", origin: "https://example.com" };

interface Answer {
  status: number;
  body: string;
  cookie: string;
}

const outbound = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in this suite"));
let server: Server;
/** The headers of a paired device that also holds the panel token. */
let authorized: Record<string, string>;

/** Send `target` as it stands in the request line. */
function send(method: string, target: string, headers: Record<string, string>, body = ""): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const { port } = server.address() as AddressInfo;
    const json = body ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } : {};
    const req = request(
      { host: "127.0.0.1", port, method, path: target, headers: { host: REMOTE, ...json, ...headers }, agent: false },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (text += chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: text,
            cookie: (res.headers["set-cookie"] ?? []).map((c) => c.split(";")[0]).join("; "),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  mkdirSync(join(home, "projects"));
  const dist = mkdtempSync(join(tmpdir(), "pavilio-auth-gates-dist-"));
  writeFileSync(join(dist, "index.html"), SHELL);
  await startPanel((app) => mountStaticFrontend(app, dist));
  server = vi.mocked(registerPanelServer).mock.calls[0][0] as Server;

  const login = await send("POST", "/api/auth/mobile-login", bearer, JSON.stringify({ token: await ensureToken() }));
  expect(login.status).toBe(200);
  authorized = { ...bearer, cookie: login.cookie };
  return () => rmSync(dist, { recursive: true, force: true });
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(home, { recursive: true, force: true });
});

/** Spellings of an API address that Express takes to a handler, with the handler's answer. */
const ROUTED: [method: string, target: string, status: number][] = [
  ["GET", "/api/push/key", 200],
  ["GET", "/API/push/key", 200],
  ["GET", "/Api/Push/Key", 200],
  ["GET", "/API/push/key/", 200],
  ["GET", "/API/push/key?x=1", 200],
  ["GET", `http://${REMOTE}/API/push/key`, 200],
  ["GET", "http://localhost/api/push/key", 200],
  ["POST", "/API/push/subscriptions", 204],
  ["GET", "/API/preferences.js", 200],
  // The relay's own answer to an empty request.
  ["POST", "/API/tts", 400],
  // The `#` makes Express parse the target as a URL, which turns the backslash into a slash.
  ["POST", "/API\\tts#", 400],
];
/** Spellings it does not. The API ones among them are gated all the same. */
const UNROUTED = ["/api", "/API", "/API/", "/API//push/key", "/API/push//key"];
const PAGES = ["//api/push/key", "//API/push/key", "/%61pi/push/key", "/api%2Fpush/key", "/./api/push/key"];

const bodyFor = (method: string, target: string) =>
  method === "GET" ? "" : target.includes("tts") ? "{}" : SUBSCRIPTION;

const GATES = [
  // Each caller passes the other gate, so only the named one can refuse it.
  { gate: "pairing gate", caller: () => bearer, error: "mobile pairing required" },
  { gate: "pairing gate against a forged Host", caller: () => forgedOverServe, error: "mobile pairing required" },
  { gate: "pairing gate against a foreign page", caller: () => foreignPage, error: "mobile pairing required" },
  { gate: "PANEL_TOKEN gate", caller: () => ({ host: "localhost" }), error: "Unauthorized" },
];

describe("API paths behind the auth gates", () => {
  it("knows which spellings reach a handler", async () => {
    for (const [method, target, status] of ROUTED) {
      const res = await send(method, target, authorized, bodyFor(method, target));
      expect(res.status, `${method} ${target}`).toBe(status);
      expect(res.body, target).not.toBe(SHELL);
    }
    for (const target of UNROUTED) expect((await send("GET", target, authorized)).status, target).toBe(404);
    for (const target of PAGES) {
      const { status, body } = await send("GET", target, authorized);
      expect(status === 404 || body === SHELL, target).toBe(true);
    }
  });

  describe.each(GATES)("the $gate", ({ caller, error }) => {
    it.each([...ROUTED.map(([method, target]) => [method, target]), ...UNROUTED.map((target) => ["GET", target])])("refuses %s %s", async (method, target) => {
      const { status, body } = await send(method, target, caller(), bodyFor(method, target));
      expect({ status, body }).toEqual({ status: 401, body: JSON.stringify({ error }) });
    });

    it("lets the page load, so it can ask for the pairing or the token", async () => {
      for (const target of ["/", "/project/alpha", "/apiary", "/API.json"]) {
        expect(await send("GET", target, caller()), target).toMatchObject({ status: 200, body: SHELL });
      }
    });
  });

  it("refuses a forged local Host that came through tailscale serve", async () => {
    for (const host of ["localhost", "localhost:3010", "127.0.0.1", "[::1]:3010"]) {
      const { status, body } = await send("GET", "/api/push/key", { ...forgedOverServe, host });
      expect({ status, body }, host).toEqual({ status: 401, body: JSON.stringify({ error: "mobile pairing required" }) });
    }
  });

  it("refuses a forged local Host from a foreign Origin", async () => {
    for (const origin of ["https://example.com", "http://localhost:5173", "null"]) {
      const { status, body } = await send("GET", "/api/push/key", { ...foreignPage, origin });
      expect({ status, body }, origin).toEqual({ status: 401, body: JSON.stringify({ error: "mobile pairing required" }) });
    }
  });

  it("serves a paired device that came through tailscale serve", async () => {
    for (const host of [REMOTE, "localhost"]) {
      const headers = { ...authorized, host, ...tailscaleServeHeaders(host) };
      expect((await send("GET", "/api/push/key", headers)).status, host).toBe(200);
    }
  });

  it("serves a direct local request without a cookie", async () => {
    const { port } = server.address() as AddressInfo;
    expect((await send("GET", "/api/push/key", { ...bearer, host: `127.0.0.1:${port}` })).status).toBe(200);
  });

  it("exempts the pairing exchange in its own spelling only", async () => {
    const wrong = JSON.stringify({ token: "wrong" });
    for (const caller of [bearer, forgedOverServe, foreignPage]) {
      expect((await send("POST", "/api/auth/mobile-login", caller, wrong)).body).toContain("invalid token");
      for (const target of ["/API/auth/mobile-login", "/api/auth/Mobile-Login", "/api/auth/mobile-login/"]) {
        expect((await send("POST", target, caller, wrong)).body, target).toContain("mobile pairing required");
      }
    }
  });

  // Startup asks the speech server for its voices when an address is set, and the shell that runs
  // the tests may have one.
  it("calls no server outside", () => {
    expect(outbound).not.toHaveBeenCalled();
  });

  it("keeps its state in the temporary home", () => {
    expect(existsSync(join(home, "mobile-auth-state.json"))).toBe(true);
  });
});
