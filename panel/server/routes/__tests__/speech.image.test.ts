import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import request from "supertest";

// `lib/auth.ts` reads PANEL_TOKEN once, at module load, so the token has to be
// in the environment before that module is imported (vi.hoisted runs first).
const { TOKEN, previousToken, broadcast, session } = vi.hoisted(() => {
  const previousToken = process.env.PANEL_TOKEN;
  process.env.PANEL_TOKEN = "speech-image-test-token";
  return {
    TOKEN: "speech-image-test-token",
    previousToken,
    broadcast: vi.fn(),
    // What the terminal manager knows about the one session of these tests.
    session: {
      live: true,
      owner: undefined as { uid: number; gid: number; username?: string } | undefined,
      home: undefined as string | undefined,
    },
  };
});
vi.mock("../../watcher", () => ({ broadcast }));
vi.mock("../../lib/terminal-manager", () => ({
  getSession: () => (session.live ? {} : undefined),
  getSessionOwner: () => (session.live ? session.owner : undefined),
  getSessionHome: () => (session.live ? session.home : undefined),
}));
// The real reader, wrapped so a test can count its calls or script one refusal.
vi.mock("../../lib/speech/readAsOwner", async (original) => {
  const actual = await original<typeof import("../../lib/speech/readAsOwner")>();
  return { ...actual, readAsOwner: vi.fn(actual.readAsOwner) };
});

import { authMiddleware } from "../../lib/auth";
import { mobileAuthMiddleware } from "../../middleware/mobile-auth";
import { readAsOwner } from "../../lib/speech/readAsOwner";
import speechRouter from "../speech";

afterAll(() => {
  if (previousToken === undefined) delete process.env.PANEL_TOKEN;
  else process.env.PANEL_TOKEN = previousToken;
});

const COOKIE = `panel_token=${TOKEN}`;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const MARKER = "the answer's own words";
const { uid: PANEL_UID, gid: PANEL_GID } = userInfo();
/** What a live session run by the panel's own user has; none without POSIX uids. */
const PANEL_OWNER = PANEL_UID < 0 ? undefined : { uid: PANEL_UID, gid: PANEL_GID };
/**
 * Another account's session, with the name it was started as: the reader
 * takes the groups from that name. Its reads are scripted: spawning as it
 * needs root.
 */
const GUEST = { uid: PANEL_UID + 4242, gid: PANEL_GID + 4242, username: "guest" };

// Mirrors the production mount: the global parser, both auth gates, the router.
const app = express();
app.use(express.json());
app.use(mobileAuthMiddleware);
app.use(authMiddleware);
app.use("/api/speech", speechRouter);

let dir: string;
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "panel-speech-image-"));
  vi.stubEnv("PANEL_AUTH_STATE_DIR", dir);
  vi.mocked(readAsOwner).mockClear();
  // A live session of the panel's own user, so the panel reads the files itself.
  session.live = true;
  session.owner = PANEL_OWNER;
  session.home = dir;
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** Posts an answer the way the Stop hook does and returns the id it was given. */
async function answer(text: string): Promise<string> {
  broadcast.mockClear();
  await request(app).post("/api/speech/utterance").set("Cookie", COOKIE).send({ sessionId: "s1", text }).expect(204);
  return broadcast.mock.calls[0][0].id;
}

const image = (query: Record<string, unknown>, cookie = COOKIE) =>
  request(app).get("/api/speech/image").query(query).set("Cookie", cookie);

