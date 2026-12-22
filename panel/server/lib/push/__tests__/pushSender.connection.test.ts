import { execFileSync } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import https, { createServer, type Server } from "node:https";
import { connect, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import { generateVAPIDKeys } from "web-push";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const endpoint = vi.hoisted(() => ({ url: "" }));
vi.mock("../pushState", () => {
  const device = createECDH("prime256v1");
  device.generateKeys();
  const keys = { p256dh: device.getPublicKey("base64url"), auth: randomBytes(16).toString("base64url") };
  const vapid = generateVAPIDKeys();
  return {
    activeSubscriptions: () => [{ endpoint: endpoint.url, keys }],
    vapidKeys: () => vapid,
    removeSubscription: () => {},
  };
});

import { sendPush } from "../pushSender";

/** A push service on this machine, reached over real TLS with the real library. */
let server: Server;
let dir: string;
let answer: Parameters<typeof createServer>[1];
let sockets: TLSSocket[];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "panel-push-tls-"));
  const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  execFileSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-keyout", key, "-out", cert],
    { stdio: "ignore" },
  );
  server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => answer!(req, res));
  server.on("secureConnection", (socket) => sockets.push(socket));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  endpoint.url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/send/1`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  sockets = [];
  vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  // The deadline alone: the sockets and their idle timeout run on real time.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const payload = { title: "demo", body: "Terminal 1", tag: "s1", data: { sessionId: "s1", project: "demo" } };
const closed = (socket: Socket) =>
  socket.destroyed ? Promise.resolve() : new Promise<void>((resolve) => socket.once("close", () => resolve()));

describe("the connection of a send", () => {
  it.each<[string, NonNullable<typeof answer>]>([
    ["has not answered", () => {}],
    ["is in the middle of its answer", (_req, res) => void res.writeHead(201).write("some of it")],
  ])("is closed at the deadline when the push service %s", async (_label, respond) => {
    const asked = new Promise<void>((resolve) => {
      answer = (req, res) => {
        respond(req, res);
        resolve();
      };
    });
    const sending = sendPush(payload);
    await asked;
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(sockets[0].destroyed).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await sending;
    await closed(sockets[0]);
  });

  it("is closed once the push service has answered", async () => {
    answer = (_req, res) => void res.writeHead(201).end();
    await sendPush(payload);
    expect(sockets).toHaveLength(1);
    await closed(sockets[0]);
    expect(warn).not.toHaveBeenCalled();
  });
});

/** Older Node has no proxy support of its own, so there is nothing to keep. */
const nodeHasProxySupport = process.allowedNodeEnvironmentFlags.has("--use-env-proxy");

describe.skipIf(!nodeHasProxySupport)("the connection of a send through Node's own proxy setting", () => {
  const proxy = createHttpServer();
  const originalAgent = https.globalAgent;
  let asked: string[];
  let onConnect: (socket: Socket) => void;
  const tunnel = (socket: Socket) => {
    const { port } = server.address() as AddressInfo;
    const upstream = connect(port, "127.0.0.1", () => socket.write("HTTP/1.1 200 Connection established\r\n\r\n"));
    for (const [one, other] of [[socket, upstream], [upstream, socket]]) {
      one.on("error", () => {});
      one.on("close", () => other.destroy());
      one.pipe(other);
    }
  };

  beforeAll(async () => {
    proxy.on("connect", (req, socket: Socket) => {
      asked.push(req.url!);
      onConnect(socket);
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  });
  afterAll(() => new Promise((resolve) => proxy.close(resolve)));
  beforeEach(() => {
    asked = [];
    // What Node itself does at startup; the test below checks that it does.
    const proxyEnv = { HTTPS_PROXY: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}` };
    https.globalAgent = new https.Agent({ proxyEnv });
  });
  afterEach(() => {
    https.globalAgent = originalAgent;
  });

  it.each([
    ["NODE_USE_ENV_PROXY=1", { NODE_USE_ENV_PROXY: "1" }, "http://proxy.example.com:8080"],
    ["--use-env-proxy", { NODE_OPTIONS: "--use-env-proxy" }, "http://proxy.example.com:8080"],
    ["neither", {}, undefined],
  ])("Node keeps the setting on its global agent (%s)", (_label, env, expected) => {
    const script = "JSON.stringify({ proxy: require('node:https').globalAgent.options.proxyEnv?.HTTPS_PROXY })";
    const out = execFileSync(process.execPath, ["-p", script], {
      env: { HTTPS_PROXY: "http://proxy.example.com:8080", ...env },
      encoding: "utf8",
    });
    expect(JSON.parse(out)).toEqual({ proxy: expected });
  });

  it("goes through the proxy", async () => {
    onConnect = tunnel;
    answer = (_req, res) => void res.writeHead(201).end();
    await sendPush(payload);
    expect(asked).toEqual([new URL(endpoint.url).host]);
    expect(sockets).toHaveLength(1);
    await closed(sockets[0]);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each<[string, (socket: Socket, reached: () => void) => void]>([
    ["the proxy has not answered", (_socket, reached) => reached()],
    [
      "the push service has not answered the TLS handshake",
      (socket, reached) => {
        socket.once("data", reached); // the client's side of the handshake
        socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
      },
    ],
    [
      "the push service has not answered the request",
      (socket, reached) => {
        answer = () => reached();
        tunnel(socket);
      },
    ],
  ])("is closed at the deadline when %s", async (_label, stall) => {
    let toProxy!: Socket;
    const stalled = new Promise<void>((resolve) => {
      onConnect = (socket) => {
        toProxy = socket;
        socket.on("error", () => {});
        socket.on("end", () => socket.end());
        socket.resume();
        stall(socket, resolve);
      };
    });
    const sending = sendPush(payload);
    await stalled;
    await vi.advanceTimersByTimeAsync(14_999);
    expect(toProxy.readableEnded || toProxy.destroyed).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await sending;
    await closed(toProxy);
  });
});
