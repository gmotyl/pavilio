import { execFileSync } from "node:child_process";
import { createECDH, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import https, { createServer, type Server } from "node:https";
import { connect, type AddressInfo, type Socket } from "node:net";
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

/**
 * A self-signed certificate made in memory: no `openssl` to install and no key on disk. Node can
 * sign but not issue one, so this writes the few DER fields itself. It names nobody, which is
 * enough here because the tests turn verification off.
 */
function selfSigned() {
  const der = (tag: number, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    // Long form from 128 bytes on; nothing here reaches 256.
    return Buffer.concat([Buffer.from(body.length < 128 ? [tag, body.length] : [tag, 0x81, body.length]), body]);
  };
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const algorithm = der(0x30, der(0x06, Buffer.from([0x2b, 0x65, 0x70]))); // Ed25519, 1.3.101.112
  const nobody = der(0x30);
  const validity = der(0x30, ...["200101000000Z", "491231235959Z"].map((time) => der(0x17, Buffer.from(time))));
  const spki = publicKey.export({ type: "spki", format: "der" });
  const unsigned = der(0x30, der(0x02, Buffer.from([1])), algorithm, nobody, validity, nobody, spki);
  const signature = der(0x03, Buffer.from([0]), sign(null, unsigned, privateKey));
  const cert = der(0x30, unsigned, algorithm, signature).toString("base64");
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }),
    cert: `-----BEGIN CERTIFICATE-----\n${cert}\n-----END CERTIFICATE-----\n`,
  };
}

/**
 * Every connection the local servers hold. A failed test leaves its own open, and `close()` waits
 * for them; a server does not list a connection in its TLS handshake or handed over by CONNECT.
 */
const open = new Set<Socket>();
const track = (socket: Socket) => {
  open.add(socket);
  socket.once("close", () => open.delete(socket));
};

/** A push service on this machine, reached over real TLS with the real library. */
let server: Server | undefined;
let answer: Parameters<typeof createServer>[1];
let sockets: TLSSocket[];

beforeAll(async () => {
  const started = createServer(selfSigned(), (req, res) => answer!(req, res));
  server = started;
  started.on("connection", track);
  started.on("secureConnection", (socket) => {
    track(socket);
    sockets.push(socket);
  });
  await new Promise<void>((resolve) => started.listen(0, "127.0.0.1", resolve));
  endpoint.url = `https://127.0.0.1:${(started.address() as AddressInfo).port}/send/1`;
});
afterAll(async () => {
  if (!server) return; // the setup failed first, and its error is the one to show
  await new Promise((resolve) => server!.close(resolve));
});

const originalAgent = https.globalAgent;
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  sockets = [];
  // Without the proxy this process may have been started with: these tests stay on this machine.
  https.globalAgent = new https.Agent();
  vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  // The deadline alone: the sockets and their idle timeout run on real time.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(async () => {
  for (const socket of open) socket.destroy();
  // A send that a failed test left behind ends here, not during the next test.
  await vi.runOnlyPendingTimersAsync();
  https.globalAgent = originalAgent;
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
  let asked: string[];
  let onConnect: (socket: Socket) => void;
  const tunnel = (socket: Socket) => {
    const upstream = connect(Number(new URL(endpoint.url).port), "127.0.0.1", () => socket.write("HTTP/1.1 200 Connection established\r\n\r\n"));
    track(upstream);
    for (const [one, other] of [[socket, upstream], [upstream, socket]]) {
      one.on("error", () => {});
      one.on("close", () => other.destroy());
      one.pipe(other);
    }
  };

  beforeAll(async () => {
    proxy.on("connection", track);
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
