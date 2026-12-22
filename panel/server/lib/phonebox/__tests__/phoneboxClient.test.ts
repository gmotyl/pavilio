import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createTcpServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createTlsServer, type SecureVersion, type TLSSocket } from "node:tls";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real gateway lookup and its cache, over a route table each test can change.
const net = vi.hoisted(() => ({ gatewayHex: "0100007F" }));
vi.mock("../../lan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lan")>();
  const table = () => `Iface\tDestination\tGateway\tFlags\neth0\t00000000\t${net.gatewayHex}\t0003\n`;
  return { ...actual, getWslHostGatewayIp: () => actual.getWslHostGatewayIp(table, () => true) };
});

import { selfSigned } from "../../__tests__/selfSigned";
import { resetWslGatewayCache } from "../../lan";
import { PhoneBoxError, postToPhoneBox, trustPresentedCertificate } from "../phoneboxClient";
import { readPhoneBoxState, writePhoneBoxKey, writePhoneBoxPin } from "../phoneboxState";

const KEY = "webhook-key-1";
const FEED = "/api/push/pavilio";
const certificate = selfSigned();
const other = selfSigned();

let dir: string;
let servers: Server[];
let sockets: Set<Socket>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "panel-phonebox-"));
  vi.stubEnv("PANEL_AUTH_STATE_DIR", dir);
  net.gatewayHex = "0100007F";
  resetWslGatewayCache();
  servers = [];
  sockets = new Set();
});
afterEach(async () => {
  vi.useRealTimers();
  for (const socket of sockets) socket.destroy();
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

async function listen(server: Server): Promise<{ host: string; port: number }> {
  servers.push(server);
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { host: "127.0.0.1", port: (server.address() as AddressInfo).port };
}

/**
 * A PhoneBox that speaks HTTP by hand over real TLS, so that it sees every byte the client sends
 * and not only what an HTTP parser accepts. Without an `answer` it stays silent.
 */
async function phoneBox(
  answer: string | null = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n",
  maxVersion: SecureVersion = "TLSv1.3",
) {
  const seen = { bytes: "", connections: 0 };
  let last: Promise<unknown> = Promise.resolve();
  const server = createTlsServer({ ...certificate, maxVersion }, (socket: TLSSocket) => {
    let request = "";
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      seen.bytes += chunk;
      request += chunk;
      const [head, body] = request.split("\r\n\r\n");
      const length = Number(/content-length: (\d+)/i.exec(head)?.[1]);
      if (answer !== null && body !== undefined && Buffer.byteLength(body) >= length) socket.write(answer);
    });
  });
  // Counted below TLS: a client that leaves right after the handshake may be gone before the server
  // has finished its side.
  server.on("connection", (socket: Socket) => {
    seen.connections += 1;
    last = new Promise((resolve) => socket.once("close", resolve));
  });
  const target = await listen(server);
  return { server, target, seen, closed: () => last };
}

const failure = async (promise: Promise<unknown>): Promise<PhoneBoxError> => {
  const error = await promise.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(PhoneBoxError);
  return error as PhoneBoxError;
};

function store(pin = certificate.pin) {
  writePhoneBoxKey(KEY);
  writePhoneBoxPin(pin);
}

