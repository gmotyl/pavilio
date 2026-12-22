import { describe, expect, it } from "vitest";
import type { SettledSession } from "../../settledActivity";
import { buildFeed, type FeedSession, MAX_FEED_BYTES, orderProjects } from "../feed";

const CREATED = "2026-01-02T03:04:05.000Z";
const session = (id: string, project: string, more: Partial<FeedSession> = {}): FeedSession => ({
  id,
  name: id,
  project,
  createdAt: CREATED,
  ...more,
});
const asGiven = (names: string[]) => names;
const bytes = (feed: unknown) => Buffer.byteLength(JSON.stringify(feed));

describe("PhoneBox feed", () => {
  it("feeds every session, grouped in sidebar order", () => {
    const sessions = [
      session("a-1", "alpha", { title: "  Fix the\nparser " }),
      session("b-1", "beta"),
      session("plain", "alpha"),
      session("n-1", "unlisted"),
    ];
    const settled: SettledSession[] = [
      { sessionId: "a-1", state: "attention", since: 10 },
      { sessionId: "b-1", state: "busy", since: 20 },
      { sessionId: "gone", state: "busy", since: 30 },
    ];

    // The order knows a project without sessions, and misses one that has a session.
    const feed = buildFeed({ sessions, settled, order: () => ["beta", "empty", "alpha"], sentAt: 99 });

    expect(feed).toEqual({
      v: 1,
      sentAt: 99,
      projects: [
        { name: "beta", sessions: [{ name: "b-1", state: "busy", since: 20 }] },
        {
          name: "alpha",
          sessions: [
            { name: "Fix the parser", state: "attention", since: 10 },
            // Never produced activity: idle since it was opened.
            { name: "plain", state: "idle", since: Date.parse(CREATED) },
          ],
        },
        { name: "unlisted", sessions: [{ name: "n-1", state: "idle", since: Date.parse(CREATED) }] },
      ],
    });
  });

  it("cuts names to 80 characters without splitting one", () => {
    const { projects } = buildFeed({
      sessions: [
        session("1", "alpha", { name: "n".repeat(100) }),
        session("2", "alpha", { title: "🚀".repeat(100) }),
        session("3", "🚀".repeat(100)),
      ],
      settled: [],
      order: asGiven,
      sentAt: 0,
    });
    expect(projects[0].sessions.map((s) => s.name)).toEqual(["n".repeat(80), "🚀".repeat(80)]);
    expect(projects[1].name).toBe("🚀".repeat(80));
  });

  it("drops idle sessions first when the feed is too large", () => {
    // Few enough characters, too many bytes.
    const title = "ż".repeat(80);
    const sessions = Array.from({ length: 400 }, (_, i) => session(`s${i}`, `project-${i % 7}`, { title }));
    const settled = sessions.flatMap((s, i): SettledSession[] =>
      i % 4 === 0 ? [{ sessionId: s.id, state: i % 8 === 0 ? "busy" : "attention", since: i }] : [],
    );
    const feed = buildFeed({ sessions, settled, order: asGiven, sentAt: Date.now() });

    expect(JSON.stringify(feed).length).toBeLessThan(MAX_FEED_BYTES);
    expect(bytes(feed)).toBeLessThanOrEqual(MAX_FEED_BYTES);
    const sent = feed.projects.flatMap((p) => p.sessions);
    expect(sent.filter((s) => s.state !== "idle")).toHaveLength(100);
    expect(feed.omitted).toBe(400 - sent.length);
    // No more than needed: one more idle session would not have fitted.
    expect(bytes(feed) + bytes({ name: title, state: "idle", since: Date.parse(CREATED) })).toBeGreaterThan(
      MAX_FEED_BYTES,
    );
  });

  it("then drops busy ones, and waiting ones last", () => {
    const title = "ż".repeat(80);
    const states = ["attention", "busy", "idle"] as const;
    const run = (count: number) => {
      const sessions = Array.from({ length: count }, (_, i) => session(`s${i}`, "alpha", { title }));
      const settled = sessions.map((s, i) => ({ sessionId: s.id, state: states[i % 3], since: i }));
      const feed = buildFeed({ sessions, settled, order: asGiven, sentAt: 0 });
      expect(bytes(feed)).toBeLessThanOrEqual(MAX_FEED_BYTES);
      const sent = feed.projects.flatMap((p) => p.sessions);
      expect(feed.omitted).toBe(count - sent.length);
      return states.map((state) => sent.filter((s) => s.state === state).length);
    };
    const [waiting, busy, idle] = run(600);
    expect([waiting, idle]).toEqual([200, 0]);
    expect(busy).toBeGreaterThan(0);
    expect(busy).toBeLessThan(200);
    const [waitingOnly, ...others] = run(3000);
    expect(waitingOnly).toBeGreaterThan(200);
    expect(others).toEqual([0, 0]);
  });

  it("has no omitted field and no project when there is no session", () => {
    expect(buildFeed({ sessions: [], settled: [], order: asGiven, sentAt: 1 })).toEqual({
      v: 1,
      sentAt: 1,
      projects: [],
    });
  });
});

describe("project order", () => {
  const project = (name: string, group: string | null = null, kind: "project" | "research" | "knowledge" = "project") => ({
    name,
    group,
    kind,
  });

  it("follows the saved sidebar order, then the alphabet", () => {
    const saved = { top: ["p:zeta", "g:tools", "p:closed"], groups: { tools: ["wrench", "hammer"] } };
    expect(
      orderProjects(
        [project("alpha"), project("hammer", "tools"), project("anvil", "tools"), project("wrench", "tools"), project("zeta")],
        saved,
      ),
    ).toEqual(["zeta", "wrench", "hammer", "anvil", "alpha"]);
  });

  it("puts a group's wiki first in it, and the Research section last", () => {
    expect(
      orderProjects(
        [
          project("a-study", "tools", "research"),
          project("a-wiki", null, "knowledge"),
          project("hammer", "tools"),
          project("tools-wiki", "tools", "knowledge"),
          project("zeta"),
        ],
        { top: [], groups: {} },
      ),
    ).toEqual(["tools-wiki", "hammer", "zeta", "a-wiki", "a-study"]);
  });
});
