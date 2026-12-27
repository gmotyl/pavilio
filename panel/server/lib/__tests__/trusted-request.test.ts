import { createServer, type IncomingHttpHeaders } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { describe, expect, it } from "vitest";
import { isTrustedLocalRequest } from "../trusted-request";

type Req = Parameters<typeof isTrustedLocalRequest>[0];

interface Fixture {
  peer?: string;
  tls?: boolean;
  headers?: Record<string, unknown>;
  /** Replaces the header lines that otherwise follow from `headers`. */
  rawHeaders?: string[];
}

/** Name and value in turn, as Node lists them: a repeated header is one line per value. */
function rawLines(headers: Record<string, unknown>): string[] {
  return Object.entries(headers).flatMap(([name, value]) =>
    value === undefined ? [] : [value].flat().flatMap((line) => [name, String(line)]),
  );
}

const fillerLines = (count: number): string[] => Array.from({ length: count }, () => ["A", ""]).flat();

/** Trusted by default, so each row below fails for the one thing it changes. */
function trusted(fixture: Fixture = {}): boolean {
  const { tls = false } = fixture;
  const headers = { host: "localhost:3010", ...fixture.headers };
  const remoteAddress = "peer" in fixture ? fixture.peer : "127.0.0.1";
  return isTrustedLocalRequest({
    headers: headers as IncomingHttpHeaders,
    rawHeaders: "rawHeaders" in fixture ? (fixture.rawHeaders as string[]) : rawLines(headers),
    socket: { remoteAddress, ...(tls ? { encrypted: true } : {}) } as Req["socket"],
  });
}

