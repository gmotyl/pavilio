import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "panel-push-"));
  file = join(dir, "push-state.json");
  vi.stubEnv("PANEL_AUTH_STATE_DIR", dir);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Fresh module instances over the same state directory, as after a panel restart. */
async function load() {
  vi.resetModules();
  const auth = await import("../../mobile-auth");
  await auth.loadAuthState();
  const push = await import("../pushState");
  return { auth, push };
}

const sub = (n: number | string, keys = { p256dh: `p256dh-${n}`, auth: `auth-${n}` }) => ({
  endpoint: `https://push.example.com/${n}`,
  keys,
});
const onDisk = () => JSON.parse(readFileSync(file, "utf8"));
const mode = () => statSync(file).mode & 0o777;

describe("push state", () => {
  it("keeps one VAPID key pair across reloads", async () => {
    const first = (await load()).push.vapidKeys();
    expect(Buffer.from(first.publicKey, "base64url")).toHaveLength(65);
    expect(Buffer.from(first.privateKey, "base64url")).toHaveLength(32);

    const { push } = await load();
    push.storeSubscription(sub(1));
    expect(push.vapidKeys()).toEqual(first);
    expect((await load()).push.vapidKeys()).toEqual(first);
  });

  it("writes the state file with mode 0600", async () => {
    const { push } = await load();
    push.vapidKeys();
    expect(mode()).toBe(0o600);
    expect(readdirSync(dir).filter((name) => name.includes(".tmp"))).toEqual([]);
  });

  it("tightens a looser mode on a read and on a write", async () => {
    const { push } = await load();
    push.vapidKeys();

    chmodSync(file, 0o644);
    push.vapidKeys();
    expect(mode()).toBe(0o600);

    chmodSync(file, 0o644);
    writeFileSync(`${file}.tmp`, "left by a crash", { mode: 0o644 });
    push.storeSubscription(sub(1));
    expect(mode()).toBe(0o600);
  });

  it("drops subscriptions from an older pairing generation", async () => {
    const { auth, push } = await load();
    push.storeSubscription(sub("old"));
    expect(onDisk().subscriptions[0].generation).toBe(auth.getCurrentGeneration());

    await auth.rotateToken();
    push.storeSubscription(sub("new"));
    expect(push.activeSubscriptions()).toEqual([sub("new")]);
    expect(onDisk().subscriptions).toEqual([{ ...sub("new"), generation: auth.getCurrentGeneration() }]);
  });

  it("replaces a subscription with the same endpoint", async () => {
    const { auth, push } = await load();
    push.storeSubscription(sub(1));
    await auth.rotateToken();
    const renewed = sub(1, { p256dh: "newer-p256dh", auth: "newer-auth" });
    push.storeSubscription(renewed);
    expect(onDisk().subscriptions).toHaveLength(1);
    expect(push.activeSubscriptions()).toEqual([renewed]);
  });

  it("keeps at most 20 subscriptions, oldest dropped first", async () => {
    const { push } = await load();
    for (let n = 1; n <= 20; n++) push.storeSubscription(sub(n));
    // Storing again makes the first one the newest, so the second is now the oldest.
    push.storeSubscription(sub(1));
    push.storeSubscription(sub(21));

    const kept = push.activeSubscriptions().map((s) => s.endpoint);
    const expected = [...Array.from({ length: 18 }, (_, i) => i + 3), 1, 21];
    expect(kept).toEqual(expected.map((n) => sub(n).endpoint));
  });

  it("removes a subscription by endpoint", async () => {
    const { push } = await load();
    push.storeSubscription(sub(1));
    push.storeSubscription(sub(2));
    push.removeSubscription(sub(1).endpoint);
    push.removeSubscription("https://push.example.com/unknown");
    expect(push.activeSubscriptions()).toEqual([sub(2)]);
  });

  it("does not create the file just to look for subscriptions", async () => {
    const { push } = await load();
    expect(push.activeSubscriptions()).toEqual([]);
    push.removeSubscription(sub(1).endpoint);
    expect(existsSync(file)).toBe(false);
  });

  it.each([
    ["broken JSON", '{ "vapid": { "privateKey": "secret-key" '],
    ["null", "null"],
    ["an array", "[]"],
    ["subscriptions that are not a list", '{ "subscriptions": {} }'],
    ["unusable keys", '{ "vapid": { "publicKey": "", "privateKey": "secret-key" }, "subscriptions": [] }'],
  ])("starts fresh from a corrupt file with a warning (%s)", async (_label, content) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    writeFileSync(file, content, { mode: 0o644 });
    const { push } = await load();

    expect(push.activeSubscriptions()).toEqual([]);
    expect(onDisk()).toEqual({ subscriptions: [] });
    expect(mode()).toBe(0o600);

    const keys = push.vapidKeys();
    push.storeSubscription(sub(1));
    expect((await load()).push.vapidKeys()).toEqual(keys);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.flat().join(" ")).not.toContain("secret-key");
  });

  it("drops only the malformed entries of a valid file", async () => {
    const { push } = await load();
    const keys = push.vapidKeys();
    push.storeSubscription(sub(1));
    const good = onDisk();
    const plainHttp = { ...sub("plain"), endpoint: "http://push.example.com/plain", generation: 0 };
    writeFileSync(
      file,
      JSON.stringify({ ...good, subscriptions: [null, 7, { endpoint: 1 }, plainHttp, sub("no-generation"), ...good.subscriptions] }),
    );

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(push.activeSubscriptions()).toEqual([sub(1)]);
    expect(push.vapidKeys()).toEqual(keys);
    expect(onDisk()).toEqual(good);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.flat().join(" ")).not.toContain("push.example.com");
  });
});

describe("pushSubscriptionBody", () => {
  it("accepts a browser's subscription and refuses a non-https endpoint", async () => {
    const { pushSubscriptionBody } = await import("../../../../shared/api/push");
    // `expirationTime` is part of PushSubscription.toJSON(); it is not kept.
    expect(pushSubscriptionBody.parse({ ...sub(1), expirationTime: null })).toEqual(sub(1));
    for (const endpoint of ["http://push.example.com/1", "javascript:alert(1)", "not a url", ""]) {
      expect(pushSubscriptionBody.safeParse({ ...sub(1), endpoint }).success).toBe(false);
    }
  });
});
