import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiRoutesContext } from "../index";

const env = vi.hoisted(() => ({ dir: "" }));
vi.mock("../../config.js", () => ({ getConfig: () => ({ projectsDir: env.dir }) }));
vi.mock("../../watcher.js", () => ({ broadcast: vi.fn() }));
vi.mock("../../lib/terminal-manager.js", () => ({
  listSessions: () => [],
  onSessionsChanged: () => () => {},
  SHUTDOWN_SCHEDULE: {},
  closeAllSessions: () => Promise.resolve(),
}));
vi.mock("../../lib/phonebox/windowsHost.js", () => ({
  detectedHost: () => "192.0.2.1",
  forgetDetectedHost: () => {},
}));
// Only the network is replaced: what is presented, and what a POST answers.
const phone = vi.hoisted(() => ({
  pin: vi.fn<(target: { host: string }) => Promise<string>>(),
  post: vi.fn<(target: { host: string }, path: string, body: unknown) => Promise<void>>(),
}));
vi.mock("../../lib/phonebox/phoneboxClient.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/phonebox/phoneboxClient")>()),
  readPresentedPin: phone.pin,
  postToPhoneBox: phone.post,
}));

import {
  _setPhoneBoxBridgeForTests,
  getPhoneBoxBridge,
  startPanelPhoneBoxBridge,
  stopPanelPhoneBoxBridge,
} from "../../lib/phonebox/instance";
import { PhoneBoxError } from "../../lib/phonebox/phoneboxClient";
import { readPhoneBoxState, writePhoneBoxKey, writePhoneBoxPin } from "../../lib/phonebox/phoneboxState";
import { _resetPreferencesForTests, getPreferences, loadPreferences, patchPreferences } from "../../lib/preferences-store";
import { mount } from "../phonebox.routes";

const KEY = "webhook-key-1";
const PIN = `${"A".repeat(43)}=`;
const NEW_PIN = `${"B".repeat(43)}=`;
const WIDGET = join(__dirname, "../../lib/phonebox/widget.html");

let logged: string[];

beforeEach(() => {
  env.dir = mkdtempSync(join(tmpdir(), "pavilio-phonebox-routes-"));
  vi.stubEnv("PANEL_AUTH_STATE_DIR", env.dir);
  loadPreferences(join(env.dir, "preferences.json"));
  logged = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args.map(String).join(" ")));
  }
  phone.pin.mockReset().mockImplementation(async () => NEW_PIN);
  // As the real client: nothing is sent without a key and a pin.
  phone.post.mockReset().mockImplementation(async () => {
    const { key, pin } = readPhoneBoxState();
    if (!key) throw new PhoneBoxError("no-key", "No usable PhoneBox key is stored");
    if (!pin) throw new PhoneBoxError("no-pin", "No PhoneBox certificate is trusted yet");
  });
  startPanelPhoneBoxBridge();
});
afterEach(() => {
  stopPanelPhoneBoxBridge();
  _setPhoneBoxBridgeForTests(null);
  _resetPreferencesForTests();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(env.dir, { recursive: true, force: true });
});

function app() {
  const app = express();
  app.use(express.json());
  mount(app, {} as ApiRoutesContext);
  return app;
}
const putKey = (key: unknown) => request(app()).put("/api/phonebox/key").send({ key } as object);
const post = (path: string) => request(app()).post(`/api/phonebox/${path}`).send({});
const status = async () => (await request(app()).get("/api/phonebox/status")).body;
const sentPaths = () => phone.post.mock.calls.map(([, path]) => path);

