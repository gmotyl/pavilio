import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readdirSync, readFileSync, statSync, utimesSync } from "fs";
import { tmpdir } from "os";
import { execFileSync } from "child_process";
import { join, dirname } from "path";

import { lintWiki } from "../lint";
import { lintDiagrams } from "../diagrams";
import { RECORDS_END, RECORDS_START } from "../records";

let root = "";

function write(rel: string, text: string) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}

const pageAt = (type: string | null, body: string, updated: string, extra = "") =>
  `---\n${type ? `type: ${type}\n` : ""}description: d\ncreated: 2026-10-01\nupdated: ${updated}\n${extra}---\n${body}`;
const page = (type: string | null, body: string, extra = "") => pageAt(type, body, "2026-10-10", extra);

/** Git isolated from the machine: no user config, no inherited repo env (hooks export GIT_DIR). */
function git(...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd: root,
    env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...gitDates },
    stdio: "pipe",
  });
}
let gitDates: Record<string, string> = {};
function commitAt(date: string, rel: string) {
  gitDates = { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  git("add", rel);
  git("commit", "-q", "-m", rel);
  gitDates = {};
}

/** Noon local time, so the local calendar date is unambiguous in every timezone. */
function setMtime(rel: string, date: string) {
  const t = new Date(`${date}T12:00:00`);
  utimesSync(join(root, rel), t, t);
}

const W = "projects/pavilio/wiki";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wiki-lint-"));
  write(`${W}/index.md`, page("index", "- [[wiki/concepts/index|Concepts]]\n"));
  write(`${W}/overview.md`, page("overview", "See [[wiki/concepts/linked]].\n"));
  write(`${W}/open-questions.md`, page("open-questions", "Nothing yet.\n"));
  write(
    `${W}/concepts/index.md`,
    page("index", "- [[wiki/concepts/linked]]\n- [[wiki/concepts/glossary-term]]\n- [[wiki/concepts/lonely]]\n"),
  );
  write(`${W}/concepts/linked.md`, page("concept", "Plain prose about relays.\n"));
  write(`${W}/concepts/glossary-term.md`, page("concept", "A glossary term.\n"));
  write(`${W}/concepts/lonely.md`, page("concept", "Nobody links here.\n"));
  write(`${W}/questions/q.md`, page("question", "Answered from [[wiki/concepts/linked]].\n"));
  write("projects/pavilio/CONTEXT.md", "- **Glossary term** — x. See [[wiki/concepts/glossary-term]]\n");
  write("projects/northwind/wiki/entities/y.md", page("entity", "Y\n"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("lintWiki", () => {
  it("reports broken links", () => {
    write(
      `${W}/concepts/linked.md`,
      page(
        "concept",
        "See [[wiki/concepts/missing]], [[northwind:wiki/entities/y]], [[northwind:wiki/entities/gone|Gone]] and `[[wiki/in/code]]`.\n",
        "sources:\n  - \"[[wiki/sources/absent]]\"\n  - sources/gone.md\n",
      ),
    );
    expect(lintWiki(root, "pavilio").broken).toEqual([
      { page: "wiki/concepts/linked.md", target: "northwind:wiki/entities/gone" },
      { page: "wiki/concepts/linked.md", target: "sources/gone" },
      { page: "wiki/concepts/linked.md", target: "wiki/concepts/missing" },
      { page: "wiki/concepts/linked.md", target: "wiki/sources/absent" },
    ]);
  });

  it("lint accepts a link into an archived project", () => {
    write("projects/archived/northwind/wiki/sources/x.md", page("source", "X\n"));
    write("projects/knowledge/wiki/concepts/k.md", page("concept", "From [[northwind:wiki/sources/x]].\n"));
    expect(lintWiki(root, "knowledge").broken).toEqual([]);
  });

  it("lint reports a link missing in both places", () => {
    write("projects/archived/northwind/wiki/sources/x.md", page("source", "X\n"));
    write("projects/knowledge/wiki/concepts/k.md", page("concept", "From [[northwind:wiki/sources/gone]].\n"));
    expect(lintWiki(root, "knowledge").broken).toEqual([
      { page: "wiki/concepts/k.md", target: "northwind:wiki/sources/gone" },
    ]);
  });

  it("reports orphans", () => {
    write(`${W}/sources/cited.md`, page("source", "A record.\n"));
    write(`${W}/sources/bare.md`, page("source", "Cited wiki-relative.\n"));
    write(`${W}/sources/uncited.md`, page("source", "Another record.\n"));
    write(
      `${W}/concepts/linked.md`,
      page("concept", "Prose.\n", "sources:\n  - wiki/sources/cited.md\n  - sources/bare.md\n"),
    );
    write(`${W}/notes/n.md`, page("note", "Free-form.\n"));
    write(`${W}/repos/r/ARCHITECTURE.md`, page("architecture", "Repo.\n"));
    write(`${W}/repos/r/index.md`, page("index", "- [[wiki/repos/r/ARCHITECTURE]]\n"));
    expect(lintWiki(root, "pavilio").orphans).toEqual(["wiki/concepts/lonely.md", "wiki/sources/uncited.md"]);
  });

  const recordsBlock = (...lines: string[]) =>
    `${RECORDS_START}\n## Records\n${lines.join("\n")}\n${RECORDS_END}\n`;

  it("links inside records block do not rescue orphans", () => {
    write(`${W}/sources/only-in-block.md`, page("source", "A record.\n"));
    write(
      `${W}/concepts/linked.md`,
      page("concept", `Prose.\n\n${recordsBlock("- 2026-10-01 — [[wiki/sources/only-in-block|Only]]")}`),
    );
    expect(lintWiki(root, "pavilio").orphans).toEqual([
      "wiki/concepts/lonely.md",
      "wiki/sources/only-in-block.md",
    ]);
  });

  it("broken record link in records block is reported", () => {
    write(
      `${W}/concepts/linked.md`,
      page("concept", `Prose.\n\n${recordsBlock("- 2026-10-01 — [[notes/2026-10-01-gone|Gone]]")}`),
    );
    expect(lintWiki(root, "pavilio").broken).toEqual([
      { page: "wiki/concepts/linked.md", target: "notes/2026-10-01-gone" },
    ]);
  });

  it("existing record link in records block is no finding", () => {
    write("projects/pavilio/notes/2026-10-01-kept.md", "# Kept\n");
    write(
      `${W}/concepts/linked.md`,
      page("concept", `Prose.\n\n${recordsBlock("- 2026-10-01 — [[notes/2026-10-01-kept|Kept]]")}`),
    );
    const report = lintWiki(root, "pavilio");
    expect(report.broken).toEqual([]);
    expect(report.orphans).toEqual(["wiki/concepts/lonely.md"]);
  });

  it("reports malformed frontmatter once, not as untyped", () => {
    write(`${W}/concepts/broken-yaml.md`, "---\ntype: concept\ndescription: foo: bar\n---\n[[wiki/concepts/linked]]\n");
    const report = lintWiki(root, "pavilio");
    expect(report.malformed).toEqual([{ page: "wiki/concepts/broken-yaml.md", error: expect.stringMatching(/\S/) }]);
    expect(report.untyped).not.toContain("wiki/concepts/broken-yaml.md");
  });

  it("reports untyped pages", () => {
    write(`${W}/concepts/untyped.md`, page(null, "No type. [[wiki/concepts/linked]]\n"));
    write(`${W}/entities/bare.md`, "Just text, no frontmatter.\n");
    expect(lintWiki(root, "pavilio").untyped).toEqual(["wiki/concepts/untyped.md", "wiki/entities/bare.md"]);
  });

  it("reports stale pages", () => {
    // Wiki-page sources are dated by their own frontmatter, never by checkout mtimes.
    write(`${W}/sources/meeting.md`, pageAt("source", "Meeting.\n", "2026-10-12"));
    write(`${W}/sources/old.md`, pageAt("source", "Old.\n", "2026-10-09"));
    write(`${W}/sources/created-only.md`, "---\ntype: source\ncreated: 2026-10-11\n---\nNew.\n");
    write(
      `${W}/concepts/linked.md`,
      page(
        "concept",
        "Prose.\n",
        "sources:\n  - wiki/sources/meeting.md\n  - sources/old\n  - [[wiki/sources/created-only]]\n",
      ),
    );
    setMtime(`${W}/sources/meeting.md`, "2026-10-01");
    setMtime(`${W}/sources/old.md`, "2026-10-20"); // touched by a checkout: still fresh
    // Untracked record and raw files fall back to their mtime.
    write("projects/pavilio/notes/2026-10-05-meeting.md", "# Meeting\n");
    write(`${W}/sources/untracked.md`, page("source", "U.\n", "record: notes/2026-10-05-meeting.md\n"));
    write(`${W}/raw/article.md`, "# Article\n");
    write(`${W}/sources/article.md`, page("source", "Article.\n", "raw: raw/article.md\n"));
    setMtime("projects/pavilio/notes/2026-10-05-meeting.md", "2026-10-15");
    setMtime(`${W}/raw/article.md`, "2026-10-10"); // same day: fresh
    expect(lintWiki(root, "pavilio").stale).toEqual([
      { page: "wiki/concepts/linked.md", source: "wiki/sources/created-only", updated: "2026-10-10", modified: "2026-10-11" },
      { page: "wiki/concepts/linked.md", source: "wiki/sources/meeting", updated: "2026-10-10", modified: "2026-10-12" },
      {
        page: "wiki/sources/untracked.md",
        source: "notes/2026-10-05-meeting.md",
        updated: "2026-10-10",
        modified: "2026-10-15",
      },
    ]);
  });

  it("dates committed records by their last commit", () => {
    write("projects/pavilio/notes/edited.md", "# Edited\n");
    write("projects/pavilio/notes/kept.md", "# Kept\n");
    write(`${W}/sources/edited.md`, page("source", "E.\n", "record: notes/edited.md\n"));
    write(`${W}/sources/kept.md`, page("source", "K.\n", "record: notes/kept.md\n"));
    git("init", "-q");
    commitAt("2026-10-05T12:00:00", "projects/pavilio/notes/kept.md");
    commitAt("2026-10-14T12:00:00", "projects/pavilio/notes/edited.md");
    setMtime("projects/pavilio/notes/edited.md", "2026-10-01"); // checkout mtimes say nothing
    setMtime("projects/pavilio/notes/kept.md", "2026-10-20");
    expect(lintWiki(root, "pavilio").stale).toEqual([
      { page: "wiki/sources/edited.md", source: "notes/edited.md", updated: "2026-10-10", modified: "2026-10-14" },
    ]);
  });

  it("warns on code identifiers in concept pages", () => {
    const body = [
      "The relay calls `startRelay()` once.", // line 7
      "It lives in panel/server/relay.ts and the UI in `src/AppShell.tsx`.", // line 8
      "Rendered by `MarkdownRenderer` and <SpeechPane open />.", // line 9
      "Plain prose: The Quick Brown fox, `TypeScript`, <GitHub> and `PostgreSQL`, <Project> placeholder.", // line 10
      "```ts", // line 11
      "export function doThing() {}", // line 12
      "```", // line 13
    ].join("\n");
    write(`${W}/concepts/linked.md`, page("concept", `${body}\n`));
    write(`${W}/repos/r/notes.md`, page("note", "`startRelay()` in relay.ts is fine here.\n"));
    write(`${W}/entities/svc.md`, page("entity", "Deployed from `deploy.ts`.\n"));
    expect(lintWiki(root, "pavilio").codeIdentifiers).toEqual([
      { page: "wiki/concepts/linked.md", line: 7, rule: "call", match: "startRelay(" },
      { page: "wiki/concepts/linked.md", line: 8, rule: "path", match: "panel/server/relay.ts" },
      { page: "wiki/concepts/linked.md", line: 8, rule: "path", match: "src/AppShell.tsx" },
      { page: "wiki/concepts/linked.md", line: 9, rule: "component", match: "MarkdownRenderer" },
      { page: "wiki/concepts/linked.md", line: 9, rule: "component", match: "SpeechPane" },
      { page: "wiki/concepts/linked.md", line: 11, rule: "fence", match: "```ts" },
      { page: "wiki/concepts/linked.md", line: 12, rule: "call", match: "doThing(" },
      { page: "wiki/entities/svc.md", line: 7, rule: "path", match: "deploy.ts" },
    ]);
  });

  it("records block lines are not scanned for code identifiers", () => {
    write(`${W}/sources/appshell.md`, page("source", "A record.\n"));
    const block = `${RECORDS_START}\n## Records\n- 2026-10-01 — [[wiki/sources/appshell|AppShell.tsx behavior]]\n${RECORDS_END}\n`;
    write(`${W}/concepts/linked.md`, page("concept", `Prose.\n\nThe \`startRelay()\` call.\n\n${block}`));
    expect(lintWiki(root, "pavilio").codeIdentifiers).toEqual([
      { page: "wiki/concepts/linked.md", line: 9, rule: "call", match: "startRelay(" },
    ]);
  });

  it("allows mermaid fences and scans them only for paths", () => {
    const body = [
      "```mermaid", // line 7
      "flowchart TD", // line 8
      "  RelayServer --> `startRelay()` --> panel/server/relay.ts", // line 9
      "```", // line 10
      "```Mermaid  ", // line 11
      "  SpeechPane --> AppShell", // line 12
      "```", // line 13
      "```mermaidjs", // line 14
      "  `doThing()`", // line 15
      "```", // line 16
    ].join("\n");
    write(`${W}/concepts/linked.md`, page("concept", `${body}\n`));
    expect(lintWiki(root, "pavilio").codeIdentifiers).toEqual([
      { page: "wiki/concepts/linked.md", line: 9, rule: "path", match: "panel/server/relay.ts" },
      { page: "wiki/concepts/linked.md", line: 14, rule: "fence", match: "```mermaidjs" },
      { page: "wiki/concepts/linked.md", line: 15, rule: "call", match: "doThing(" },
    ]);
  });

  it("missingUrl lists a repo page without url", () => {
    write(`${W}/repos/zdrofit-booker/ARCHITECTURE.md`, page("repo", "# zdrofit-booker\n"));
    write(`${W}/repos/zdrofit-booker/booking.md`, page("repo", "Booking flow.\n"));
    expect(lintWiki(root, "pavilio").missingUrl).toEqual([
      "wiki/repos/zdrofit-booker/ARCHITECTURE.md",
      "wiki/repos/zdrofit-booker/booking.md",
    ]);
  });

  it("missingUrl lists an article source page without url", () => {
    write(`${W}/sources/youtube-abc.md`, page("source", "Video.\n", "raw: wiki/raw/youtube-abc.md\n"));
    write(`${W}/sources/article-edge.md`, page("source", "Article.\n", "raw: raw/article-edge.md\n"));
    write(`${W}/sources/clone.md`, page("source", "Clone.\n", "raw: raw/repos/jan-booker\n"));
    expect(lintWiki(root, "pavilio").missingUrl).toEqual([
      "wiki/sources/article-edge.md",
      "wiki/sources/clone.md",
      "wiki/sources/youtube-abc.md",
    ]);
  });

  it("missingUrl lists an Atlassian source page without url", () => {
    write(
      `${W}/sources/confluence-123.md`,
      page("source", "Page.\n", "raw: wiki/raw/confluence-123-team-setup.md\n"),
    );
    write(`${W}/sources/jira-ABC-42.md`, page("source", "Issue.\n", "raw: raw/jira-ABC-42.md\n"));
    expect(lintWiki(root, "pavilio").missingUrl).toEqual([
      "wiki/sources/confluence-123.md",
      "wiki/sources/jira-ABC-42.md",
    ]);
  });

  it("missingUrl skips record-backed and context-snapshot sources", () => {
    write(`${W}/sources/note-x.md`, page("source", "Note.\n", "record: notes/2026-10-01-x.md\n"));
    write(
      `${W}/sources/context-snapshot-2026-10-01-glossary.md`,
      page("source", "Snapshot.\n", "raw: raw/context-snapshot-2026-10-01/01-glossary.md\n"),
    );
    write(`${W}/sources/snapshot.md`, page("source", "Snapshot.\n", "raw: raw/context-snapshot-2026-10-01.md\n"));
    write(`${W}/concepts/relay.md`, page("concept", "No url needed.\n"));
    expect(lintWiki(root, "pavilio").missingUrl).toEqual([]);
  });

  it("missingUrl is empty when url is set", () => {
    write(
      `${W}/repos/zdrofit-booker/ARCHITECTURE.md`,
      page("repo", "# zdrofit-booker\n", 'url: "https://github.com/jan-kaczorowski/zdrofit_booker"\n'),
    );
    write(
      `${W}/sources/article-edge.md`,
      page("source", "Article.\n", 'raw: raw/article-edge.md\nurl: "https://example.com/edge"\n'),
    );
    expect(lintWiki(root, "pavilio").missingUrl).toEqual([]);
  });

  it("lint reports a broken diagram on a question page", async () => {
    // An em dash in a bare subgraph title is a lexical error.
    const body = [
      "Answered from [[wiki/concepts/linked]].", // line 7
      "```mermaid", // line 8
      "flowchart TD",
      "  subgraph Login — retry",
      "    A --> B",
      "  end",
      "```",
    ].join("\n");
    write(`${W}/questions/q.md`, page("question", `${body}\n`));
    const report = await lintDiagrams(root, "pavilio");
    expect(report.diagramCheck).toBeUndefined();
    expect(report.diagrams).toHaveLength(1);
    expect(report.diagrams[0]).toMatchObject({ page: "wiki/questions/q.md", line: 8 });
  });

  it("does not write", () => {
    write(`${W}/concepts/untyped.md`, page(null, "[[wiki/concepts/missing]] `fooBar()`\n"));
    const snapshot = () => {
      const out: string[] = [];
      const visit = (dir: string) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const abs = join(dir, e.name);
          if (e.isDirectory()) visit(abs);
          else out.push(`${abs}|${statSync(abs).mtimeMs}|${readFileSync(abs, "utf8")}`);
        }
      };
      visit(root);
      return out.sort();
    };
    const before = snapshot();
    const report = lintWiki(root, "pavilio");
    expect(report.broken.length).toBeGreaterThan(0);
    expect(snapshot()).toEqual(before);
  });
});
