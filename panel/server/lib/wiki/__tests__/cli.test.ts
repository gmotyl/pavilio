import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";

import { loadConfig } from "../../../config";
import { machineId } from "../../hostname";
import { preferencesPathFor } from "../../preferencesPath";
import { main, readProcessStdin, type CliDeps } from "../cli";
import { hashRecord } from "../ledger";
import type { FetchLike } from "../project";

const REGISTRY = [
  "| Project | Type | Path |",
  "| ------- | ---- | ---- |",
  "| demo | private | `<root>/projects/demo/` |",
  "",
].join("\n");

let root = "";
let project = "";

function write(rel: string, text: string) {
  const abs = join(project, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}

const noFetch: FetchLike = async () => {
  throw new Error("fetch must not be called");
};

/** Run `main` in-process and capture its single JSON line and stderr. */
async function cli(argv: string[], extra: Partial<CliDeps> = {}) {
  let out = "";
  let err = "";
  const code = await main(argv, {
    stdout: { write: (s: string) => (out += s) },
    stderr: { write: (s: string) => (err += s) },
    cwd: root,
    env: {},
    workspaceRoot: root,
    fetch: noFetch,
    ...extra,
  });
  expect(out.trim().split("\n")).toHaveLength(1);
  return { code, json: JSON.parse(out), stderr: err };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wiki-cli-"));
  project = join(root, "projects", "demo");
  writeFileSync(join(root, ".projects.local.md"), REGISTRY);
  write("notes/2026-10-01_1000_kickoff.md", "# kickoff\n");
  const source = (concept: string) =>
    `---\ntype: source\ndescription: d\nconcepts: [${concept}]\nentities: [greg]\n---\nbody [[wiki/concepts/speech]]\n`;
  write("wiki/sources/a.md", source("speech"));
  write("wiki/sources/b.md", source("speech"));
  write("wiki/concepts/speech.md", "---\ntype: concept\ndescription: Speech\n---\nbody\n");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("wiki cli", () => {
  it("dispatches each command and prints json", async () => {
    expect(await cli(["project", "--name", "demo"])).toMatchObject({ code: 0, json: { project: "demo", via: "arg" } });
    expect(await cli(["project", "--cwd", join(project, "notes")])).toMatchObject({
      code: 0,
      json: { project: "demo", via: "cwd" },
    });
    const asked = await cli(["project", "--name", "nope"]);
    expect(asked.code).toBe(2);
    expect(asked.json).toMatchObject({ ask: true });
    expect(typeof asked.json.reason).toBe("string");

    const hash = hashRecord("# kickoff\n");
    const pending = await cli(["pending", "demo"]);
    expect(pending).toMatchObject({ code: 0 });
    expect(pending.json.pending).toEqual([{ path: "notes/2026-10-01_1000_kickoff.md", hash, status: "new" }]);
    expect((await cli(["pending", "demo", "--only", "notes/missing.md"])).json).toEqual({ pending: [] });

    expect(await cli(["record", "demo", "notes/2026-10-01_1000_kickoff.md", hash])).toMatchObject({
      code: 0,
      json: { ok: true },
    });
    expect((await cli(["pending", "demo"])).json).toEqual({ pending: [] });

    expect((await cli(["lock", "take", "demo", "--session", "s1"])).json).toEqual({ held: true, takenOver: false });
    expect((await cli(["lock", "take", "demo", "--session", "s2"])).json).toEqual({ held: false, takenOver: false });
    expect((await cli(["lock", "release", "demo", "--session", "s1"])).json).toEqual({
      held: false,
      takenOver: false,
      released: true,
    });

    const mentions = await cli(["mentions", "demo", "--touched", "concepts/speech,greg"]);
    expect(mentions.code).toBe(0);
    expect(mentions.json.slugs["concepts/speech"]).toEqual(["sources/a.md", "sources/b.md"]);
    expect(mentions.json.qualifying).toEqual(["concepts/speech"]);
    expect(mentions.stderr).toMatch(/"greg" is not namespaced/);

    const backlog = await cli(["backlog", "demo", "--touched", "concepts/speech"]);
    expect(backlog.code).toBe(0);
    expect(backlog.json).toEqual({
      create: {},
      update: { "concepts/speech": ["wiki/sources/a.md", "wiki/sources/b.md"] },
      waiting: [],
    });

    const index = await cli(["index", "demo"]);
    expect(index.code).toBe(0);
    expect(index.json.written).toContain("index.md");
    expect(index.json.removed).toEqual([]);
    expect(existsSync(join(project, "wiki", "index.md"))).toBe(true);
    write("wiki/sources/untyped.md", "no frontmatter\n");
    const failed = await cli(["index", "demo"]);
    expect(failed).toMatchObject({ code: 1, json: { page: "sources/untyped.md" } });
    expect(typeof failed.json.error).toBe("string");

    const lint = await cli(["lint", "demo"]);
    expect(lint.code).toBe(0);
    expect(Object.keys(lint.json).sort()).toEqual(["broken", "codeIdentifiers", "diagrams", "malformed", "missingUrl", "orphans", "stale", "untyped"]);

    await loadConfig();
    mkdirSync(join(root, ".pavilio", "preferences"), { recursive: true });
    writeFileSync(preferencesPathFor(root, machineId()), JSON.stringify({ "wiki.writerModel": "sonnet", "wiki.sessionStartIngest": false }));
    const config = await cli(["config"]);
    expect(config.code).toBe(0);
    // A foreign workspace root reads its own preferences document.
    expect(config.json).toEqual({ sessionStartIngest: false, writerModel: "sonnet", searchMinPages: 300 });

    const words = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ");
    const html = `<html><head><title>An Article</title></head><body><article><h1>An Article</h1><p>${words}</p></article></body></html>`;
    const fetchHtml: FetchLike = async () => new Response(html, { headers: { "content-type": "text/html" } });
    const article = await cli(["fetch-article", "demo", "https://example.com/a"], { fetch: fetchHtml });
    expect(article.code).toBe(0);
    expect(article.json.title).toBe("An Article");
    expect(article.json.raw).toMatch(/^raw\/.+\.md$/);
    expect(readFileSync(join(project, "wiki", article.json.raw), "utf8")).toContain("word399");

    const clone = await cli(["clone-repo", "demo", "not a repo url"]);
    expect(clone.code).toBe(1);
    expect(typeof clone.json.error).toBe("string");

    // `<p>` must be a plain, existing project dir.
    for (const bad of ["../demo", "demo/wiki", "missing"]) {
      const res = await cli(["lint", bad]);
      expect(res.code).toBe(1);
      expect(typeof res.json.error).toBe("string");
    }
  });

  it("cli panel-link prints the link", async () => {
    expect(await cli(["panel-link", "demo/wiki/sources/a.md"])).toMatchObject({
      code: 0,
      json: { link: "/project/demo/wiki?file=demo%2Fwiki%2Fsources%2Fa.md" },
    });
    expect(await cli(["panel-link", "demo/PROJECT.md"])).toMatchObject({
      code: 0,
      json: { link: "/view/demo/PROJECT.md" },
    });
    const missing = await cli(["panel-link"]);
    expect(missing.code).toBe(1);
    expect(missing.json).toEqual({ error: "expected panel-link <projects-relative path>" });
    // The usage names every route kind the command can print.
    const usage = missing.stderr.slice(missing.stderr.indexOf("  panel-link <path>"), missing.stderr.indexOf("  pending <p>"));
    expect(usage).toContain("/project/<p>/<section>?file=…");
    expect(usage).toContain("/project/<p>/wiki?file=…");
    expect(usage).toContain("/view/…");
  });

  it("cli panel-link sends a note to its Notes tab", async () => {
    expect(await cli(["panel-link", "demo/notes/2026-10-01_1000_kickoff.md"])).toMatchObject({
      code: 0,
      json: { link: "/project/demo/notes?file=demo%2Fnotes%2F2026-10-01_1000_kickoff.md" },
    });
  });

  it("panel-link strips a leading projects/ for a wiki page", async () => {
    expect(await cli(["panel-link", "projects/knowledge/wiki/entities/android.md"])).toMatchObject({
      code: 0,
      json: { link: "/project/knowledge/wiki?file=knowledge%2Fwiki%2Fentities%2Fandroid.md" },
    });
  });

  it("panel-link strips a leading projects/ for a section file", async () => {
    expect(await cli(["panel-link", "projects/pavilio/progress/x.md"])).toMatchObject({
      code: 0,
      json: { link: "/project/pavilio/progress?file=pavilio%2Fprogress%2Fx.md" },
    });
  });

  it("panel-link links an archived project file to the project tab", async () => {
    expect(await cli(["panel-link", "projects/archived/my-app/notes/x.md"])).toMatchObject({
      code: 0,
      json: { link: "/project/my-app/notes?file=archived%2Fmy-app%2Fnotes%2Fx.md" },
    });
  });

  it("panel-link leaves projects/ mid-path untouched", async () => {
    expect(await cli(["panel-link", "pavilio/notes/projects/x.md"])).toMatchObject({
      code: 0,
      json: { link: "/project/pavilio/notes?file=pavilio%2Fnotes%2Fprojects%2Fx.md" },
    });
  });

  it("panel-link keeps a projectsDir-relative path as is", async () => {
    expect(await cli(["panel-link", "knowledge/wiki/entities/android.md"])).toMatchObject({
      code: 0,
      json: { link: "/project/knowledge/wiki?file=knowledge%2Fwiki%2Fentities%2Fandroid.md" },
    });
    expect(await cli(["panel-link", "pavilio/progress/x.md"])).toMatchObject({
      code: 0,
      json: { link: "/project/pavilio/progress?file=pavilio%2Fprogress%2Fx.md" },
    });
  });

  it("cli project reports the project kind", async () => {
    expect(await cli(["project", "--name", "demo"])).toMatchObject({
      code: 0,
      json: { project: "demo", via: "arg", kind: "project" },
    });
    write("PROJECT.md", "---\nkind: research\n---\n# Demo\n");
    expect(await cli(["project", "--name", "demo"])).toEqual({
      code: 0,
      json: { project: "demo", via: "arg", kind: "research" },
      stderr: "",
    });
  });

  it("cli targets prints the map", async () => {
    mkdirSync(join(root, "projects/knowledge"), { recursive: true });
    writeFileSync(join(root, "projects/knowledge/PROJECT.md"), "---\nkind: knowledge\n---\n");
    mkdirSync(join(root, "projects/northwind-wiki"), { recursive: true });
    writeFileSync(join(root, "projects/northwind-wiki/PROJECT.md"), "---\nkind: knowledge\ngroup: northwind\n---\n");
    expect(await cli(["targets"])).toMatchObject({
      code: 0,
      json: { global: "knowledge", groups: { northwind: "northwind-wiki" } },
    });
    mkdirSync(join(root, "projects/northwind-kb"), { recursive: true });
    writeFileSync(join(root, "projects/northwind-kb/PROJECT.md"), "---\nkind: knowledge\ngroup: northwind\n---\n");
    expect(await cli(["targets"])).toMatchObject({
      code: 1,
      json: { error: "ambiguous knowledge target: northwind-kb, northwind-wiki" },
    });
  });

  it("cli dispatches the harvest commands", async () => {
    for (const [name, card] of [
      ["knowledge", "---\nkind: knowledge\n---\n"],
      ["northwind-wiki", "---\nkind: knowledge\ngroup: northwind\n---\n"],
    ]) {
      mkdirSync(join(root, "projects", name), { recursive: true });
      writeFileSync(join(root, "projects", name, "PROJECT.md"), card);
    }
    write("wiki/open-questions.md", "## Gaps\n- g\n\n## Knowledge candidates\n- 2026-10-20 — one (from [[wiki/sources/a]])\n- 2026-10-20 — two\n");
    const listed = await cli(["candidates"]);
    expect(listed.code).toBe(0);
    expect(listed.json.items).toHaveLength(2);
    expect(listed.json.items[0]).toMatchObject({ project: "demo", text: "one", date: "2026-10-20", source: "wiki/sources/a" });

    const idsFile = join(root, "ids.json");
    writeFileSync(idsFile, JSON.stringify([listed.json.items[1].id]));
    expect(await cli(["clear-candidates", "--ids", "ids.json"])).toMatchObject({ code: 0, json: { removed: 1 } });
    expect(readFileSync(join(project, "wiki/open-questions.md"), "utf8")).toBe(
      "## Gaps\n- g\n\n## Knowledge candidates\n- 2026-10-20 — one (from [[wiki/sources/a]])\n",
    );
    expect((await cli(["clear-candidates"])).code).toBe(1);

    expect(await cli(["backlink", "demo", "wiki/sources/a.md", "wiki/concepts/vitest"])).toMatchObject({
      code: 0,
      json: { added: true },
    });
    expect(await cli(["backlink", "demo", "wiki/sources/a.md", "wiki/concepts/vitest"])).toMatchObject({
      json: { added: false },
    });
    expect((await cli(["backlink", "demo", "../escape.md", "wiki/concepts/vitest"])).code).toBe(1);
    expect(await cli(["backlink", "demo", "wiki/sources/a.md", "northwind-wiki:wiki/concepts/vat"])).toMatchObject({
      code: 0,
      json: { added: true },
    });
    expect(readFileSync(join(project, "wiki/sources/a.md"), "utf8")).toContain("- [[northwind-wiki:wiki/concepts/vat]]\n");
    expect((await cli(["backlink", "demo", "wiki/sources/a.md", "../x:wiki/concepts/vat"])).code).toBe(1);
    expect(await cli(["backlink", "demo", "wiki/sources/a.md", "demo:wiki/concepts/vat"])).toMatchObject({
      code: 1,
      json: { error: expect.stringMatching(/not a knowledge target/) },
    });
    expect(await cli(["backlink", "--keep", "demo", "wiki/sources/a.md", "demo:wiki/concepts/vat"])).toMatchObject({
      code: 0,
      json: { added: true },
    });
    expect(await cli(["backlink", "demo", "wiki/sources/a.md", "demo:wiki/concepts/vat", "--keep"])).toMatchObject({
      code: 0,
      json: { added: false },
    });
    expect(readFileSync(join(project, "wiki/sources/a.md"), "utf8")).toContain("- [[demo:wiki/concepts/vat]]\n");
    expect((await cli(["backlink", "--keep", "demo", "wiki/sources/a.md", "../x:wiki/concepts/vat"])).code).toBe(1);
    expect((await cli(["backlink", "--keep=yes", "demo", "wiki/sources/a.md", "wiki/concepts/vat"])).code).toBe(1);

    const status = await cli(["harvest-status"], { now: () => new Date(2026, 9, 22) });
    expect(status).toMatchObject({ code: 0, json: { lastRun: null, daysAgo: null, waiting: 1, waitingGroup: 0 } });
  });

  it("cli contradictions prints count json", async () => {
    expect(await cli(["contradictions", "demo"])).toMatchObject({ code: 0, json: { count: 0, items: [] } });
    write(
      "wiki/open-questions.md",
      "## Gaps\n- g\n\n## Contradictions\n- 2026-12-01 — [[wiki/concepts/x]] says A, [[wiki/sources/y]] says B. (ingest)\n  - detail\n- 2026-12-02 — two\n",
    );
    const listed = await cli(["contradictions", "demo"]);
    expect(listed).toMatchObject({ code: 0, json: { count: 2 } });
    expect(listed.json.items[1]).toMatchObject({ date: "2026-12-02", text: "two" });

    const removed = await cli(["contradictions", "demo", "--remove", listed.json.items[0].id]);
    expect(removed).toMatchObject({ code: 0, json: { removed: true } });
    expect(readFileSync(join(project, "wiki/open-questions.md"), "utf8")).toBe(
      "## Gaps\n- g\n\n## Contradictions\n- 2026-12-02 — two\n",
    );
    expect(await cli(["contradictions", "demo", "--remove", "nope"])).toMatchObject({ code: 0, json: { removed: false } });
    expect((await cli(["contradictions"])).code).toBe(1);
    expect((await cli(["contradictions", "missing"])).code).toBe(1);
  });

  it("pending takes --only more than once", async () => {
    write("notes/2026-10-02_1000_retro.md", "# retro\n");
    const res = await cli([
      "pending", "demo",
      "--only", "notes/2026-10-01_1000_kickoff.md",
      "--only=notes/2026-10-02_1000_retro.md",
    ]);
    expect(res.code).toBe(0);
    expect(res.json.pending.map((p: { path: string }) => p.path)).toEqual([
      "notes/2026-10-01_1000_kickoff.md",
      "notes/2026-10-02_1000_retro.md",
    ]);
  });

  it("rewrite requires only", async () => {
    const note = "notes/2026-10-01_1000_kickoff.md";
    const hash = (await cli(["pending", "demo", "--only", note])).json.pending[0].hash;
    expect((await cli(["record", "demo", note, hash])).code).toBe(0);
    expect((await cli(["pending", "demo", "--only", note])).json).toEqual({ pending: [] });
    expect(await cli(["pending", "demo", "--only", note, "--rewrite"])).toMatchObject({
      code: 0,
      json: { pending: [{ path: note, hash, status: "changed" }] },
    });

    const res = await cli(["pending", "demo", "--rewrite"]);
    expect(res.code).toBe(1);
    expect(res.json).toEqual({ error: "--rewrite needs --only" });
  });

  it("rejects a repeated single-value flag instead of keeping the last", async () => {
    const res = await cli(["project", "--name", "demo", "--name", "other"]);
    expect(res.code).toBe(1);
    expect(res.json.error).toMatch(/--name given more than once/);
  });

  it("fails on an unknown command", async () => {
    const res = await cli(["frobnicate"]);
    expect(res.code).toBe(1);
    expect(res.json).toEqual({ error: "unknown command: frobnicate" });
    expect(res.stderr).toMatch(/^usage: scripts\/wiki/);

    const missing = await cli([]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toMatch(/usage:/);
  });

  describe("save-atlassian", () => {
    const PAGE = "https://acme.atlassian.net/wiki/spaces/ENG/pages/123456/Runbook";
    const body = Array.from({ length: 80 }, (_, i) => `step${i}`).join(" ");
    const stdin = (text: string): Partial<CliDeps> => ({ readStdin: async () => text });

    it("save-atlassian writes the raw from stdin and prints the receipt", async () => {
      const res = await cli(["save-atlassian", "demo", PAGE, "--title", "Runbook"], stdin(body));
      expect(res).toMatchObject({ code: 0, json: { raw: "raw/confluence-123456-runbook.md", title: "Runbook" } });
      expect(res.json.warning).toBeUndefined();
      expect(res.json.error).toBeUndefined();
      const text = readFileSync(join(project, "wiki", res.json.raw), "utf8");
      expect(text).toContain("# Runbook");
      expect(text.endsWith(body)).toBe(true);
    });

    it("save-atlassian passes repeated --meta pairs", async () => {
      const res = await cli(
        ["save-atlassian", "demo", "https://acme.atlassian.net/browse/ENG-7", "--title", "Bug",
          "--meta", "status=Done", "--meta=assignee=Greg = owner"],
        stdin(body),
      );
      expect(res).toMatchObject({ code: 0, json: { raw: "raw/jira-ENG-7.md" } });
      const text = readFileSync(join(project, "wiki", res.json.raw), "utf8");
      expect(text).toContain("- status: Done\n- assignee: Greg = owner\n");

      for (const pair of ["status", "=x", " =x"]) {
        const bad = await cli(
          ["save-atlassian", "demo", "https://acme.atlassian.net/browse/ENG-7", "--title", "Bug", "--meta", pair],
          stdin(body),
        );
        expect(bad.code, pair).toBe(1);
        expect(bad.json.error, pair).toMatch(/--meta/);
      }
    });

    it("save-atlassian refuses a repeated --meta key", async () => {
      const res = await cli(
        ["save-atlassian", "demo", "https://acme.atlassian.net/browse/ENG-7", "--title", "Bug",
          "--meta", "z=1", "--meta", "z=2"],
        stdin(body),
      );
      expect(res.code).toBe(1);
      expect(res.json.error).toMatch(/--meta key "z" given more than once/);
      expect(existsSync(join(project, "wiki", "raw"))).toBe(false);
    });

    it("save-atlassian refuses --meta keys that only differ in whitespace", async () => {
      // The file writes the key on one line, so "a b" and "a  b" would land as the same key.
      const res = await cli(
        ["save-atlassian", "demo", "https://acme.atlassian.net/browse/ENG-7", "--title", "Bug",
          "--meta", "a b=1", "--meta", "a  b=2"],
        stdin(body),
      );
      expect(res.code).toBe(1);
      expect(res.json.error).toMatch(/--meta key "a b" given more than once/);
      expect(existsSync(join(project, "wiki", "raw"))).toBe(false);
    });

    it("save-atlassian keeps --meta in command-line order, integer-like keys included", async () => {
      const res = await cli(
        ["save-atlassian", "demo", "https://acme.atlassian.net/browse/ENG-7", "--title", "Bug",
          "--meta", "z=1", "--meta", "2=a"],
        stdin(body),
      );
      expect(res.code).toBe(0);
      const text = readFileSync(join(project, "wiki", res.json.raw), "utf8");
      expect(text).toContain("- z: 1\n- 2: a\n");
    });

    it("save-atlassian refuses a terminal stdin instead of waiting for EOF", async () => {
      const tty = { isTTY: true, [Symbol.asyncIterator]: () => { throw new Error("must not read a TTY"); } };
      const res = await cli(
        ["save-atlassian", "demo", PAGE, "--title", "Runbook"],
        { readStdin: () => readProcessStdin(tty) },
      );
      expect(res.code).toBe(1);
      expect(res.json.error).toMatch(/piped on stdin/);
      expect(res.stderr).toMatch(/usage:/);
      expect(existsSync(join(project, "wiki", "raw"))).toBe(false);
    });

    it("readProcessStdin reads a piped stream to the end as utf8", async () => {
      async function* piped() {
        yield Buffer.from("Zażółć ");
        yield "gęślą\n";
        yield Buffer.from("jaźń");
      }
      const stream = Object.assign(piped(), { isTTY: false });
      expect(await readProcessStdin(stream)).toBe("Zażółć gęślą\njaźń");
    });

    it("save-atlassian exits 2 with ask for a URL without an id", async () => {
      const res = await cli(
        ["save-atlassian", "demo", "https://acme.atlassian.net/wiki/spaces/ENG/overview", "--title", "ENG"],
        stdin(body),
      );
      expect(res.code).toBe(2);
      expect(res.json).toMatchObject({ ask: true });
      expect(res.json.reason).toMatch(/page or issue URL/);
      expect(res.json.reason).toMatch(/Atlassian MCP/);
      expect(existsSync(join(project, "wiki", "raw"))).toBe(false);
    });

    it("save-atlassian exits 1 with warning on a login stub", async () => {
      const res = await cli(
        ["save-atlassian", "demo", PAGE, "--title", "Runbook"],
        stdin("Log in to continue with your Atlassian account"),
      );
      expect(res.code).toBe(1);
      expect(res.json).toMatchObject({ raw: "", title: "Runbook" });
      expect(res.json.warning).toMatch(/login marker/);
      // Exit 1 keeps the CLI-wide `{error}` contract next to the receipt's `warning`.
      expect(res.json.error).toBe(res.json.warning);
      expect(existsSync(join(project, "wiki", "raw"))).toBe(false);
    });

    it("save-atlassian exits 1 with warning on a cross-site id collision", async () => {
      const raw = join(project, "wiki", "raw");
      mkdirSync(raw, { recursive: true });
      const existing = `---\nsource_url: ${JSON.stringify("https://globex.atlassian.net/browse/ENG-7")}\n---\n\nold`;
      writeFileSync(join(raw, "jira-ENG-7.md"), existing);
      const res = await cli(
        ["save-atlassian", "demo", "https://acme.atlassian.net/browse/ENG-7", "--title", "Bug"],
        stdin(body),
      );
      expect(res.code).toBe(1);
      expect(res.json).toMatchObject({ raw: "", title: "Bug" });
      expect(res.json.warning).toMatch(/cross-site collision.*globex\.atlassian\.net.*acme\.atlassian\.net/);
      expect(res.json.error).toBe(res.json.warning);
      expect(readFileSync(join(raw, "jira-ENG-7.md"), "utf8")).toBe(existing);
    });

    it("save-atlassian requires --title", async () => {
      const res = await cli(["save-atlassian", "demo", PAGE], stdin(body));
      expect(res.code).toBe(1);
      expect(res.json.error).toMatch(/save-atlassian <p> <url> --title <t>/);
      expect(res.stderr).toMatch(/usage:/);
    });
  });
});

describe("wiki cli stats", () => {
  it("stats counts pages without indexes and raw", async () => {
    // beforeEach seeded sources/a.md, sources/b.md and concepts/speech.md: the 3 pages.
    write("wiki/index.md", "# Index\n");
    write("wiki/sources/index.md", "# Sources\n");
    write("wiki/raw/article.md", "# raw\n");
    // The ingest ledger is not a page either (walkWikiPages skips it).
    write("wiki/log.md", "# Log\n");
    write("wiki/sources/notes.txt", "not markdown\n");
    expect(await cli(["stats", "demo"])).toMatchObject({ code: 0, json: { pages: 3 } });
  });

  it("stats of a project without wiki is zero", async () => {
    rmSync(join(project, "wiki"), { recursive: true, force: true });
    expect(await cli(["stats", "demo"])).toMatchObject({ code: 0, json: { pages: 0 } });
  });
});
