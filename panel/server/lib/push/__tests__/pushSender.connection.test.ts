import { execFileSync } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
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
const closed = (socket: TLSSocket) =>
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