describe("/api/phonebox", () => {
  it("reports nothing stored at first", async () => {
    expect(await status()).toEqual({
      hasKey: false,
      hasPin: false,
      detectedHost: "192.0.2.1",
      lastSuccessAt: null,
      lastError: null,
    });
  });

  it("never returns the key", async () => {
    const answers = [await putKey(` ${KEY} `)];
    expect(answers[0].status).toBe(204);
    expect(readPhoneBoxState().key).toBe(KEY);
    for (const path of ["test", "trust"]) answers.push(await post(path));
    phone.post.mockRejectedValue(new PhoneBoxError("refused", "PhoneBox refused the key (401)"));
    answers.push(await post("test"));
    for (const path of ["status", "widget"]) answers.push(await request(app()).get(`/api/phonebox/${path}`));

    expect(answers.at(-2)!.body.hasKey).toBe(true);
    for (const res of answers) expect(res.text + JSON.stringify(res.headers)).not.toContain(KEY);
    expect(JSON.stringify(getPreferences())).not.toContain(KEY);
    expect(logged.join("\n")).not.toContain(KEY);
  });

  it("refuses an unusable key without quoting it", async () => {
    writePhoneBoxKey(KEY);
    const answers = [
      await putKey("half\nsecret"),
      await putKey("sécret"),
      await putKey(["secret"]),
      await request(app()).put("/api/phonebox/key").send(),
      // Express's own answer to this one quotes the body.
      await request(app()).put("/api/phonebox/key").type("json").send("secret-not-json"),
    ];
    for (const res of answers) {
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: expect.any(String) });
      expect(res.text).not.toMatch(/s[eé]cret/);
    }
    expect(logged.join("\n")).not.toMatch(/s[eé]cret/);
    expect(readPhoneBoxState().key).toBe(KEY);
  });

  it("clears the key with an empty one", async () => {
    writePhoneBoxKey(KEY);
    writePhoneBoxPin(PIN);
    expect((await putKey("  ")).status).toBe(204);
    expect(readPhoneBoxState()).toEqual({ pin: PIN });
  });

  it("names no path when the key cannot be written", async () => {
    vi.stubEnv("PANEL_AUTH_STATE_DIR", WIDGET); // a file, not a directory
    const res = await putKey(KEY);
    expect(res.status).toBe(500);
    expect(res.text).not.toContain(WIDGET);
  });

  it("test pins the first certificate and sends feed and banner", async () => {
    patchPreferences({ phonebox: { enabled: false, host: "192.0.2.7" } });
    stopPanelPhoneBoxBridge();
    startPanelPhoneBoxBridge();
    writePhoneBoxKey(KEY);

    expect((await post("test")).status).toBe(204);
    expect(phone.pin.mock.calls).toEqual([[{ host: "192.0.2.7" }]]);
    expect(readPhoneBoxState().pin).toBe(NEW_PIN);
    expect(phone.pin.mock.invocationCallOrder[0]).toBeLessThan(phone.post.mock.invocationCallOrder[0]);
    expect(sentPaths()).toEqual(["/api/push/pavilio", "/api/notify"]);
    expect(await status()).toMatchObject({ hasPin: true, lastSuccessAt: expect.any(Number), lastError: null });
  });

  it("test keeps the pin it has", async () => {
    writePhoneBoxKey(KEY);
    writePhoneBoxPin(PIN);
    expect((await post("test")).status).toBe(204);
    expect(phone.pin).not.toHaveBeenCalled();
    expect(readPhoneBoxState().pin).toBe(PIN);
  });

  it("test pins nothing without a key", async () => {
    const res = await post("test");
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ code: "no-key", error: "No usable PhoneBox key is stored" });
    expect(phone.pin).not.toHaveBeenCalled();
  });

  it("test reports the reason on failure", async () => {
    writePhoneBoxKey(KEY);
    phone.pin.mockRejectedValueOnce(new PhoneBoxError("unreachable", "PhoneBox cannot be reached (ECONNREFUSED)"));
    let res = await post("test");
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ code: "unreachable", error: "PhoneBox cannot be reached (ECONNREFUSED)" });
    expect(phone.post).not.toHaveBeenCalled();

    phone.post.mockRejectedValue(new PhoneBoxError("refused", "PhoneBox refused the key (401)"));
    res = await post("test");
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ code: "refused", error: "PhoneBox refused the key (401)" });
    expect((await status()).lastError).toEqual({ code: "refused", message: "PhoneBox refused the key (401)" });
  });

  it("gives a failure of the panel a code of its own", async () => {
    writePhoneBoxKey(KEY);
    phone.pin.mockRejectedValueOnce(Object.assign(new Error("EACCES: open '/private/file'"), { code: "EACCES" }));
    let res = await post("test");
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ code: "internal", error: expect.stringContaining("EACCES") });
    expect(res.text).not.toContain("/private/file");

    stopPanelPhoneBoxBridge();
    res = await post("test");
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ code: "internal", error: "The PhoneBox bridge is not running" });
  });

  it("trust replaces the pin", async () => {
    writePhoneBoxKey(KEY);
    writePhoneBoxPin(PIN);
    phone.post.mockRejectedValueOnce(new PhoneBoxError("untrusted-certificate", "not trusted"));
    expect((await post("test")).body.code).toBe("untrusted-certificate");
    expect((await status()).lastError.code).toBe("untrusted-certificate");

    expect((await post("trust")).status).toBe(204);
    expect(readPhoneBoxState()).toEqual({ key: KEY, pin: NEW_PIN });
    // Answered by the new pin, also while the bridge is off and sends nothing that would clear it.
    expect((await status()).lastError).toBeNull();
  });

  it.each(["no-pin", "untrusted-certificate", "unreachable"] as const)("trust clears the error %s", async (code) => {
    writePhoneBoxKey(KEY);
    writePhoneBoxPin(PIN);
    phone.post.mockRejectedValueOnce(new PhoneBoxError(code, "failed"));
    await post("test");
    expect((await status()).lastError.code).toBe(code);
    expect((await post("trust")).status).toBe(204);
    expect((await status()).lastError).toBeNull();
  });

  it("a test after switching off still offers the new certificate, and trust answers it", async () => {
    writePhoneBoxKey(KEY);
    writePhoneBoxPin(PIN);
    const untrusted = new PhoneBoxError("untrusted-certificate", "not trusted");
    phone.post.mockImplementation(async () => {
      if (readPhoneBoxState().pin !== NEW_PIN) throw untrusted;
    });
    const enable = (enabled: boolean) => {
      patchPreferences({ phonebox: { enabled, host: "" } });
      getPhoneBoxBridge()!.settingsChanged();
    };
    enable(true);
    await vi.waitFor(async () => expect((await status()).lastError?.code).toBe("untrusted-certificate"));
    enable(false);
    expect((await status()).lastError).toBeNull();

    expect((await post("test")).body.code).toBe("untrusted-certificate");
    expect((await status()).lastError.code).toBe("untrusted-certificate");
    expect((await post("trust")).status).toBe(204);
    expect((await status()).lastError).toBeNull();
    expect((await post("test")).status).toBe(204);
  });

  it("a first test keeps a certificate that was trusted while it read its own", async () => {
    writePhoneBoxKey(KEY);
    phone.pin.mockImplementationOnce(async () => {
      expect((await post("trust")).status).toBe(204);
      return PIN;
    });
    expect((await post("test")).status).toBe(204);
    expect(readPhoneBoxState().pin).toBe(NEW_PIN);
  });

  it.each([
    ["test", undefined],
    ["trust", PIN],
  ])("%s stores no certificate when the address changed meanwhile", async (path, stored) => {
    writePhoneBoxKey(KEY);
    if (stored) writePhoneBoxPin(stored);
    phone.pin.mockImplementationOnce(async () => {
      patchPreferences({ phonebox: { enabled: false, host: "192.0.2.8" } });
      return NEW_PIN;
    });
    const res = await post(path);
    expect(res.status).toBe(502);
    expect(res.body).toEqual({
      code: "internal",
      error: "The address changed while the certificate was read. Try again.",
    });
    expect(readPhoneBoxState().pin).toBe(stored);
    expect(phone.post).not.toHaveBeenCalled();
  });

  it("trust keeps an error about the key", async () => {
    writePhoneBoxKey(KEY);
    writePhoneBoxPin(PIN);
    phone.post.mockRejectedValueOnce(new PhoneBoxError("refused", "refused"));
    await post("test");
    expect((await post("trust")).status).toBe(204);
    expect((await status()).lastError.code).toBe("refused");
  });

  // What a page on another origin can send without a preflight.
  it.each(["test", "trust"])("%s refuses a request that is not JSON", async (path) => {
    writePhoneBoxKey(KEY);
    const url = `/api/phonebox/${path}`;
    const answers = [
      await request(app()).post(url),
      await request(app()).post(url).type("text/plain").send("{}"),
      await request(app()).post(url).type("form").send("a=1"),
    ];
    for (const res of answers) {
      expect(res.status).toBe(415);
      expect(res.body).toEqual({ error: expect.any(String) });
      expect(res.headers).not.toHaveProperty("access-control-allow-origin");
    }
    expect(phone.pin).not.toHaveBeenCalled();
    expect(phone.post).not.toHaveBeenCalled();
    expect(readPhoneBoxState().pin).toBeUndefined();
  });

  it("trust keeps the pin when no certificate can be read", async () => {
    writePhoneBoxPin(PIN);
    phone.pin.mockRejectedValueOnce(new PhoneBoxError("unreachable", "PhoneBox cannot be reached (ECONNREFUSED)"));
    const res = await post("trust");
    expect(res.status).toBe(502);
    expect(res.body.code).toBe("unreachable");
    expect(readPhoneBoxState().pin).toBe(PIN);
  });

  it("a bridge that is on sends as soon as a new key is stored", async () => {
    writePhoneBoxPin(PIN);
    patchPreferences({ phonebox: { enabled: true, host: "" } });
    stopPanelPhoneBoxBridge();
    startPanelPhoneBoxBridge();
    await vi.waitFor(async () => expect((await status()).lastError?.code).toBe("no-key"));

    await putKey(KEY);
    expect((await status()).lastError).toBeNull();
    await vi.waitFor(async () => expect((await status()).lastSuccessAt).toEqual(expect.any(Number)), { timeout: 3_000 });
  });

  it("serves the widget byte for byte as text the browser does not run", async () => {
    const res = await request(app()).get("/api/phonebox/widget").buffer().parse((r, done) => {
      const chunks: Buffer[] = [];
      r.on("data", (chunk: Buffer) => chunks.push(chunk));
      r.on("end", () => done(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect((res.body as Buffer).equals(readFileSync(WIDGET))).toBe(true);
  });
});
