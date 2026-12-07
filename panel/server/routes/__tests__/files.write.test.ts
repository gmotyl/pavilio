import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "fs";
import { join } from "path";
import { configMock, fileIndexMock, makeApp, withProjectsDir } from "../../test-kit";

const projects = withProjectsDir("pavilio-files-write-test-");

vi.mock("../../config", () => configMock(() => projects.dir()));
vi.mock("../../lib/file-index", () => fileIndexMock());

import filesRouter, { resolveCollision } from "../files";

describe("POST /api/files/write", () => {
  it("writes a new file, creating parent dirs", async () => {
    const res = await request(makeApp(filesRouter, "/api/files"))
      .post("/api/files/write")
      .send({ path: "ch/qa/REVIEW_RULES.md", content: "# rules\n" });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.path).toBe("ch/qa/REVIEW_RULES.md");
    expect(readFileSync(join(projects.dir(), "ch/qa/REVIEW_RULES.md"), "utf-8")).toBe("# rules\n");
  });

  it("overwrites an existing file", async () => {
    mkdirSync(join(projects.dir(), "ch/qa"), { recursive: true });
    writeFileSync(join(projects.dir(), "ch/qa/REVIEW_RULES.md"), "old");
    const res = await request(makeApp(filesRouter, "/api/files"))
      .post("/api/files/write")
      .send({ path: "ch/qa/REVIEW_RULES.md", content: "new" });
    expect(res.status).toBe(200);
    expect(readFileSync(join(projects.dir(), "ch/qa/REVIEW_RULES.md"), "utf-8")).toBe("new");
  });

  it("rejects path traversal", async () => {
    const res = await request(makeApp(filesRouter, "/api/files"))
      .post("/api/files/write")
      .send({ path: "../etc/evil.md", content: "x" });
    expect(res.status).toBe(403);
    expect(existsSync(join(projects.root(), "etc/evil.md"))).toBe(false);
  });

  it("rejects missing fields with 400", async () => {
    const res = await request(makeApp(filesRouter, "/api/files")).post("/api/files/write").send({ path: "ch/x.md" });
    expect(res.status).toBe(400);
  });

  it("accepts empty-string content", async () => {
    const res = await request(makeApp(filesRouter, "/api/files"))
      .post("/api/files/write")
      .send({ path: "ch/qa/REVIEW_RULES.md", content: "" });
    expect(res.status).toBe(200);
    expect(readFileSync(join(projects.dir(), "ch/qa/REVIEW_RULES.md"), "utf-8")).toBe("");
  });

  it("returns 500 when the filesystem write fails", async () => {
    // `ch/qa` is a regular file, so mkdir of it (as a dir) fails with ENOTDIR.
    mkdirSync(join(projects.dir(), "ch"), { recursive: true });
    writeFileSync(join(projects.dir(), "ch/qa"), "i am a file");
    const res = await request(makeApp(filesRouter, "/api/files"))
      .post("/api/files/write")
      .send({ path: "ch/qa/REVIEW_RULES.md", content: "x" });
    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/write failed/i);
  });
});

describe("resolveCollision", () => {
  it("returns the original name when nothing collides", () => {
    const dir = join(projects.dir(), "contoso");
    mkdirSync(dir, { recursive: true });
    const r = resolveCollision(dir, "farmer-api.md");
    expect(r?.name).toBe("farmer-api.md");
    expect(r?.renamed).toBe(false);
  });

  it("appends -1 on first collision", () => {
    const dir = join(projects.dir(), "contoso", "notes");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "farmer-api.md"), "existing");
    const r = resolveCollision(dir, "farmer-api.md");
    expect(r?.name).toBe("farmer-api-1.md");
    expect(r?.renamed).toBe(true);
  });

  it("walks the suffix chain", () => {
    const dir = join(projects.dir(), "contoso", "notes");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "farmer-api.md"), "a");
    writeFileSync(join(dir, "farmer-api-1.md"), "b");
    writeFileSync(join(dir, "farmer-api-2.md"), "c");
    const r = resolveCollision(dir, "farmer-api.md");
    expect(r?.name).toBe("farmer-api-3.md");
  });

  it("preserves extensions, including names without one", () => {
    const dir = join(projects.dir(), "contoso");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "README"), "x");
    const r = resolveCollision(dir, "README");
    expect(r?.name).toBe("README-1");
  });
});

