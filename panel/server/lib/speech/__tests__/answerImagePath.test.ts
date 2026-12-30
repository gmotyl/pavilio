import { describe, expect, it } from "vitest";
import { answerImageCandidates } from "../answerImagePath";

const HOME = "/home/dev";

describe("answerImageCandidates", () => {
  it("accepts a path written in the answer", () => {
    const text = "Done.\n\n![login form](/home/dev/shots/a.png)\n";

    expect(answerImageCandidates(text, "/home/dev/shots/a.png", HOME)).toEqual([
      "/home/dev/shots/a.png",
    ]);
  });

  it("tries a literal %2F folder before the decoded path", () => {
    const literal = "/home/dev/evidence/feat%2Flogin/a.png";
    const decoded = "/home/dev/evidence/feat/login/a.png";

    // Both folders are named: the one as written must be tried first.
    expect(answerImageCandidates(`![a](${literal}) ![b](${decoded})`, literal, HOME)).toEqual([
      literal,
      decoded,
    ]);
    // Only the literal one is named: the decoded folder is never offered.
    expect(answerImageCandidates(`![a](${literal})`, literal, HOME)).toEqual([literal]);
  });

  it("accepts %20 for a path written with a space", () => {
    const text = "![wide view](</home/dev/my shots/a.png>)";

    expect(answerImageCandidates(text, "/home/dev/my%20shots/a.png", HOME)).toEqual([
      "/home/dev/my shots/a.png",
    ]);
  });

  it("refuses a path the answer does not name", () => {
    const text = "![a](/home/dev/shots/a.png)";

    expect(answerImageCandidates(text, "/home/dev/shots/b.png", HOME)).toEqual([]);
    expect(answerImageCandidates(text, "/home/dev/.ssh/id_ed25519", HOME)).toEqual([]);
    expect(answerImageCandidates(text, "/home/dev/shots/../.ssh/id_ed25519", HOME)).toEqual([]);
    // Decoding happens once: a doubly escaped source does not reach the named path.
    expect(answerImageCandidates(text, "/home/dev/shots/a%252Epng", HOME)).toEqual([]);
    expect(answerImageCandidates("", "/home/dev/shots/a.png", HOME)).toEqual([]);
  });

  it("refuses relative, api and NUL paths", () => {
    const text = [
      "![a](shots/a.png)",
      "![b](./shots/b.png)",
      "![c](/api/files/raw/shots/c.png)",
      "![d](/home/dev/shots/d\0.png)",
      "![e](~dev/shots/e.png)",
    ].join("\n");

    expect(answerImageCandidates(text, "shots/a.png", HOME)).toEqual([]);
    expect(answerImageCandidates(text, "./shots/b.png", HOME)).toEqual([]);
    expect(answerImageCandidates(text, "/api/files/raw/shots/c.png", HOME)).toEqual([]);
    expect(answerImageCandidates(text, "/home/dev/shots/d\0.png", HOME)).toEqual([]);
    expect(answerImageCandidates(text, "/home/dev/shots/d%00.png", HOME)).toEqual([]);
    expect(answerImageCandidates(text, "~dev/shots/e.png", HOME)).toEqual([]);
    expect(answerImageCandidates(text, "", HOME)).toEqual([]);
  });

  it("expands ~ to the session user's home", () => {
    const text = "![a](~/shots/a.png)";

    expect(answerImageCandidates(text, "~/shots/a.png", HOME)).toEqual(["/home/dev/shots/a.png"]);
    expect(answerImageCandidates(text, "~/shots/a.png", undefined)).toEqual([]);
    expect(answerImageCandidates(text, "~/shots/a.png", "")).toEqual([]);
    // The answer names the ~ form, not the expanded one.
    expect(answerImageCandidates(text, "/home/dev/shots/a.png", HOME)).toEqual([]);
  });

  it("survives a malformed escape", () => {
    const text = "![a](/home/dev/shots/100%zz.png)";

    expect(() => answerImageCandidates(text, "%zz", HOME)).not.toThrow();
    expect(answerImageCandidates(text, "%zz", HOME)).toEqual([]);
    // A malformed escape has no decoded form; the path as written still counts.
    expect(answerImageCandidates(text, "/home/dev/shots/100%zz.png", HOME)).toEqual([
      "/home/dev/shots/100%zz.png",
    ]);
  });
});
