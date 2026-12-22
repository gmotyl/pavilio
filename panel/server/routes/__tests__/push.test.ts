import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { configMock, makeApp, withProjectsDir } from "../../test-kit";

const projects = withProjectsDir("pavilio-push-routes-test-");
vi.mock("../../config", () => configMock(() => projects.dir()));

import { loadAuthState } from "../../lib/mobile-auth";
import { setPushStatePort } from "../../lib/push/pushState";
import { mobileAuthMiddleware } from "../../middleware/mobile-auth";
import markRouter from "../mark";
import pushRouter from "../push";

let state: string;
beforeEach(async () => {
  state = mkdtempSync(join(tmpdir(), "pavilio-push-state-"));
  vi.stubEnv("PANEL_AUTH_STATE_DIR", state);
  await loadAuthState();
  setPushStatePort(4321);
});
afterEach(() => {
  rmSync(state, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const app = () => makeApp(pushRouter, "/api/push");
const stateFile = () => join(state, "push-state-4321.json");
const stored = (): { endpoint: string }[] =>
  existsSync(stateFile()) ? JSON.parse(readFileSync(stateFile(), "utf8")).subscriptions : [];

const ENDPOINT = "https://push.example.com/send/abc";
const subscription = { endpoint: ENDPOINT, keys: { p256dh: "p256dh-key", auth: "auth-key" } };

function project(name: string, mark?: string, root = projects.dir()): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "PROJECT.md"), `# ${name}`);
  if (mark) writeFileSync(join(dir, "identity.json"), JSON.stringify({ mark, color: "#61afef" }));
  return dir;
}

const png = () => sharp({ create: { width: 20, height: 20, channels: 3, background: "#ff0000" } }).png().toBuffer();

describe("/api/push", () => {
  it("returns the VAPID public key", async () => {
    const res = await request(app()).get("/api/push/key");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ publicKey: expect.stringMatching(/^[\w-]{87}$/) });
    expect((await request(app()).get("/api/push/key")).body).toEqual(res.body);
  });

  it("stores and deletes a subscription", async () => {
    const post = await request(app()).post("/api/push/subscriptions").send({ ...subscription, expirationTime: null });
    expect(post.status).toBe(204);
    expect(stored()).toEqual([expect.objectContaining(subscription)]);

    const unknown = await request(app()).delete("/api/push/subscriptions").send({ endpoint: `${ENDPOINT}-other` });
    expect(unknown.status).toBe(204);
    expect(stored()).toHaveLength(1);

    expect((await request(app()).delete("/api/push/subscriptions").send({ endpoint: ENDPOINT })).status).toBe(204);
    expect(stored()).toEqual([]);
  });

  it("refuses a malformed or non-https subscription", async () => {
    const { keys } = subscription;
    const bodies = [
      {},
      [],
      { endpoint: ENDPOINT },
      { endpoint: ENDPOINT, keys: { p256dh: "x" } },
      { keys },
      { endpoint: "http://push.example.com/send/abc", keys },
      { endpoint: "not a url", keys },
    ];
    for (const body of bodies) {
      const res = await request(app()).post("/api/push/subscriptions").send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error).toEqual(expect.any(String));
    }
    expect((await request(app()).post("/api/push/subscriptions")).status).toBe(400);
    expect(existsSync(stateFile())).toBe(false);
  });

  it("refuses to delete without a valid endpoint", async () => {
    await request(app()).post("/api/push/subscriptions").send(subscription);
    for (const body of [{}, { endpoint: 7 }, { endpoint: "http://push.example.com/send/abc" }]) {
      expect((await request(app()).delete("/api/push/subscriptions").send(body)).status).toBe(400);
    }
    expect(stored()).toHaveLength(1);
  });

  it("refuses an unpaired tailnet request", async () => {
    const dir = project("alpha", "image:mark.png");
    writeFileSync(join(dir, "mark.png"), await png());
    const guarded = makeApp(express.Router().use(mobileAuthMiddleware).use("/api/push", pushRouter), "/");
    const from = (host: string) => [
      request(guarded).get("/api/push/key").set("Host", host),
      request(guarded).post("/api/push/subscriptions").set("Host", host).send(subscription),
      request(guarded).delete("/api/push/subscriptions").set("Host", host).send({ endpoint: ENDPOINT }),
      request(guarded).get("/api/push/icon/alpha").set("Host", host),
    ];
    for (const sent of from("panel.example.ts.net")) expect((await sent).status).toBe(401);
    expect(existsSync(stateFile())).toBe(false);
    // The same four requests are answered on the host itself.
    for (const sent of from("localhost:3010")) expect((await sent).status).toBeLessThan(300);
  });

  it("answers a state failure without saying where the file is", async () => {
    // A state directory that is a file makes every read fail, with the path in the error.
    const notADirectory = join(state, "file");
    writeFileSync(notADirectory, "");
    vi.stubEnv("PANEL_AUTH_STATE_DIR", notADirectory);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const sent of [
      request(app()).get("/api/push/key"),
      request(app()).post("/api/push/subscriptions").send(subscription),
      request(app()).delete("/api/push/subscriptions").send({ endpoint: ENDPOINT }),
    ]) {
      const res = await sent;
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: "Push state is not available" });
    }
    expect(log).toHaveBeenCalledTimes(3);
    const logged = log.mock.calls.flat().map(String).join("\n");
    expect(logged).toContain("ENOTDIR");
    for (const secret of [state, ENDPOINT, "p256dh-key", "auth-key"]) expect(logged).not.toContain(secret);
  });

  it("serves a project's mark as a PNG", async () => {
    const dir = project("alpha", "image:mark.png");
    writeFileSync(join(dir, "mark.png"), await png());
    project("beta", "lucide:rocket");
    for (const name of ["alpha", "beta"]) {
      const res = await request(app()).get(`/api/push/icon/${name}`);
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toBe("image/png");
      expect(await sharp(res.body as Buffer).metadata()).toMatchObject({ format: "png", width: 192, height: 192 });
    }
  });

  it("answers 404 for an emoji, a missing mark and a missing file", async () => {
    project("emoji", "emoji:🚀");
    project("bare");
    project("gone", "image:mark.png");
    writeFileSync(join(project("corrupt", "image:mark.png"), "mark.png"), "not an image");
    for (const name of ["emoji", "bare", "gone", "corrupt", "nowhere"]) {
      expect((await request(app()).get(`/api/push/icon/${name}`)).status, name).toBe(404);
    }
  });

  it("refuses a project outside the projects directory", async () => {
    const outside = project("outside", "lucide:rocket", projects.root());
    writeFileSync(join(outside, "mark.png"), await png());
    symlinkSync(outside, join(projects.dir(), "linked"));
    const mark = makeApp(markRouter, "/api/projects");
    const expected = { "..%2Foutside": 400, "..%2F..%2Fetc": 400, "%2Fetc": 400, "a%00b": 400, linked: 404 };
    for (const [name, status] of Object.entries(expected)) {
      const res = await request(app()).get(`/api/push/icon/${name}`);
      expect(res.status, name).toBe(status);
      const same = await request(mark).get(`/api/projects/${name}/mark`);
      expect([res.status, res.body], name).toEqual([same.status, same.body]);
    }
  });
});