describe("POST /api/files/move", () => {
  function seedFile(rel: string, content = "hello") {
    const abs = join(projects.dir(), rel);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, content);
    return abs;
  }
  function seedDir(rel: string) {
    const abs = join(projects.dir(), rel);
    mkdirSync(abs, { recursive: true });
    return abs;
  }

  it("moves a file from project root into a subfolder", async () => {
    seedFile("contoso/farmer-api.md", "content");
    seedDir("contoso/notes");
    const res = await request(makeApp(filesRouter, "/api/files"))
      .post("/api/files/move")
      .send({ from: "contoso/farmer-api.md", to: "contoso/notes" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      from: "contoso/farmer-api.md",
      to: "contoso/notes/farmer-api.md",
      renamed: false,
    });
    expect(existsSync(join(projects.dir(), "contoso/farmer-api.md"))).toBe(false);
    expect(readFileSync(join(projects.dir(), "contoso/notes/farmer-api.md"), "utf-8")).toBe("content");
  });

  it("supports cross-project moves", async () => {
    seedFile("contoso/farmer-api.md");
    seedDir("northwind/notes");
    const res = await request(makeApp(filesRouter, "/api/files"))
      .post("/api/files/move")
      .send({ from: "contoso/farmer-api.md", to: "northwind/notes" });
    expect(res.status).toBe(200);
    expect(res.body.to).toBe("northwind/notes/farmer-api.md");
  });

  it("appends -1 on collision", async () => {
    seedFile("contoso/farmer-api.md", "new");
    seedDir("contoso/notes");
    seedFile("contoso/notes/farmer-api.md", "existing");
    const res = await request(makeApp(filesRouter, "/api/files"))
      .post("/api/files/move")
      .send({ from: "contoso/farmer-api.md", to: "contoso/notes" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      from: "contoso/farmer-api.md",
      to: "contoso/notes/farmer-api-1.md",
      renamed: true,
    });
    expect(readFileSync(join(projects.dir(), "contoso/notes/farmer-api.md"), "utf-8")).toBe("existing");
    expect(readFileSync(join(projects.dir(), "contoso/notes/farmer-api-1.md"), "utf-8")).toBe("new");
  });

  it("rejects path traversal in `from`", async () => {
    seedDir("contoso/notes");
    const res = await request(makeApp(filesRouter, "/api/files"))
      .post("/api/files/move")
      .send({ from: "../etc/passwd", to: "contoso/notes" });
    expect(res.status).toBe(403);
  });

  it("rejects path traversal in `to`", async () => {
    seedFile("contoso/farmer-api.md");
    const res = await request(makeApp(filesRouter, "/api/files"))
      .post("/api/files/move")
      .send({ from: "contoso/farmer-api.md", to: "../tmp" });
    expect(res.status).toBe(403);
  });

  it("returns 404 when source is missing", async () => {
    seedDir("contoso/notes");
    const res = await request(makeApp(filesRouter, "/api/files"))
      .post("/api/files/move")
      .send({ from: "contoso/ghost.md", to: "contoso/notes" });
    expect(res.status).toBe(404);
  });

  it("returns 400 when source is a directory", async () => {
    seedDir("contoso/sub");
    seedDir("contoso/notes");
    const res = await request(makeApp(filesRouter, "/api/files"))
      .post("/api/files/move")
      .send({ from: "contoso/sub", to: "contoso/notes" });
    expect(res.status).toBe(400);
  });

  it("returns 404 when destination directory is missing", async () => {
    seedFile("contoso/farmer-api.md");
    const res = await request(makeApp(filesRouter, "/api/files"))
      .post("/api/files/move")
      .send({ from: "contoso/farmer-api.md", to: "contoso/ghosts" });
    expect(res.status).toBe(404);
  });

  it("returns 400 when destination is a file, not a directory", async () => {
    seedFile("contoso/farmer-api.md");
    seedFile("contoso/notes.md");
    const res = await request(makeApp(filesRouter, "/api/files"))
      .post("/api/files/move")
      .send({ from: "contoso/farmer-api.md", to: "contoso/notes.md" });
    expect(res.status).toBe(400);
  });

  it("treats same-source-and-destination-dir as a no-op", async () => {
    seedFile("contoso/notes/foo.md");
    const res = await request(makeApp(filesRouter, "/api/files"))
      .post("/api/files/move")
      .send({ from: "contoso/notes/foo.md", to: "contoso/notes" });
    expect(res.status).toBe(200);
    expect(res.body.noop).toBe(true);
    expect(res.body.to).toBe("contoso/notes/foo.md");
  });

  it("rejects missing fields with 400", async () => {
    const res = await request(makeApp(filesRouter, "/api/files")).post("/api/files/move").send({});
    expect(res.status).toBe(400);
  });
});
