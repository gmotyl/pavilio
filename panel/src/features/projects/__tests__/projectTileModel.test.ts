import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActivityState } from "../../terminal/useTerminalActivityChannel";
import type { SessionMeta } from "../../terminal/useTerminalSessions";
import { buildProjectTiles, waitedFor } from "../projectTileModel";

const session = (id: string, project = "tailspin", title?: string): SessionMeta => ({
  id,
  name: `${id}-name`,
  project,
  cwd: "/",
  pid: 1,
  createdAt: "2026-01-02T03:04:05Z",
  title,
});

function build(
  sessions: SessionMeta[],
  states: Record<string, ActivityState> = {},
  since: Record<string, number> = {},
  order = ["tailspin", "northwind"],
) {
  return buildProjectTiles({
    sessions,
    activityOf: (id) => states[id] ?? "idle",
    attentionSince: (id) => since[id] ?? null,
    order,
  });
}

describe("project tiles", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("names the longest-waiting session and counts the others", () => {
    const sessions = [session("a"), session("b", "tailspin", "  Fix the\nparser "), session("c")];
    const tiles = build(sessions, { a: "attention", b: "attention", c: "busy" }, { a: 200, b: 100 });
    expect(tiles).toEqual([
      {
        project: "tailspin",
        dots: [
          { sessionId: "a", state: "attention" },
          { sessionId: "b", state: "attention" },
          { sessionId: "c", state: "busy" },
        ],
        line: { kind: "waiting", sessionId: "b", name: "Fix the parser", since: 100, more: 1 },
      },
    ]);
  });

  it("keeps the dots in session order when a later session waits", () => {
    const [tile] = build([session("a"), session("b"), session("c")], { b: "busy", c: "attention" }, { c: 100 });
    expect(tile.dots.map((dot) => dot.sessionId)).toEqual(["a", "b", "c"]);
  });

  it("breaks a tie by session order", () => {
    const [tile] = build([session("b"), session("a")], { a: "attention", b: "attention" }, { a: 100, b: 100 });
    expect(tile.line).toMatchObject({ sessionId: "b", since: 100 });
  });

  it("ranks an unknown start last and gives it no time", () => {
    const states = { a: "attention", b: "attention" } as const;
    const sessions = [session("a"), session("b")];
    expect(build(sessions, states, { b: 100 })[0].line).toMatchObject({ sessionId: "b", since: 100, more: 1 });
    expect(build(sessions, states, { a: 100 })[0].line).toMatchObject({ sessionId: "a", since: 100, more: 1 });
    expect(build(sessions, states)[0].line).toEqual({
      kind: "waiting",
      sessionId: "a",
      name: "a-name",
      since: null,
      more: 1,
    });
  });

  it("counts busy sessions when none waits", () => {
    const [tile] = build([session("a"), session("b"), session("c")], { a: "busy", c: "busy" });
    expect(tile.line).toEqual({ kind: "working", count: 2 });
  });

  it("reads idle when all are idle", () => {
    expect(build([session("a"), session("b")])[0].line).toEqual({ kind: "idle" });
  });

  it("follows the given project order whatever the states", () => {
    const sessions = [session("a", "northwind"), session("b", "tailspin"), session("c", "northwind")];
    const order = ["tailspin", "closed", "northwind"];
    for (const states of [{}, { a: "attention" }, { b: "busy", c: "attention" }] as Record<string, ActivityState>[]) {
      expect(build(sessions, states, {}, order).map((t) => t.project)).toEqual(["tailspin", "northwind"]);
    }
  });

  it("puts a project missing from the order last", () => {
    const sessions = [session("a", "unlisted"), session("b", "northwind"), session("c", "tailspin")];
    expect(build(sessions).map((t) => t.project)).toEqual(["tailspin", "northwind", "unlisted"]);
  });

  it("formats waits like the PhoneBox widget", () => {
    const html = readFileSync(resolve(__dirname, "../../../../server/lib/phonebox/widget.html"), "utf8");
    const source = /function waited\(since\) \{[\s\S]*?\n {2}\}/.exec(html)?.[0];
    const widgetWaited = new Function(`return (${source})`)() as (since: number) => string;

    const MIN = 60_000;
    const HOUR = 60 * MIN;
    const now = 100 * 24 * HOUR;
    vi.spyOn(Date, "now").mockReturnValue(now);
    const cases: [number, string][] = [
      [-MIN, "<1 min"],
      [MIN - 1, "<1 min"],
      [MIN, "1 min"],
      [HOUR - 1, "59 min"],
      [HOUR, "1 h"],
      [48 * HOUR - 1, "47 h"],
      [48 * HOUR, "2 d"],
      [80 * HOUR, "3 d"],
    ];
    for (const [wait, text] of cases) {
      expect(waitedFor(now - wait, now)).toBe(text);
      expect(widgetWaited(now - wait)).toBe(text);
    }
  });
});
