import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  CheckoutRequest,
  CloneRequest,
  CommitRequest,
  FetchRequest,
  PushRequest,
  StageRequest,
} from "../git";

/**
 * Each schema replaces a hand-written check in `server/routes/git.ts`. The
 * route answers `400 { error: <first issue's message> }`, so a rejected body
 * must fail with the exact message the old check sent first.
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

describe("git request schemas", () => {
  it("StageRequest keeps the stage route's accept/reject set and messages", () => {
    expectAccepts(StageRequest, [
      { files: [] },
      { files: ["a.txt", "dir/b c.md", "-A"] },
      { files: ["a.txt"], repo: "/srv/repo" },
      { files: ["a.txt"], repo: "" },
    ]);
    expectRejects(
      StageRequest,
      [
        undefined,
        {},
        [],
        { files: "a.txt" },
        { files: null },
        { files: [""] },
        { files: ["a", "b\0c"] },
        { files: [1] },
        // files is checked before repo
        { files: "x", repo: 1 },
      ],
      "files array required",
    );
    expect(StageRequest.parse({ files: ["a"], repo: "r", extra: 1 })).toEqual({ files: ["a"], repo: "r" });
  });

  it("CommitRequest keeps the commit route's accept/reject set and messages", () => {
    expectAccepts(CommitRequest, [{ message: "m" }, { message: "feat: x\n\nbody", repo: "/srv/repo" }]);
    expectRejects(
      CommitRequest,
      [undefined, {}, [], { message: "" }, { message: 1 }, { message: null }, { message: "a\0b" }, { message: "", repo: 1 }],
      "message required",
    );
  });

  describe("every other git request schema keeps its route's accept/reject set and messages", () => {
    it("PushRequest keeps the push route's accept/reject set and messages", () => {
      // `req.body || {}`: no body at all pushes the workspace repo.
      expectAccepts(PushRequest, [undefined, {}, { repo: "/srv/repo" }, { repo: "" }]);
      expectRejects(PushRequest, [{ repo: 1 }, { repo: null }], "repo must be a string");
      expectRejects(PushRequest, [null, [], "x", 1], "request body must be an object");
    });

    it("FetchRequest keeps the fetch route's accept/reject set and messages", () => {
      expectAccepts(FetchRequest, [undefined, {}, { repo: "/srv/repo" }, { repo: "" }]);
      expectRejects(FetchRequest, [{ repo: 1 }, { repo: null }], "repo must be a string");
      expectRejects(FetchRequest, [null, [], "x", 1], "request body must be an object");
    });

    it("CloneRequest keeps the clone route's accept/reject set and messages", () => {
      expectAccepts(CloneRequest, [{ project: "alpha", repo: "skills", path: "~/git/skills" }]);
      expectRejects(
        CloneRequest,
        [
          undefined,
          {},
          [],
          { project: "alpha" },
          { project: "alpha", repo: "skills" },
          { project: "", repo: "skills", path: "/p" },
          { project: "alpha", repo: 1, path: "/p" },
          { project: "alpha", repo: "skills", path: "" },
        ],
        "project, repo and path required",
      );
    });

    it("CheckoutRequest keeps the checkout route's accept/reject set and messages", () => {
      expectAccepts(CheckoutRequest, [
        { branch: "main" },
        { branch: "feat/x", repo: "/srv/repo" },
        { branch: "origin/feat/b", track: true },
        { branch: "x$(touch pwned)" },
      ]);
      // Only `track === true` tracks; any other value was ignored, never rejected.
      expect(CheckoutRequest.parse({ branch: "b", track: "yes" }).track).not.toBe(true);
      expect(CheckoutRequest.parse({ branch: "b", track: true }).track).toBe(true);
      expectRejects(CheckoutRequest, [undefined, {}, [], { branch: "" }, { branch: 1 }, { branch: null }], "branch parameter required");
      expectRejects(
        CheckoutRequest,
        [{ branch: "--orphan=x" }, { branch: "-b" }, { branch: "a\0b" }, { branch: "-x", track: true }, { branch: "-x", repo: 1 }],
        (body) => `invalid branch: ${body.branch}`,
      );
    });
  });
});
