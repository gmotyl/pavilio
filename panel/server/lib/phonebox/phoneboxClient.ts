import { createHash } from "node:crypto";
import { request } from "node:http";
import { connect, type TLSSocket } from "node:tls";
import type { PhoneBoxFailureCode } from "../../../shared/api/phonebox.js";
import { readPhoneBoxState, writePhoneBoxPin } from "./phoneboxState.js";
import { detectedHost, forgetDetectedHost } from "./windowsHost.js";

const PORT = 8766;
/** For the whole exchange, from connecting to the status line. */
const DEADLINE_MS = 10_000;

export type PhoneBoxErrorCode = Exclude<PhoneBoxFailureCode, "internal">;

/**
 * What this module rejects with when the exchange with PhoneBox fails. Its message is safe to log
 * and to show. Other errors come through as they are: a body that JSON cannot serialize, a state
 * file that cannot be written.
 */
export class PhoneBoxError extends Error {
  constructor(
    readonly code: PhoneBoxErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PhoneBoxError";
  }
}

export interface PhoneBoxTarget {
  /** The address from the settings; empty means the detected host. */
  host: string;
  port?: number;
}

function addressOf({ host, port = PORT }: PhoneBoxTarget): { host: string; port: number } {
  return { host: host.trim() || detectedHost(), port };
}

/**
 * Only the code of a foreign error is used, and the error is not kept as `cause`: a parser error
 * holds the raw answer, and an answer may quote the request with the key in it.
 */
function toPhoneBoxError(err: unknown): PhoneBoxError {
  if (err instanceof PhoneBoxError) return err;
  const raw = (err as NodeJS.ErrnoException | null)?.code;
  const code = typeof raw === "string" && /^[A-Z][A-Z0-9_]{1,60}$/.test(raw) ? raw : "unknown error";
  // Somebody answered, but not with TLS or not with HTTP.
  if (/^(EPROTO$|ERR_SSL_|HPE_)/.test(code)) {
    return new PhoneBoxError("bad-response", `The answer is not from PhoneBox (${code})`);
  }
  return new PhoneBoxError("unreachable", `PhoneBox cannot be reached (${code})`);
}

/**
 * Run `use` on a TLS connection of its own, closed when it ends or the time is up. A new connection
 * without a saved session means a full handshake, so the certificate is always presented, and the
 * handshake proves that the peer holds its private key. Nothing has been sent to the peer yet when
 * `use` starts; whether to trust it is for `use` to decide.
 */
async function withConnection<T>(
  address: { host: string; port: number },
  use: (socket: TLSSocket) => T | Promise<T>,
): Promise<T> {
  let socket: TLSSocket | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    const opened = connect({
      ...address,
      rejectUnauthorized: false, // self-signed: the pin takes the place of an authority
    });
    socket = opened;
    return await new Promise<T>((resolve, reject) => {
      timer = setTimeout(
        () => reject(new PhoneBoxError("unreachable", `PhoneBox did not answer in ${DEADLINE_MS / 1000} s`)),
        DEADLINE_MS,
      );
      opened.on("error", reject);
      opened.once("close", () => reject(new PhoneBoxError("unreachable", "PhoneBox closed the connection")));
      opened.once("secureConnect", () => {
        Promise.resolve(opened).then(use).then(resolve, reject);
      });
    });
  } catch (err) {
    forgetDetectedHost();
    throw toPhoneBoxError(err);
  } finally {
    clearTimeout(timer);
    socket?.destroy();
  }
}

/** The pin of the certificate this connection presented; undefined when there was none. */
function presentedPin(socket: TLSSocket): string | undefined {
  const spki = socket.getPeerX509Certificate()?.publicKey.export({ type: "spki", format: "der" });
  return spki && createHash("sha256").update(spki).digest("base64");
}

/**
 * POST `body` as JSON with the stored key, once the peer has shown the pinned certificate. Resolves
 * on a 2xx answer, otherwise rejects with a `PhoneBoxError`; a body that JSON cannot serialize
 * rejects with the error of `JSON.stringify`.
 */
export async function postToPhoneBox(target: PhoneBoxTarget, path: string, body: unknown): Promise<void> {
  const { key, pin } = readPhoneBoxState();
  if (key === undefined) throw new PhoneBoxError("no-key", "No usable PhoneBox key is stored");
  if (pin === undefined) throw new PhoneBoxError("no-pin", "No PhoneBox certificate is trusted yet");
  const payload = JSON.stringify(body);

  const address = addressOf(target);
  const status = await withConnection(address, (socket) => {
    if (presentedPin(socket) !== pin) {
      throw new PhoneBoxError("untrusted-certificate", "PhoneBox presented a certificate that is not trusted");
    }
    return new Promise<number>((resolve, reject) => {
      // Plain `http`, because the socket is already encrypted. With `createConnection` no agent
      // takes part, so the request cannot end up on a connection that was not checked.
      const req = request({
        createConnection: () => socket,
        ...address,
        method: "POST",
        path,
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
        },
      });
      req.on("error", reject);
      req.once("response", (res) => {
        res.on("error", () => {}); // the status is enough, the connection is closed under the body
        resolve(res.statusCode ?? 0);
      });
      req.end(payload);
    });
  });

  if (status === 401 || status === 403) {
    throw new PhoneBoxError("refused", `PhoneBox refused the key (${status})`);
  }
  if (status < 200 || status > 299) {
    throw new PhoneBoxError("bad-response", `PhoneBox answered ${status}`);
  }
}

/** Store the certificate now presented as the trusted one. Sends nothing. */
export async function trustPresentedCertificate(target: PhoneBoxTarget): Promise<void> {
  const pin = await withConnection(addressOf(target), presentedPin);
  if (pin === undefined) throw new PhoneBoxError("bad-response", "PhoneBox presented no certificate");
  writePhoneBoxPin(pin);
}
