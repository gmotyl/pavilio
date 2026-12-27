import type { IncomingMessage } from "node:http";
import { isIPv4 } from "node:net";
import type { TLSSocket } from "node:tls";

type GatedRequest = Pick<IncomingMessage, "headers" | "socket">;

interface Authority {
  name: string;
  /** null when the header names no port. */
  port: number | null;
}

// Matched as text, never through `new URL()`: a URL parser rewrites spellings such as `127.1` or
// `2130706433` into 127.0.0.1 and drops whitespace, so it would accept names that are not on the list.
const LOCAL_AUTHORITY = /^(localhost|127\.0\.0\.1|\[::1\])(?::([1-9]\d{0,4}))?$/i;
const HTTP_ORIGIN = /^(https?):\/\/(.*)$/i;
const PROXY_HEADER = /^(?:x-forwarded-.*|tailscale-.*|forwarded|via|x-real-ip)$/i;

function isLoopbackPeer(address: string | undefined): boolean {
  if (!address) return false;
  if (address === "::1") return true;
  const v4 = address.replace(/^::ffff:/i, "");
  return isIPv4(v4) && v4.startsWith("127.");
}

function parseLocalAuthority(value: unknown): Authority | null {
  // Typed unknown because a repeated header can surface as an array.
  if (typeof value !== "string") return null;
  const match = LOCAL_AUTHORITY.exec(value);
  if (!match) return null;
  const port = match[2] === undefined ? null : Number(match[2]);
  if (port !== null && port > 65535) return null;
  return { name: match[1].toLowerCase(), port };
}

function originMatchesHost(origin: unknown, host: Authority, encrypted: boolean): boolean {
  if (typeof origin !== "string") return false;
  const match = HTTP_ORIGIN.exec(origin);
  if (!match) return false;
  // Host is a local name by now, so an Origin that equals it must be one too.
  const authority = parseLocalAuthority(match[2]);
  if (!authority) return false;
  const originPort = authority.port ?? (match[1].toLowerCase() === "https" ? 443 : 80);
  // Host carries no scheme. Its default port comes from the connection, not from the Origin:
  // otherwise a page on http://localhost would match a TLS panel on port 443.
  const hostPort = host.port ?? (encrypted ? 443 : 80);
  return authority.name === host.name && originPort === hostPort;
}

/**
 * True only for a request that provably comes from this machine. Fails closed.
 *
 * No condition is enough alone: a local proxy also connects from loopback, the client writes `Host`,
 * and a foreign web page in this machine's browser passes both but cannot hide its `Origin`.
 */
export function isTrustedLocalRequest(req: GatedRequest): boolean {
  if (!isLoopbackPeer(req.socket.remoteAddress)) return false;
  const host = parseLocalAuthority(req.headers.host);
  if (!host) return false;
  // The names decide, not the values: an empty proxy header still means a proxy was there.
  if (Object.keys(req.headers).some((name) => PROXY_HEADER.test(name))) return false;
  if (req.headers.origin === undefined) return true;
  const encrypted = (req.socket as Partial<TLSSocket>).encrypted === true;
  return originMatchesHost(req.headers.origin, host, encrypted);
}
