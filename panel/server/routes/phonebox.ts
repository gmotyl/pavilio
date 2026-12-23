import { Router, type ErrorRequestHandler, type RequestHandler, type Response } from "express";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { normalisePhoneBox } from "../../src/preferences/phonebox.preferences.js";
import {
  phoneBoxKeyBody,
  type PhoneBoxFailure,
  type PhoneBoxFailureCode,
  type PhoneBoxStatusResponse,
} from "../../shared/api/phonebox.js";
import { parseBody } from "../lib/api/parse-body.js";
import { getPhoneBoxBridge } from "../lib/phonebox/instance.js";
import { PhoneBoxError, readPresentedPin } from "../lib/phonebox/phoneboxClient.js";
import { phoneBoxKeySchema, readPhoneBoxState, writePhoneBoxKey, writePhoneBoxPin } from "../lib/phonebox/phoneboxState.js";
import { detectedHost } from "../lib/phonebox/windowsHost.js";
import { getPreferences } from "../lib/preferences-store.js";

/**
 * The PhoneBox bridge's setup, for Settings.
 *
 *   GET  /status  → PhoneBoxStatusResponse
 *   PUT  /key     { key } → 204 | 400. An empty key clears the stored one; no answer or log holds it.
 *   POST /test    → 204 | 502 { code, error }. Trusts the presented certificate if none is trusted yet.
 *   POST /trust   → 204 | 502 { code, error }. Trusts the presented certificate in place of the old one.
 *   GET  /widget  → the widget's HTML, as plain text
 *
 * Both POSTs answer 415 to a request that is not `application/json`.
 */
const router = Router();

type Res<T> = Response<T | { error: string }>;

const WIDGET_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "../lib/phonebox/widget.html");

/** The bridge's last error, once a new key or certificate has answered it. Compared by identity. */
let settledError: object | null = null;

/** Drop the last error if it is one of `codes`, and let a running bridge send with what is stored now. */
function settle(...codes: PhoneBoxFailureCode[]): void {
  const bridge = getPhoneBoxBridge();
  const error = bridge?.status().lastError;
  if (error && codes.includes(error.code)) settledError = error;
  bridge?.settingsChanged();
}

/** The code alone for a system error: its message holds the state file's path. */
function safeMessage(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (typeof code === "string") return `The PhoneBox state file is not available (${code})`;
  return err instanceof Error ? err.message : String(err);
}

function sendFailure(res: Res<PhoneBoxFailure>, err: unknown): void {
  res
    .status(502)
    .json(
      err instanceof PhoneBoxError
        ? { code: err.code, error: err.message }
        : { code: "internal", error: safeMessage(err) },
    );
}

/**
 * Without a panel token, a page on another origin could otherwise replace the trusted certificate.
 * For this type the browser asks the panel first, and the panel allows no other origin.
 */
const requireJson: RequestHandler = (req, res, next) => {
  if (req.is("application/json")) return next();
  res.status(415).json({ error: "content type must be application/json" });
};

const configuredHost = () => normalisePhoneBox(getPreferences().phonebox).host;

/**
 * Trust the certificate PhoneBox presents now. Reading it takes a while, so what may have changed
 * meanwhile is checked right before the write. `firstUse` keeps a certificate trusted by then.
 */
async function trust({ firstUse = false } = {}): Promise<void> {
  const host = configuredHost();
  const pin = await readPresentedPin({ host });
  if (configuredHost() !== host) throw new Error("The address changed while the certificate was read. Try again.");
  if (firstUse && readPhoneBoxState().pin !== undefined) return;
  writePhoneBoxPin(pin);
}

router.get("/status", (_req, res: Res<PhoneBoxStatusResponse>) => {
  const { key, pin } = readPhoneBoxState();
  const { lastSuccessAt, lastError } = getPhoneBoxBridge()?.status() ?? { lastSuccessAt: null, lastError: null };
  res.json({
    hasKey: key !== undefined,
    hasPin: pin !== undefined,
    detectedHost: detectedHost(),
    lastSuccessAt,
    lastError: lastError === settledError ? null : lastError,
  });
});

router.put("/key", (req, res: Res<void>) => {
  const body = parseBody(phoneBoxKeyBody, req, res);
  if (!body) return;
  let key: string | null = null;
  if (body.key.trim() !== "") {
    const parsed = phoneBoxKeySchema.safeParse(body.key);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0].message });
    key = parsed.data;
  }
  try {
    writePhoneBoxKey(key);
  } catch (err) {
    return void res.status(500).json({ error: safeMessage(err) });
  }
  settle("no-key", "refused");
  res.status(204).end();
});

router.post("/test", requireJson, async (_req, res: Res<PhoneBoxFailure>) => {
  try {
    const bridge = getPhoneBoxBridge();
    if (!bridge) throw new Error("The PhoneBox bridge is not running");
    const { key, pin } = readPhoneBoxState();
    // Without a key there is nothing to test yet, and the bridge says so.
    if (key !== undefined && pin === undefined) await trust({ firstUse: true });
    await bridge.test();
    res.status(204).end();
  } catch (err) {
    sendFailure(res, err);
  }
});

router.post("/trust", requireJson, async (_req, res: Res<PhoneBoxFailure>) => {
  try {
    await trust();
  } catch (err) {
    return sendFailure(res, err);
  }
  settle("no-pin", "untrusted-certificate", "unreachable");
  res.status(204).end();
});

// Plain text, so that opening the address does not run the widget in the panel's origin.
router.get("/widget", async (_req, res: Res<Buffer>) => {
  try {
    const html = await readFile(WIDGET_FILE);
    res.type("text/plain; charset=utf-8").set("X-Content-Type-Options", "nosniff").send(html);
  } catch {
    res.status(500).json({ error: "The widget code is not available" });
  }
});

/**
 * Answers for a body that is not JSON. Express's own handler would show and log the parser's
 * message, which quotes the body, and that may be the key.
 */
export const hideUnreadableBody: ErrorRequestHandler = (err, _req, res, next) => {
  if ((err as { type?: string } | null)?.type !== "entity.parse.failed") return next(err);
  res.status(400).json({ error: "request body must be JSON" });
};

export default router;
