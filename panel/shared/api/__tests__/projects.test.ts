import { describe, expect, it } from "vitest";
import { z } from "zod";
import * as markContract from "../projects/mark";
import * as mockupsContract from "../projects/mockups";
import * as projectsContract from "../projects/projects";
import * as qaContract from "../projects/qa";
import * as scriptsContract from "../projects/scripts";
import {
  CreateProjectRequest,
  DefaultTerminalUserRequest,
  RenameGroupRequest,
  SetGroupRequest,
} from "../projects/projects";

/**
 * Each schema replaces a hand-written check in a `/api/projects/…` handler.
 * The route answers `400 { error: <first issue's message> }`, so a rejected
 * body must fail with the exact message the old check sent first.
 */
function firstError(schema: z.ZodType, body: unknown): string | undefined {
  const result = schema.safeParse(body);
  return result.success ? undefined : result.error.issues[0]?.message;
}

function expectAccepts(schema: z.ZodType, bodies: unknown[]): void {
  for (const body of bodies) expect(schema.safeParse(body).success, JSON.stringify(body)).toBe(true);
}

function expectRejects(schema: z.ZodType, bodies: unknown[], message: string | ((body: any) => string)): void {
  for (const body of bodies) {
    const expected = typeof message === "string" ? message : message(body);
    expect(firstError(schema, body), JSON.stringify(body)).toBe(expected);
  }
}

describe("projects request schemas", () => {
  it("CreateProjectRequest applies the shared slug rules with the old messages", () => {
    expectAccepts(CreateProjectRequest, [
      { title: "My Project", kind: "project" },
      { title: "Łódź Ünïcode", kind: "research", topic: "tts engines" },
      { title: "x", kind: "project", topic: "" },
      { title: "x", kind: "project", topic: "   " },
      { title: "v1.2_beta", kind: "project" },
    ]);
    expect(CreateProjectRequest.parse({ title: "a", kind: "project", extra: 1 })).toEqual({
      title: "a",
      kind: "project",
    });

    // title, then kind, then topic's type, then the slug, then research's topic.
    expectRejects(
      CreateProjectRequest,
      [undefined, null, {}, [], "x", { title: 1 }, { title: null, kind: "project" }, { title: 1, kind: "knowledge", topic: 1 }],
      "title must be a string",
    );
    expectRejects(
      CreateProjectRequest,
      [{ title: "a" }, { title: "a", kind: "knowledge" }, { title: "a", kind: 1, topic: 1 }, { title: "!!!", kind: "x" }],
      'kind must be "project" or "research"',
    );
    expectRejects(
      CreateProjectRequest,
      [
        { title: "a", kind: "project", topic: null },
        { title: "a", kind: "research", topic: 1 },
        { title: "!!!", kind: "project", topic: ["t"] },
      ],
      "topic must be a string",
    );
    expectRejects(
      CreateProjectRequest,
      [
        { title: "", kind: "project" },
        { title: "!!!", kind: "project" },
        { title: "Archived", kind: "project" },
        { title: "Default terminal users", kind: "project" },
        { title: "---", kind: "research" },
      ],
      (body) => `no valid project name from title ${JSON.stringify(body.title)}`,
    );
    expectRejects(
      CreateProjectRequest,
      [
        { title: "a", kind: "research" },
        { title: "a", kind: "research", topic: "" },
        { title: "a", kind: "research", topic: " \t " },
      ],
      "a topic is required for research projects",
    );
  });

  it("group and groups/rename schemas keep their accept/reject set and messages", () => {
    const GROUP = "group must be null or a single-line string of at most 64 chars";
    expectAccepts(SetGroupRequest, [{ group: null }, { group: "" }, { group: "x".repeat(64) }]);
    expect(SetGroupRequest.parse({ group: "  work \t" })).toEqual({ group: "work" });
    expect(SetGroupRequest.parse({ group: "   " })).toEqual({ group: null });
    expect(SetGroupRequest.parse({ group: ` ${"x".repeat(64)} ` })).toEqual({ group: "x".repeat(64) });
    expectRejects(
      SetGroupRequest,
      [undefined, null, {}, [], { group: 1 }, { group: ["a"] }, { group: "a\nb" }, { group: "a\r" }, { group: "x".repeat(65) }],
      GROUP,
    );

    const RENAME = "from and to must be non-empty single-line strings of at most 64 chars";
    expectAccepts(RenameGroupRequest, [{ from: "a", to: "b" }, { from: "a", to: "a" }]);
    expect(RenameGroupRequest.parse({ from: " a ", to: "b c ", x: 1 })).toEqual({ from: "a", to: "b c" });
    expectRejects(
      RenameGroupRequest,
      [
        undefined,
        {},
        [],
        { from: "a" },
        { to: "a" },
        { from: null, to: "a" },
        { from: "a", to: null },
        { from: "", to: "a" },
        { from: "a", to: "  " },
        { from: 1, to: "a" },
        { from: "a\nb", to: "a" },
        { from: "a", to: "x".repeat(65) },
      ],
      RENAME,
    );
  });

  it("default-terminal-user schema keeps its accept/reject set and messages", () => {
    // Any string parses; whether it names an OS user is the handler's check, same message.
    expectAccepts(DefaultTerminalUserRequest, [{ username: "greg" }, { username: "" }, { username: "x", extra: 1 }]);
    expectRejects(
      DefaultTerminalUserRequest,
      [undefined, null, {}, [], { username: 1 }, { username: null }, { username: ["greg"] }],
      "Unknown OS user",
    );
  });

  it("mark, qa, scripts-run and mockup-inspect schemas keep their accept/reject set and messages", () => {
    // None of these routes reads a JSON body: mark PUT and mockup inspect/import are multipart
    // (multer keeps their checks), qa DELETE and scripts run take only path params. So the
    // contract has no request schema for them — the only zod schemas under /api/projects are
    // the four JSON-body ones above.
    const schemas = (mod: Record<string, unknown>) =>
      Object.entries(mod)
        .filter(([, v]) => v instanceof z.ZodType)
        .map(([k]) => k)
        .sort();
    expect(schemas(projectsContract)).toEqual([
      "CreateProjectRequest",
      "DefaultTerminalUserRequest",
      "RenameGroupRequest",
      "SetGroupRequest",
    ]);
    expect(schemas(markContract)).toEqual([]);
    expect(schemas(qaContract)).toEqual([]);
    expect(schemas(scriptsContract)).toEqual([]);
    expect(schemas(mockupsContract)).toEqual([]);
  });
});
