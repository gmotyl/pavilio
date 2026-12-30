import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";

// `lib/auth.ts` reads PANEL_TOKEN once, at module load, so the token has to be
// in the environment before that module is imported (vi.hoisted runs first).
const { TOKEN, previousToken, broadcast } = vi.hoisted(() => {
  const previousToken = process.env.PANEL_TOKEN;
  process.env.PANEL_TOKEN = "speech-image-test-token";
  return { TOKEN: "speech-image-test-token", previousToken, broadcast: vi.fn() };
});
vi.mock("../../watcher", () => ({ broadcast }));
// Every session is live and runs as the panel's own user, so the panel reads
// the files itself.
vi.mock("../../lib/terminal-manager", async () => {
  const { userInfo } = await import("node:os");
  const { uid, gid } = userInfo();
  return { getSession: () => ({}), getSessionOwner: () => (uid < 0 ? undefined : { uid, gid }) };
});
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
    expect(Buffer.compare(res.body, PNG)).toBe(0);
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
  });

  it("gives the same 404 for every refusal", async () => {
    const shot = join(dir, "shot.png");
    const text = join(dir, "text.png");
    const missing = join(dir, "missing.png");
    writeFileSync(shot, PNG);
    writeFileSync(text, "<svg onload='x()'/>");
    const utterance = await answer(`${MARKER} ![a](${shot}) ![b](${text}) ![c](${missing})`);
    const cases: Array<[reason: string, query: Record<string, string>, prepare?: () => void]> = [
      ["unknown-utterance", { utterance: "no-such-id", src: shot }],
      ["not-named", { utterance, src: join(dir, "other.png") }],
      ["unreadable", { utterance, src: missing }],
      ["not-an-image", { utterance, src: text }],
      ["spawn-failed", { utterance, src: shot }, () => vi.mocked(readAsOwner).mockResolvedValueOnce({ ok: false, reason: "spawn-failed", detail: "EPERM" })],
      ["too-large", { utterance, src: shot }, () => vi.mocked(readAsOwner).mockResolvedValueOnce({ ok: false, reason: "too-large" })],
      ["timeout", { utterance, src: shot }, () => vi.mocked(readAsOwner).mockResolvedValueOnce({ ok: false, reason: "timeout" })],
    ];

    const replies: unknown[] = [];
    for (const [reason, query, prepare] of cases) {
      warn.mockClear();
      prepare?.();
      const res = await image(query);
      const { date: _date, ...headers } = res.headers;
      replies.push({ status: res.status, text: res.text, headers });

      // One log line per refusal: the reason, and nothing the answer said.
      expect(warn).toHaveBeenCalledTimes(1);
      const line = warn.mock.calls[0].join(" ");
      expect(line).toContain(reason);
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