describe("sending to PhoneBox", () => {
  it("sends the key to the pinned certificate", async () => {
    store();
    const { target, seen, closed } = await phoneBox();

    await postToPhoneBox(target, FEED, { name: "zażółć" });

    await closed(); // one connection per request, never kept for the next one
    const [head, body] = seen.bytes.split("\r\n\r\n");
    expect(head).toMatch(/^POST \/api\/push\/pavilio HTTP\/1\.1\r\n/);
    expect(head).toContain(`Authorization: Bearer ${KEY}`);
    expect(head).toContain("Content-Type: application/json");
    expect(JSON.parse(body)).toEqual({ name: "zażółć" });
    // Bytes, not characters: the two differ for this body.
    expect(head).toContain(`Content-Length: ${Buffer.byteLength(body)}\r\n`);
  });

  // The two versions end the handshake in a different order: in 1.2 the server is ready to read
  // before the client can write.
  it.each<SecureVersion>(["TLSv1.2", "TLSv1.3"])("never sends the key to another certificate (%s)", async (version) => {
    store(other.pin);
    const { target, seen, closed } = await phoneBox(undefined, version);

    const error = await failure(postToPhoneBox(target, FEED, {}));

    expect(error.code).toBe("untrusted-certificate");
    await closed();
    expect(seen).toEqual({ bytes: "", connections: 1 });
  });

  it("checks the certificate again on every request", async () => {
    store();
    const { server, target, seen, closed } = await phoneBox();
    await postToPhoneBox(target, FEED, {});
    seen.bytes = "";
    (server as ReturnType<typeof createTlsServer>).setSecureContext(other);

    expect((await failure(postToPhoneBox(target, FEED, {}))).code).toBe("untrusted-certificate");
    await closed();
    expect(seen).toEqual({ bytes: "", connections: 2 });
  });

  it("does not connect without a key or a pin", async () => {
    const { target, seen } = await phoneBox();
    expect((await failure(postToPhoneBox(target, FEED, {}))).code).toBe("no-key");
    writePhoneBoxKey(KEY);
    expect((await failure(postToPhoneBox(target, FEED, {}))).code).toBe("no-pin");
    expect(seen.connections).toBe(0);
  });

  it("maps 403 to refused and a timeout to unreachable", async () => {
    store();
    for (const status of [401, 403]) {
      const { target } = await phoneBox(`HTTP/1.1 ${status} No\r\nContent-Length: 0\r\n\r\n`);
      expect((await failure(postToPhoneBox(target, FEED, {}))).code).toBe("refused");
    }

    const silent = await phoneBox(null);
    const noHandshake = await listen(createTcpServer());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    for (const target of [silent.target, noHandshake]) {
      let settled = false;
      const sent = failure(postToPhoneBox(target, FEED, {})).finally(() => (settled = true));
      // Not `vi.waitFor`, which would move the fake clock.
      while (target === silent.target && !silent.seen.bytes) await new Promise((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(9_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect((await sent).code).toBe("unreachable");
    }
    await silent.closed();
  });

  it("maps a closed port to unreachable", async () => {
    store();
    const { server, target } = await phoneBox();
    await new Promise((resolve) => server.close(resolve));
    servers = [];
    expect(await failure(postToPhoneBox(target, FEED, {}))).toMatchObject({
      code: "unreachable",
      message: expect.stringContaining("ECONNREFUSED"),
    });
  });

  it("maps any other answer to bad-response", async () => {
    store();
    for (const answer of [
      "HTTP/1.1 500 Oops\r\nContent-Length: 0\r\n\r\n",
      "HTTP/1.1 307 Moved\r\nLocation: https://192.0.2.1/\r\nContent-Length: 0\r\n\r\n",
      "this is not HTTP\r\n\r\n",
    ]) {
      const { target } = await phoneBox(answer);
      expect((await failure(postToPhoneBox(target, FEED, {}))).code).toBe("bad-response");
    }
    const plain = await listen(createTcpServer((socket) => void socket.end("HTTP/1.1 400 Bad Request\r\n\r\n")));
    expect((await failure(postToPhoneBox(plain, FEED, {}))).code).toBe("bad-response");
  });

  it("no error text contains the key", async () => {
    store();
    const errors: PhoneBoxError[] = [];
    // A server that sends the request back, in the status line, a header and the body.
    for (const answer of [
      `HTTP/1.1 403 ${KEY}\r\nX-Echo: ${KEY}\r\n\r\n${KEY}`,
      `HTTP/1.1 500 ${KEY}\r\n\r\n${KEY}`,
      `Bearer ${KEY}\r\n\r\n`,
    ]) {
      errors.push(await failure(postToPhoneBox((await phoneBox(answer)).target, FEED, {})));
    }
    const { target, seen } = await phoneBox();
    errors.push(await failure(postToPhoneBox({ host: "bad host\r\n", port: target.port }, FEED, {})));
    writePhoneBoxPin(other.pin);
    errors.push(await failure(postToPhoneBox(target, FEED, {})));
    // Edited by hand: Node would throw on such a header.
    for (const odd of [`${KEY}\r\nX: y`, `${KEY}\u0000`, `${KEY}\u0105`]) {
      writeFileSync(join(dir, "phonebox.json"), JSON.stringify({ key: odd, pin: certificate.pin }));
      errors.push(await failure(postToPhoneBox(target, FEED, {})));
    }

    expect(errors.slice(-3).map((error) => error.code)).toEqual(["no-key", "no-key", "no-key"]);
    expect(seen.bytes).toBe("");
    for (const error of errors) {
      // Checked by itself: a parser error keeps the raw answer in a Buffer, which prints as hex.
      expect(error).not.toHaveProperty("cause");
      expect(inspect(error, { depth: null, showHidden: true })).not.toContain(KEY);
    }
  });

  it("looks the gateway up again after a failed send", async () => {
    store();
    const { target, seen } = await phoneBox();
    const detected = { host: " ", port: target.port };
    net.gatewayHex = "00000000"; // no route yet, so the lookup is this machine
    await postToPhoneBox(detected, FEED, {});
    expect(seen.connections).toBe(1);

    // The gateway moves to an address where nobody listens: used only once a send has failed.
    net.gatewayHex = "0200007F";
    await postToPhoneBox(detected, FEED, {});
    expect(seen.connections).toBe(2);
    writePhoneBoxPin(other.pin);
    await failure(postToPhoneBox(detected, FEED, {}));
    writePhoneBoxPin(certificate.pin);
    expect((await failure(postToPhoneBox(detected, FEED, {}))).code).toBe("unreachable");

    net.gatewayHex = "0100007F";
    await postToPhoneBox(detected, FEED, {});
    expect(seen.connections).toBe(4);
  });
});

describe("trusting a certificate", () => {
  it("stores the presented one without sending anything, and keeps the key", async () => {
    store(other.pin);
    const { target, seen, closed } = await phoneBox();

    await trustPresentedCertificate(target);

    await closed();
    expect(seen).toEqual({ bytes: "", connections: 1 });
    expect(readPhoneBoxState()).toEqual({ key: KEY, pin: certificate.pin });
  });

  it("keeps the old pin when nobody answers", async () => {
    store();
    const before = readFileSync(join(dir, "phonebox.json"), "utf8");
    const plain = await listen(createTcpServer((socket) => socket.destroy()));
    expect((await failure(trustPresentedCertificate(plain))).code).toBe("unreachable");
    expect(readFileSync(join(dir, "phonebox.json"), "utf8")).toBe(before);
  });
});
