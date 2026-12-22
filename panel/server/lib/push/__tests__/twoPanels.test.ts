import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { makeApp } from "../../../test-kit";

const sendNotification = vi.hoisted(() => vi.fn(async (_subscription: { endpoint: string }) => ({})));
vi.mock("web-push", async (importOriginal) => ({
  ...(await importOriginal<typeof import("web-push")>()),
  sendNotification,
}));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "panel-two-panels-"));
  vi.stubEnv("PANEL_AUTH_STATE_DIR", dir);
  sendNotification.mockClear();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

/** A panel process of its own: fresh modules, told its port as `startPanel` tells them. */
async function panel(port: number | null) {
  vi.resetModules();
  await (await import("../../mobile-auth")).loadAuthState();
  (await import("../pushState")).setPushStatePort(port);
  const { default: router } = await import("../../../routes/push");
  const { sendPush } = await import("../pushSender");
  const app = makeApp(router, "/api/push");
  return {
    key: async () => (await request(app).get("/api/push/key")).body.publicKey as string,
    subscribe: async (n: number) => {
      const body = { endpoint: `https://push.example.com/${n}`, keys: { p256dh: `p256dh-${n}`, auth: `auth-${n}` } };
      expect((await request(app).post("/api/push/subscriptions").send(body)).status).toBe(204);
    },
    /** The devices one notification of this panel goes to. */
    notify: async () => {
      sendNotification.mockClear();
      await sendPush({ title: "demo", body: "Terminal 1", tag: "s1", data: { sessionId: "s1", project: "demo" } });
      return sendNotification.mock.calls.map(([subscription]) => Number(subscription.endpoint.split("/").at(-1)));
    },
  };
}

describe("two panels sharing the state directory", () => {
  it("each send only to the devices subscribed at their own address", async () => {
    const [first, second] = [await panel(4101), await panel(4102)];
    await first.subscribe(1);
    expect(await second.notify()).toEqual([]);
    await second.subscribe(2);
    expect(await first.notify()).toEqual([1]);
    expect(await second.notify()).toEqual([2]);
  });

  it("lose nothing when both save at once", async () => {
    const [first, second] = [await panel(4101), await panel(4102)];
    const [firstKey, secondKey] = await Promise.all([first.key(), second.key(), first.subscribe(1), second.subscribe(2)]);
    expect(await first.key()).toBe(firstKey);
    expect(await second.key()).toBe(secondKey);
    expect(await first.notify()).toEqual([1]);
    expect(await second.notify()).toEqual([2]);
  });

  it("find their devices again after a restart on the same port", async () => {
    const before = await panel(4101);
    const key = await before.key();
    await before.subscribe(1);
    const after = await panel(4101);
    expect(await after.key()).toBe(key);
    expect(await after.notify()).toEqual([1]);
  });

  it("work without a file on a port that changes every run", async () => {
    const ephemeral = await panel(null);
    const key = await ephemeral.key();
    await ephemeral.subscribe(1);
    expect(await ephemeral.key()).toBe(key);
    expect(await ephemeral.notify()).toEqual([1]);
    expect(readdirSync(dir)).toEqual(["mobile-auth-state.json"]);
  });
});
