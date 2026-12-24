import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * The staging release path is opt-in per repository and spread over three skills. These tests pin
 * the rules that must not get lost: the opt-in, the size limit, the merge methods, the user's go
 * and keeping the staging branch.
 */

const ROOT = resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8");

/** Collapse line wrapping so prose wrapped in markdown still matches. */
const flat = (text: string) => text.replace(/\s+/g, " ");

/** The text from `start` up to the next `end`; fails when either is missing. */
const between = (text: string, start: string, end: string) => {
  const from = text.indexOf(start);
  expect(from, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const to = text.indexOf(end, from + start.length);
  expect(to, `missing after ${start}: ${end}`).toBeGreaterThan(from);
  return text.slice(from, to);
};

describe("pavilio-writing-plans", () => {
  const section = () => between(read("skills/pavilio-writing-plans/SKILL.md"), "## PR size", "\n## Plan document header");

  it("writing-plans caps part PRs only for repositories with a staging entry", () => {
    const text = flat(section());
    expect(text).toMatch(/only[^.]*`repos\.json` entry has `"staging": "<branch>"`/i);
    expect(text).toMatch(/without (it|the entry)[^.]*no estimate and no PR headings/i);
    expect(text).toMatch(/added lines[^.]*tests included/i);
    expect(text).toMatch(/at most 1,000[^.]*no PR headings[^.]*one PR to `main`/i);
    expect(text).toMatch(/up to 1,500[^.]*reason in its heading/i);
    expect(text).toMatch(/over 1,500 is never allowed/i);
    expect(text).toMatch(/leaves staging with passing tests/i);
    expect(text).toMatch(/code stays with its tests/i);
    // The storage reference names the field and where its meaning is defined.
    expect(flat(read("skills/pavilio-openspec-storage/SKILL.md"))).toMatch(
      /`repos\.json` entry may also carry `"staging": "<branch>"`[^.]*\[\[pavilio-execute-plan\]\]/,
    );
  });

  it("writing-plans defines the PR k/n heading", () => {
    const raw = section();
    expect(raw).toContain("## PR k/n: <name> (~N lines)\n");
    expect(raw).toContain("## PR k/n: <name> (~N lines; over 1,000 because <reason>)\n");
    const text = flat(raw);
    expect(text).toMatch(/over 1,000[^.]*group the tasks under/i);
    expect(text).toMatch(/task numbers run on across/i);
    expect(text).toMatch(/contract and server, then client, then wiring/i);
  });
});

describe("pavilio-execute-plan", () => {
  const skill = () => read("skills/pavilio-execute-plan/SKILL.md");
  const staging = () => read("skills/pavilio-execute-plan/STAGING.md");
  const part = (start: string, end: string) => flat(between(staging(), start, end));

  it("execute-plan reads STAGING.md only for repositories with a staging entry", () => {
    const step1 = flat(between(skill(), "### Step 1", "### Step 2"));
    expect(step1).toMatch(/`"staging": "<branch>"`[^.]*→ read \[STAGING\.md\]\(STAGING\.md\)/);
    expect(step1).toMatch(/no such entry → [^.]*do not read it, even when a branch named `staging` exists/i);
    // Step 3 and the manual-check rule say which path they describe.
    const step3 = flat(between(skill(), "### Step 3", "## When to stop and ask"));
    expect(step3).toMatch(/items 3 to 8 describe the direct path[^.]*one PR to `main`/i);
    expect(step3).toMatch(/cut into part PRs follows \[STAGING\.md\]\(STAGING\.md\)/i);
    const rule = skill().split("\n").find((line) => line.startsWith("- **Finish at a clean PR, then the manual check**"));
    expect(rule).toMatch(/direct path/i);
    // A plan without PR headings leaves the staging procedure again.
    expect(part("# Staging", "## The staging branch")).toMatch(/no `## PR k\/n` headings →[^.]*one PR to `main` with the manual check/i);
    // A missing branch is created from main.
    const branch = between(staging(), "## The staging branch", "## Part PRs");
    expect(branch).toContain("git push origin origin/main:refs/heads/<staging>");
  });

  it("STAGING.md merges part PRs by squash and the release by merge commit", () => {
    const parts = part("## Part PRs", "## Release line-up");
    expect(parts).toMatch(/gh pr merge <\w+> --squash --match-head-commit <head-sha>/);
    expect(parts).not.toMatch(/gh pr merge <\w+> --merge/);
    expect(parts).toContain("[<change-id> k/n]");
    expect(parts).toMatch(/without asking/i);
    expect(parts).toMatch(/full suite[^.]*`pavilio-test-queue`[^.]*lint/i);
    expect(parts).toMatch(/(every|all)( PR)? checks? (is|are) green/i);
    expect(parts).toMatch(/no( review)? comments? (is|are) open/i);
    expect(parts).toMatch(/bot failed to deliver[^.]*not block/i);
    // Complete is read as k = n, so a cut part must be renumbered before it merges.
    expect(parts).toMatch(/title[^.]*new `n` before it merges/i);
    expect(parts).toMatch(/\*\*Fix PRs\.\*\*.*title has no `\[<change-id> k\/n\]`/);
    // `<n>` is the part count, so a PR number needs another placeholder.
    expect(staging()).not.toMatch(/(gh pr \w+ |pulls\/)<n>/);

    const release = part("## Release\n", "## Comments on the release PR");
    expect(release).toMatch(/gh pr merge <\w+> --merge --match-head-commit <tested-sha>/);
    expect(release).not.toMatch(/gh pr merge <\w+> --squash/);
    expect(release).toMatch(/never squash/i);
    expect(release).toContain("git push origin origin/main:refs/heads/<staging>");
    // A squash would drop the link to main here too.
    const conflict = flat(staging().split("\n").find((line) => /`main` conflicts with staging/.test(line)) ?? "");
    expect(conflict).toMatch(/`git merge origin\/main`.*gh pr merge <\w+> --merge/);

    // Released is read from the merge commit's ancestry, which survives the squash into staging.
    const lineUp = part("## Release line-up", "## Release\n");
    expect(lineUp).toMatch(/git merge-base --is-ancestor "\$oid" origin\/main \|\|/);
    expect(lineUp).toMatch(/complete[^.]*latest merged part has `k` equal to `n`/i);
    expect(lineUp).toMatch(/gh pr create --draft --base main --head <staging>/);
    expect(lineUp).toMatch(/new change[^.]*first part PR[^.]*(waits|stays open) until the release has merged[^.]*closed/i);
    expect(lineUp).toMatch(/closed line-up[^.]*started changes and fixes[^.]*merge into staging/i);
  });

  it("STAGING.md keeps the release behind the user's go", () => {
    const release = part("## Release\n", "## Comments on the release PR");
    expect(release).toMatch(/merge only when[^]*user said[^;]*passed[^]*checks? (is|are) green[^]*bot has reviewed/i);
    expect(release).toMatch(/\bgo\b[^.;]*\bnot a pass\b/i);
    expect(release).toMatch(/bot has not reviewed[^.]*(do not|never) merge/i);
    expect(release).toMatch(/review prompt for another agent/i);
    // The request for the check comes before the merge.
    expect(release.indexOf("manual check")).toBeGreaterThan(0);
    expect(release.indexOf("manual check")).toBeLessThan(release.search(/gh pr merge <\w+> --merge/));
    // The user tests staging with main already in it.
    expect(release).toContain("git merge --no-edit origin/main");
    expect(release.indexOf("git merge --no-edit origin/main")).toBeLessThan(release.indexOf("manual check"));

    const comments = part("## Comments on the release PR", "## When something goes wrong");
    expect(comments).toMatch(/critical[^.]*data loss[^.]*security hole[^.]*leaked private data[^.]*normal use/i);
    expect(comments).toMatch(/dropped[^.]*not listed/i);
    expect(comments).toMatch(/pick-several list per \[\[pavilio-ask\]\]/i);
    expect(comments).toMatch(/todos per \[\[pavilio-todo\]\]/i);
    expect(comments).toMatch(/nothing left[^.]*one sentence/i);
  });

  it("STAGING.md ships only the commit the user tested", () => {
    const release = part("## Release\n", "## Comments on the release PR");
    // --match-head-commit sees only staging's head; main may have moved as well.
    const mainIsIn = release.indexOf("git merge-base --is-ancestor origin/main <tested-sha>");
    expect(mainIsIn).toBeGreaterThan(0);
    expect(mainIsIn).toBeLessThan(release.search(/gh pr merge <\w+> --merge/));
    expect(release.slice(0, mainIsIn)).toMatch(/git fetch origin\s+$/);
    expect(release).toMatch(/moved since the test →[^.]*(back|return) to (step )?2\b[^.]*check again/i);
    expect(release).toMatch(/reports a problem[^.]*(back|return) to (step )?2\b/i);
  });

  it("STAGING.md removes the branches no archive step retires", () => {
    const fixes = part("**Fix PRs.**", "## Release line-up");
    expect(fixes).toMatch(/merged[^]*git worktree remove <path>[^]*git branch -D <fix-branch>[^]*git push origin --delete <fix-branch>/);
    expect(fixes).toMatch(/conflict[^.]*revert/i);
    expect(part("**Cutting a part", "**Fix PRs.**")).toMatch(/cherry-pick[^.]*delete/i);
  });

  it("STAGING.md releases only complete changes, and at least one", () => {
    const lineUp = part("## Release line-up", "## Release\n");
    expect(lineUp).toMatch(/every started change is complete[^.]*at least one[^.]*→[^.]*run the release/i);
    const bullet = (name: RegExp) => lineUp.split(/ - (?=\*\*)/).find((item) => name.test(item)) ?? "";
    const empty = bullet(/^\*\*No change/i);
    expect(empty).toMatch(/close the release PR/i);
    expect(empty).toMatch(/(do not|don't|never) ask for a (test|check)/i);
    expect(empty).toMatch(/new changes[^.]*wait/i);
    const reverted = bullet(/^\*\*Reverted/);
    expect(reverted).toMatch(/latest part[^.]*followed by[^.]*`Revert <change-id>`/i);
    expect(reverted).toContain('`Revert "`');
    expect(reverted).toMatch(/not count as started/i);
    // GitHub's own title for a revert would count as a part.
    expect(flat(staging())).toMatch(/titled `Revert <change-id>`.*(by hand|manually|yourself)[^.]*suffix/i);
  });

  it("no shipped skill deletes or force-pushes the staging branch", () => {
    const files = readdirSync(resolve(ROOT, "skills"), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => join(entry.parentPath, entry.name));
    expect(files.some((file) => file.endsWith("pavilio-execute-plan/STAGING.md"))).toBe(true);

    const branch = String.raw`(?:refs/heads/)?(?:<staging>|staging)(?![\w-])`;
    const forbidden = [
      // Deleting it: `push --delete`, an empty source refspec, `branch -D`, the refs API.
      new RegExp(String.raw`git push\b.*(?:--delete|\s-d)\b.*\s${branch}`),
      new RegExp(String.raw`git push\b.*\s:${branch}`),
      new RegExp(String.raw`git branch\b.*\s(?:-[dD]|--delete)\b.*\s${branch}`),
      new RegExp(String.raw`gh api\b.*DELETE.*${branch}`),
      // Force-pushing it, by flag or by a leading `+`.
      new RegExp(String.raw`git push\b.*(?:--force|\s-f\b).*${branch}`),
      new RegExp(String.raw`git push\b.*${branch}.*(?:--force|\s-f\b)`),
      new RegExp(String.raw`git push\b.*\s\+\S*${branch}`),
      // Moving it back.
      new RegExp(String.raw`git reset\b.*${branch}`),
      // On the release PR this flag deletes the head branch, which is staging.
      /gh pr merge\b.*(?:--delete-branch|\s-d\b)/,
    ];
    const hits: string[] = [];
    for (const file of files) {
      const raw = readFileSync(file, "utf8");
      const commands = [
        ...[...raw.matchAll(/^[ \t]*```.*\n([\s\S]*?)^[ \t]*```/gm)].flatMap((m) => m[1].replace(/\\\n\s*/g, " ").split("\n")),
        ...[...raw.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]),
      ];
      for (const command of commands) {
        if (forbidden.some((pattern) => pattern.test(command))) hits.push(`${file}: ${command}`);
      }
      // Prose may mention it only to forbid it.
      for (const sentence of flat(raw).split(/(?<=\.)\s/)) {
        // "…, not the staging branch" already excludes it.
        const rest = sentence.replace(/\bnot (?:the staging branch|`<staging>`)/gi, "");
        const removes = /\b(delet\w*|force[- ]push\w*|retir\w*|reset\w*)\b/i.test(rest);
        const names = /`<staging>`|staging branch/i.test(rest);
        if (removes && names && !/\b(never|do not|don't|must not)\b/i.test(rest)) hits.push(`${file}: ${sentence}`);
      }
    }
    expect(hits).toEqual([]);

    const keep = part("## The staging branch", "## Part PRs");
    expect(keep).toMatch(/(never|do not) delete[^.]*reset[^.]*force-push `<staging>`/i);
    expect(keep).toMatch(/(never|do not)[^.]*`--delete-branch`/i);
    expect(staging()).not.toMatch(/git reset\b/);
    expect(keep).toMatch(/\.delete_branch_on_merge/);
  });
});

describe("pavilio-archive-plan", () => {
  const skill = () => read("skills/pavilio-archive-plan/SKILL.md");

  it("archive-plan requires the merged release for a staging change", () => {
    const step1 = flat(between(skill(), "1. **Verify shipped.**", "2. **Fold delta specs"));
    expect(step1).toContain("[<change-id> k/n]");
    // A change that shipped as one PR to main keeps the check above.
    expect(step1).toMatch(/no (such|part) PRs →[^.]*one PR to `main`[^.]*check above applies/i);
    expect(step1).toMatch(/shipped only when[^.]*latest part has `k` equal to `n`[^.]*merged release PR contains every part/i);
    expect(step1).toContain('git merge-base --is-ancestor "$part" "$release"');
    expect(step1).toMatch(/not released → stop[^.]*open release PR[^.]*none is open/i);
    const step4 = flat(between(skill(), "4. **Move the change dir", "5. **Ingest into the wiki**"));
    expect(step4).toMatch(/cut into part PRs[^.]*merge date is the date its release PR merged/i);
  });

  it("archive-plan never reads a reverted change as shipped", () => {
    const raw = between(skill(), "1. **Verify shipped.**", "2. **Fold delta specs");
    // The listing itself must keep the revert PR, and only the one of this exact change.
    const filter = raw.match(/gh pr list --base <staging>[^]*?\btest\("([^"]*Revert[^"]*)"\)/)?.[1];
    expect(filter, "the part listing has no Revert filter").toBeDefined();
    const revert = new RegExp(JSON.parse(`"${filter}"`).replace("<change-id>", "2026-01-02-cart"));
    expect(revert.test("Revert 2026-01-02-cart")).toBe(true);
    expect(revert.test("Revert 2026-01-02-cart: broke checkout")).toBe(true);
    expect(revert.test("Revert 2026-01-02-cart-totals")).toBe(false);
    expect(revert.test("fix: Revert 2026-01-02-cart")).toBe(false);

    const step1 = flat(raw);
    expect(step1).toMatch(/`Revert <change-id>`[^.]*`Revert "`[^.]*not a part/i);
    expect(step1).toMatch(/after the latest part →[^.]*(did not ship|not shipped)[^.]*stop/i);
    expect(step1).toMatch(/after the revert[^.]*(as usual|normal)/i);
    // The revert rule is read first, so "shipped only when" cannot win over it.
    expect(step1.search(/after the latest part/i)).toBeLessThan(step1.search(/shipped only when/i));
  });

  it("archive-plan never retires the staging branch", () => {
    const step7 = flat(between(skill(), "7. **Retire the shipped branch", "## Living specs layout"));
    expect(step7).toMatch(/(never|do not)\W+treat the staging branch as a candidate/i);
    expect(step7).toMatch(/every part branch is a candidate/i);
    expect(step7).toMatch(/proof for a part branch is its own merged PR plus the merged release/i);
  });
});