describe("GET /api/speech/image", () => {
  it("serves an image the answer names", async () => {
    const src = join(dir, "shot.png");
    writeFileSync(src, PNG);
    const utterance = await answer(`${MARKER} ![shot](${src})`);

    const res = await image({ utterance, src });

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["cache-control"]).toBe("no-store");
    // With an ETag a conditional request would be answered 304 despite `no-store`.
    expect(res.headers.etag).toBeUndefined();
    expect(Buffer.compare(res.body, PNG)).toBe(0);
    expect((await image({ utterance, src }).set("If-None-Match", "*")).status).toBe(200);
  });

  it("expands ~ for the panel's own user", async () => {
    writeFileSync(join(dir, "shot.png"), PNG);
    session.home = dir;
    const utterance = await answer("![shot](~/shot.png)");

    const res = await image({ utterance, src: "~/shot.png" });

    expect(res.status).toBe(200);
    expect(Buffer.compare(res.body, PNG)).toBe(0);
    expect(vi.mocked(readAsOwner).mock.calls).toEqual([[PANEL_OWNER, join(dir, "shot.png")]]);
  });

  it("reads with the session owner's rights", async () => {
    const src = join(dir, "shot.png");
    session.owner = GUEST;
    const utterance = await answer(`![shot](${src})`);
    vi.mocked(readAsOwner).mockResolvedValueOnce({ ok: true, bytes: PNG });

    const res = await image({ utterance, src });

    expect(res.status).toBe(200);
    expect(vi.mocked(readAsOwner).mock.calls).toEqual([[GUEST, src]]);
  });

  it("expands ~ to the session owner's home", async () => {
    const home = join(dir, "guest-home");
    session.owner = GUEST;
    const utterance = await answer("![shot](~/x.png)");

    // The session has no known home: there is nothing to expand to.
    session.home = undefined;
    expect((await image({ utterance, src: "~/x.png" })).status).toBe(404);
    expect(readAsOwner).not.toHaveBeenCalled();

    session.home = home;
    vi.mocked(readAsOwner).mockResolvedValueOnce({ ok: true, bytes: PNG });
    const res = await image({ utterance, src: "~/x.png" });

    expect(res.status).toBe(200);
    expect(vi.mocked(readAsOwner).mock.calls).toEqual([[GUEST, join(home, "x.png")]]);
  });

  it("takes ~ from the session's home, not from the owner's uid", async () => {
    // Two accounts can share a uid and still have different homes: the uid of
    // the panel's own user says nothing about where this session's `~` is.
    const panelHome = join(dir, "panel-home");
    const sessionHome = join(dir, "session-home");
    mkdirSync(panelHome);
    mkdirSync(sessionHome);
    writeFileSync(join(sessionHome, "x.png"), PNG);
    vi.stubEnv("HOME", panelHome);
    session.owner = PANEL_OWNER;
    session.home = sessionHome;
    const utterance = await answer("![shot](~/x.png)");

    const res = await image({ utterance, src: "~/x.png" });

    expect(res.status).toBe(200);
    expect(Buffer.compare(res.body, PNG)).toBe(0);
    expect(vi.mocked(readAsOwner).mock.calls).toEqual([[PANEL_OWNER, join(sessionHome, "x.png")]]);
  });

  it("falls back to the decoded path", async () => {
    writeFileSync(join(dir, "my shot.png"), PNG);
    const src = join(dir, "my%20shot.png");
    // Both forms stand in the answer; only the decoded one exists on disk.
    const utterance = await answer(`![shot](${src}) saved as ${join(dir, "my shot.png")}`);

    const res = await image({ utterance, src });

    expect(res.status).toBe(200);
    expect(Buffer.compare(res.body, PNG)).toBe(0);
    expect(readAsOwner).toHaveBeenCalledTimes(2);

    // A first candidate that reads fine but is no image does not end the search.
    writeFileSync(src, "not an image");
    vi.mocked(readAsOwner).mockClear();
    const second = await image({ utterance, src });

    expect(second.status).toBe(200);
    expect(second.headers["content-type"]).toBe("image/png");
    expect(Buffer.compare(second.body, PNG)).toBe(0);
    expect(vi.mocked(readAsOwner).mock.calls.map(([, path]) => path)).toEqual([src, join(dir, "my shot.png")]);
  });

  it("gives the same 404 for every refusal", async () => {
    const shot = join(dir, "shot.png");
    const text = join(dir, "text.png");
    const missing = join(dir, "missing.png");
    writeFileSync(shot, PNG);
    writeFileSync(text, "<svg onload='x()'/>");
    const utterance = await answer(`${MARKER} ![a](${shot}) ![b](${text}) ![c](${missing}) ![d](~/shot.png)`);
    // The panel's own home must never stand in for that of a session that is gone.
    vi.stubEnv("HOME", dir);
    const cases: Array<[reason: string, query: Record<string, string>, prepare?: () => void, readsNothing?: boolean, logged?: string]> = [
      ["unknown-utterance", { utterance: "no-such-id", src: shot }],
      ["not-named", { utterance, src: join(dir, "other.png") }],
      ["unreadable", { utterance, src: missing }],
      ["not-an-image", { utterance, src: text }],
      ["spawn-failed", { utterance, src: shot }, () => vi.mocked(readAsOwner).mockResolvedValueOnce({ ok: false, reason: "spawn-failed", detail: "EPERM" })],
      ["too-large", { utterance, src: shot }, () => vi.mocked(readAsOwner).mockResolvedValueOnce({ ok: false, reason: "too-large" })],
      ["timeout", { utterance, src: shot }, () => vi.mocked(readAsOwner).mockResolvedValueOnce({ ok: false, reason: "timeout" })],
      // An fs-style error: its message carries the path, its code does not.
      ["internal", { utterance, src: shot }, () => vi.mocked(readAsOwner).mockRejectedValueOnce(Object.assign(new Error(`ENOENT: no such file or directory, open '${shot}'`), { code: "ENOENT" })), false, "ENOENT"],
      // The session ended, or never was: nothing is read in its name.
      ["unknown-session", { utterance, src: shot }, () => { session.live = false; }, true],
      ["unknown-session", { utterance, src: "~/shot.png" }, () => { session.live = false; }, true],
      // No owner on a host with uids: the reader refuses.
      ["no-owner", { utterance, src: shot }, () => { session.owner = undefined; }],
      // A session whose home is not known: `~` stands for nothing.
      ["not-named", { utterance, src: "~/shot.png" }, () => { session.home = undefined; }, true],
    ];

    const replies: unknown[] = [];
    for (const [reason, query, prepare, readsNothing, logged] of cases) {
      warn.mockClear();
      vi.mocked(readAsOwner).mockClear();
      session.live = true;
      session.owner = PANEL_OWNER;
      session.home = dir;
      prepare?.();
      const res = await image(query);
      if (readsNothing) expect(readAsOwner).not.toHaveBeenCalled();
      const { date: _date, ...headers } = res.headers;
      replies.push({ status: res.status, text: res.text, headers });

      // One log line per refusal: the reason, and nothing the answer said.
      expect(warn).toHaveBeenCalledTimes(1);
      const line = warn.mock.calls[0].join(" ");
      expect(line).toContain(reason);
      if (logged) expect(line).toContain(logged);
      expect(line).toContain(query.utterance);
      expect(line).not.toContain(MARKER);
      expect(line).not.toContain(dir);
    }

    expect(replies[0]).toMatchObject({ status: 404, text: '{"error":"Image not found"}' });
    for (const reply of replies) expect(reply).toEqual(replies[0]);
  });

  it("does not read a file the answer does not name", async () => {
    const other = join(dir, "other.png");
    writeFileSync(other, PNG);
    const utterance = await answer(`![shot](${join(dir, "shot.png")})`);

    expect((await image({ utterance, src: other })).status).toBe(404);
    expect((await image({ utterance, src: "shot.png" })).status).toBe(404);
    expect(readAsOwner).not.toHaveBeenCalled();
  });

  it("rejects missing and repeated parameters", async () => {
    const src = join(dir, "shot.png");
    writeFileSync(src, PNG);
    const utterance = await answer(`![shot](${src})`);

    const queries: Array<Record<string, unknown>> = [
      {},
      { utterance },
      { src },
      { utterance, src: [src, src] },
      { utterance: [utterance, utterance], src },
      { utterance, "src[a]": src },
    ];
    for (const query of queries) {
      const res = await image(query);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: "Image not found" });
    }
    expect(readAsOwner).not.toHaveBeenCalled();
  });

  it("requires sign-in", async () => {
    const src = join(dir, "shot.png");
    writeFileSync(src, PNG);
    const utterance = await answer(`![shot](${src})`);

    const res = await request(app).get("/api/speech/image").query({ utterance, src });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: "Unauthorized" });
    expect(readAsOwner).not.toHaveBeenCalled();
  });
});