describe("isTrustedLocalRequest", () => {
  it("trusts a loopback peer with a local Host", () => {
    for (const peer of ["127.0.0.1", "127.0.0.2", "127.255.255.254", "::1", "::ffff:127.0.0.1", "::FFFF:127.0.0.1"]) {
      expect(trusted({ peer }), peer).toBe(true);
    }
  });

  it("refuses a peer that is not loopback, the WSL gateway included", () => {
    const peers = [
      undefined,
      "",
      "192.168.1.20",
      "::ffff:192.168.1.20",
      "172.26.0.1", // the shape of a WSL host gateway address
      "10.127.0.1",
      "128.0.0.1",
      "0.0.0.0",
      "::",
      "::2",
      "fe80::1",
      "2001:db8::1",
      "::ffff:::1",
      "127.0.0.1.example.com",
      "127.1",
      "localhost",
    ];
    for (const peer of peers) {
      expect(trusted({ peer }), String(peer)).toBe(false);
      expect(
        trusted({ peer, headers: { "x-forwarded-for": "127.0.0.1", origin: "http://localhost:3010" } }),
        `${String(peer)} with forged headers`,
      ).toBe(false);
    }
  });

  it("accepts every spelling of a local Host", () => {
    const hosts = [
      "localhost",
      "LocalHost",
      "LOCALHOST:3010",
      "localhost:1",
      "localhost:65535",
      "127.0.0.1",
      "127.0.0.1:3010",
      "[::1]",
      "[::1]:3010",
    ];
    for (const host of hosts) {
      expect(trusted({ headers: { host } }), host).toBe(true);
    }
  });

  it("refuses a missing, malformed or look-alike Host", () => {
    const hosts: unknown[] = [
      undefined,
      "",
      // look-alikes and other names
      "example.com",
      "192.168.1.20:3010",
      "localhost.example.com",
      "127.0.0.1.example.com",
      "example-localhost",
      "example.localhost",
      "localhost.",
      "localhost.:3010",
      "127.0.0.2",
      "0.0.0.0",
      "localhoſt",
      // spellings a URL parser would turn into 127.0.0.1 or [::1]
      "127.1",
      "0x7f.1",
      "2130706433",
      "0177.0.0.1",
      "127.0.0.1.",
      "127。0。0。1",
      "%6cocalhost",
      "[0:0:0:0:0:0:0:1]",
      "[::ffff:127.0.0.1]",
      "::1",
      "::1:3010",
      "[::1",
      "[::1]3010",
      // ports
      "localhost:",
      "localhost:0",
      "localhost:03010",
      "localhost:65536",
      "localhost:99999",
      "localhost:-1",
      "localhost:+80",
      "localhost:8e1",
      "localhost:http",
      "localhost:3010:3010",
      // smuggled URL parts, whitespace and control characters
      "user@localhost",
      "localhost@example.com",
      "localhost:3010@example.com",
      "http://localhost",
      "localhost/",
      "localhost/example.com",
      "localhost?x",
      "localhost#x",
      "localhost\\example.com",
      " localhost",
      "localhost ",
      "localhost :3010",
      "localhost\t",
      "localhost\n",
      "localhost\r\nx: y",
      "local\nhost",
      "localhost\0",
      "example.com\nlocalhost",
      // more than one value
      "localhost, localhost",
      "localhost:3010,example.com",
      ["localhost"],
      ["localhost", "example.com"],
    ];
    for (const host of hosts) {
      expect(trusted({ headers: { host } }), JSON.stringify(host)).toBe(false);
    }
    expect(
      isTrustedLocalRequest({ headers: {}, rawHeaders: [], socket: { remoteAddress: "127.0.0.1" } as Req["socket"] }),
      "no Host at all",
    ).toBe(false);
  });

  it("refuses any proxy header, even an empty one", () => {
    const names = [
      "x-forwarded-for",
      "x-forwarded-host",
      "x-forwarded-proto",
      "x-forwarded-anything",
      "X-Forwarded-For",
      "tailscale-headers-info",
      "tailscale-user-login",
      "forwarded",
      "via",
      "x-real-ip",
    ];
    for (const name of names) {
      for (const value of ["127.0.0.1", "", undefined, []]) {
        expect(trusted({ headers: { [name]: value } }), `${name}: ${JSON.stringify(value)}`).toBe(false);
      }
    }
    // The rule must not swallow what browsers and local tools send anyway.
    expect(
      trusted({ headers: { "user-agent": "curl", connection: "Upgrade", "x-requested-with": "fetch" } }),
    ).toBe(true);
    for (const name of ["x-via", "via-foo", "not-x-forwarded-for", "x-tailscale-user", "x-real-ip-foo"]) {
      expect(trusted({ headers: { [name]: "1" } }), name).toBe(true);
    }
  });

  it("accepts an Origin that matches Host", () => {
    const rows: { host: string; origin: string; tls?: boolean }[] = [
      { host: "localhost:3010", origin: "http://localhost:3010" },
      { host: "LOCALHOST:3010", origin: "http://localhost:3010" },
      { host: "127.0.0.1:3010", origin: "http://127.0.0.1:3010" },
      { host: "[::1]:3010", origin: "http://[::1]:3010" },
      { host: "localhost", origin: "http://localhost" },
      { host: "localhost:80", origin: "http://localhost" },
      { host: "localhost", origin: "http://localhost:80" },
      { host: "localhost:3010", origin: "https://localhost:3010", tls: true },
      { host: "localhost", origin: "https://localhost", tls: true },
      { host: "localhost:443", origin: "https://localhost", tls: true },
      { host: "localhost", origin: "https://localhost:443", tls: true },
      // the scheme in any letter case, its default port included
      { host: "localhost:3010", origin: "HTTP://localhost:3010" },
      { host: "localhost", origin: "HTTP://localhost" },
      { host: "localhost", origin: "HTTPS://localhost", tls: true },
      { host: "localhost", origin: "HttpS://localhost", tls: true },
    ];
    for (const { host, origin, tls } of rows) {
      expect(trusted({ tls, headers: { host, origin } }), `${origin} on ${host}`).toBe(true);
      // A matching Origin proves nothing by itself.
      expect(trusted({ tls, peer: "192.168.1.20", headers: { host, origin } }), `${origin} from the LAN`).toBe(false);
    }
    expect(
      trusted({ headers: { host: "example.com", origin: "http://example.com" } }),
      "a name that resolves to loopback",
    ).toBe(false);
  });

  it("refuses a foreign, null or unparsable Origin", () => {
    const rows: { host?: string; origin: unknown; tls?: boolean }[] = [
      // another host, another local name included
      { origin: "http://example.com" },
      { origin: "http://example.com:3010" },
      { origin: "http://localhost.example.com:3010" },
      { origin: "http://localhost.:3010" },
      { origin: "http://127.0.0.1:3010" },
      { origin: "http://[::1]:3010" },
      // another port
      { origin: "http://localhost:5173" },
      { origin: "http://localhost" },
      { origin: "https://localhost" },
      { host: "localhost", origin: "http://localhost:3010" },
      { host: "localhost", origin: "http://localhost:443" },
      { host: "localhost:443", origin: "http://localhost" },
      { host: "localhost:80", origin: "https://localhost" },
      // no port on either side, yet 80 on one and 443 on the other
      { host: "localhost", origin: "https://localhost" },
      { host: "localhost", origin: "http://localhost", tls: true },
      { host: "localhost", origin: "HTTPS://localhost" },
      { host: "localhost", origin: "HTTP://localhost", tls: true },
      // opaque, other schemes, malformed
      { origin: "null" },
      { origin: "" },
      { origin: "localhost:3010" },
      { origin: "//localhost:3010" },
      { origin: "file://" },
      { origin: "ws://localhost:3010" },
      { origin: "ftp://localhost:3010" },
      { origin: "chrome-extension://localhost:3010" },
      { origin: "http:localhost:3010" },
      { origin: "http://localhost:3010/" },
      { origin: "http://localhost:3010/path" },
      { origin: "http://user@localhost:3010" },
      { origin: "http://localhost:3010@example.com" },
      { origin: "http://localhost:3010 " },
      { origin: " http://localhost:3010" },
      { origin: "http://localhost:3010\n" },
      { origin: "http://localhost:" },
      { origin: "http://localhost:99999" },
      { host: "127.0.0.1:3010", origin: "http://127.1:3010" },
      { host: "127.0.0.1:3010", origin: "http://2130706433:3010" },
      // more than one value; Node joins repeated Origin headers with a comma
      { origin: "http://localhost:3010, http://example.com" },
      { origin: "http://localhost:3010, http://localhost:3010" },
      { origin: ["http://localhost:3010"] },
      { origin: [] },
    ];
    for (const { host = "localhost:3010", origin, tls } of rows) {
      expect(trusted({ tls, headers: { host, origin } }), `${JSON.stringify(origin)} on ${host}`).toBe(false);
    }
  });

  it("refuses a request whose header lines may be cut off", () => {
    const host = ["Host", "localhost:3010"];
    const headers = { a: "" };
    // What an older Node leaves of a flood: the proxy's own lines came last and are gone.
    expect(trusted({ headers, rawHeaders: [...host, ...fillerLines(999)] }), "1000 lines").toBe(false);
    expect(trusted({ headers, rawHeaders: [...host, ...fillerLines(99)] }), "100 lines").toBe(true);
    expect(trusted({ headers, rawHeaders: [...host, ...fillerLines(100)] }), "101 lines").toBe(false);
    expect(trusted({ rawHeaders: undefined }), "no rawHeaders").toBe(false);
  });

  it("refuses more than one Host line", () => {
    for (const name of ["Host", "host", "HOST"]) {
      for (const value of ["example.com", "localhost:3010"]) {
        const rawHeaders = ["Host", "localhost:3010", "Accept", "*/*", name, value];
        expect(trusted({ rawHeaders }), `${name}: ${value}`).toBe(false);
      }
    }
    // Only names count, not a value that reads like one.
    expect(trusted({ rawHeaders: ["Host", "localhost:3010", "X-Note", "host"] })).toBe(true);
  });

  it("never trusts a header flood on a real connection", async () => {
    /** The verdict, or Node's own error code when it refuses the request before the handler. */
    async function send(lines: string[]): Promise<string> {
      const server = createServer();
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const client = connect((server.address() as AddressInfo).port, "127.0.0.1");
      client.on("error", () => {}); // a refusal may reset the connection
      try {
        return await new Promise<string>((resolve) => {
          server.on("request", (req) => resolve(isTrustedLocalRequest(req) ? "trusted" : "remote"));
          server.on("clientError", (err: NodeJS.ErrnoException) => resolve(err.code ?? err.message));
          client.write(["GET / HTTP/1.1", ...lines, "", ""].join("\r\n"));
        });
      } finally {
        client.destroy();
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    }
    const flood = ["Host: localhost", ...Array<string>(2500).fill("A: "), "X-Forwarded-For: 192.0.2.1"];

    expect(await send(["Host: localhost"]), "without the flood").toBe("trusted");
    // Depends on the Node version: a 431 refusal, or a cut-off request that reaches the handler.
    expect(["HPE_HEADER_OVERFLOW", "remote"]).toContain(await send(flood));
  });
});
