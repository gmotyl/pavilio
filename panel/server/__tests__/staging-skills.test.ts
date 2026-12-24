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

/** Commands in code blocks and inline code, with line continuations joined. */
const commandsIn = (raw: string) => [
  ...[...raw.matchAll(/^[ \t]*```.*\n([\s\S]*?)^[ \t]*```/gm)].flatMap((m) => m[1].replace(/\\\n\s*/g, " ").split("\n")),
  ...[...raw.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]),
];

const STAGING_REF = String.raw`(?:refs/heads/)?(?:<staging>|staging)(?![\w-])`;
const FORBIDDEN = [
  // Deleting it: `push --delete`, an empty source refspec, `branch -D`, the refs API.
  new RegExp(String.raw`git push\b.*(?:--delete|\s-d)\b.*\s${STAGING_REF}`),
  new RegExp(String.raw`git push\b.*\s:${STAGING_REF}`),
  new RegExp(String.raw`git branch\b.*\s(?:-[dD]|--delete)\b.*\s${STAGING_REF}`),
  new RegExp(String.raw`gh api\b.*DELETE.*${STAGING_REF}`),
  // Force-pushing it, by flag or by a leading `+`.
  new RegExp(String.raw`git push\b.*(?:--force|\s-f\b).*${STAGING_REF}`),
  new RegExp(String.raw`git push\b.*${STAGING_REF}.*(?:--force|\s-f\b)`),
  new RegExp(String.raw`git push\b.*\s\+\S*${STAGING_REF}`),
  // Moving it back.
  new RegExp(String.raw`git reset\b.*${STAGING_REF}`),
  // On the release PR this flag deletes the head branch, which is staging.
  /gh pr merge\b.*(?:--delete-branch|\s-d\b)/,
];
/** The shell drops quotes, so `"staging"` and `staging` are the same branch. */
const endangersStaging = (command: string) => FORBIDDEN.some((pattern) => pattern.test(command.replace(/["']/g, "")));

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
    // The release target itself can never collect parts.
    expect(flat(branch)).toMatch(/`<staging>` is `main` →[^.]*stop[^.]*tell the user/i);
    // With native storage the plan is code on a branch, so the first part has to bring it along.
    const parts = part("## Part PRs", "**Cutting a part");
    expect(parts).toMatch(/native[^.]*change dir[^.]*first part PR carries it/i);
    expect(parts).toMatch(/`tasks\.md` edits[^.]*part PRs/i);
  });

  it("STAGING.md starts a change from a staging that has main", () => {
    // Small changes go straight to main, so staging falls behind between releases.
    const branch = part("## The staging branch", "**Never delete");
    expect(branch).toMatch(/before a change's first part, unless a release PR is open[^]*git push origin origin\/main:refs\/heads\/<staging>/i);
    expect(branch).toMatch(/refuses[^.]*unreleased work[^.]*release step 2[^.]*full suite[^.]*build[^.]*lint[^.]*before (you push|the push|pushing)/i);
    expect(branch).toMatch(/conflict or a failing run →[^.]*"When something goes wrong"/i);
    expect(branch).toMatch(/repeat the staleness check[^\n]{0,40}`origin\/<staging>`/i);
    // A first part that waited for a release starts from the same point.
    expect(part("- **Closed line-up:**", "- **Your change completed and no")).toMatch(/afterwards[^.]*first section/i);
  });

  it("STAGING.md merges a part only when it was tested on the current staging", () => {
    const parts = part("## Part PRs", "**Cutting a part");
    expect(parts).toMatch(
      /git fetch origin && git merge-base --is-ancestor origin\/<staging> <head-sha> && gh pr merge <\w+> --squash --match-head-commit <head-sha>/,
    );
    expect(parts).toMatch(/fails →[^.]*merge `origin\/<staging>` into the part branch[^.]*test again[^.]*push/i);
    expect(part("**Fix PRs.**", "## Release line-up")).toMatch(/same merge conditions and command/i);
  });

  it("STAGING.md cuts an outgrown part one task earlier", () => {
    const cut = part("**Cutting a part", "**Fix PRs.**");
    expect(cut).toMatch(/limit is 1,000[^.]*1,500 when the heading gives a reason/i);
    expect(cut).toMatch(/past the limit →[^.]*one task earlier/i);
    expect(cut).toMatch(/keep the last task, up to 1,500[^.]*reason in its heading, only when[^.]*failing its tests[^.]*code from its tests/i);
    expect(cut).toMatch(/over 1,500[^.]*→ stop and ask/i);
    expect(cut).toMatch(/review fixes[^.]*(not|never) reopen the cut/i);
    expect(part("## Part PRs", "**Cutting a part")).toMatch(/after each finished task[^.]*git diff --shortstat/i);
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
    // A clean merge that fails the tests has nothing to abort, and may not reach staging as it is.
    expect(conflict).toMatch(/conflict → `git merge --abort`/i);
    expect(conflict).toMatch(/failing run[^.]*not pushed[^.]*→[^.]*fix branch from the merged commit/i);
    expect(conflict).toMatch(/go back to the step you came from/i);
    // Part step 5 brings the check against the current staging.
    expect(conflict).toMatch(/as in part step 5, but with `gh pr merge <\w+> --merge/i);

    // Released is read from the merge commit's ancestry, which survives the squash into staging.
    const lineUp = part("## Release line-up", "## Release\n");
    expect(lineUp).toMatch(/git merge-base --is-ancestor "\$oid" origin\/main \|\|/);
    expect(lineUp).toMatch(/\*\*Complete\*\*[^.]*count[^.]*run from 1 to `n`/i);
    expect(lineUp).toMatch(/gh pr create --draft --base main --head <staging>/);
    expect(lineUp).toMatch(/new change[^.]*first part PR[^.]*(waits|stays open) until the release has merged[^.]*closed/i);
    expect(lineUp).toMatch(/closed line-up[^.]*started changes and fixes[^.]*merge into staging/i);
  });

  it("STAGING.md keeps the release behind the user's go", () => {
    const release = part("## Release\n", "## Comments on the release PR");
    expect(release).toMatch(/merge only when[^]*user said[^;]*passed[^]*checks? (is|are) green[^]*bot has reviewed[^]*no confirmed critical comment is open/i);
    expect(release).toMatch(/merge only when all four hold/i);
    expect(release).toMatch(/no confirmed critical comment is open\. Read the comments again/i);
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
    // --match-head-commit sees only staging's head; main may have moved as well. The `&&` makes
    // a failed fetch or check stop the merge.
    expect(release).toMatch(
      /git fetch origin && git merge-base --is-ancestor origin\/main <tested-sha> && gh pr merge <\w+> --merge --match-head-commit <tested-sha>/,
    );
    // The merged head is new code, so the local run comes again before the user's check.
    const localRun = release.search(/full suite[^.]*`pavilio-test-queue`[^.]*build[^.]*lint/i);
    expect(localRun).toBeGreaterThan(release.indexOf("git merge --no-edit origin/main"));
    expect(localRun).toBeLessThan(release.indexOf("manual check"));
    expect(release).toMatch(/fix what failed[^.]*critical comments/i);
    expect(release).toMatch(/every fix[^.]*moves the head[^.]*back to 2\b/i);
    expect(release).toMatch(/moved since the test →[^.]*(back|return) to (step )?2\b[^.]*check again/i);
    // What the user tests is what step 3 checked, not whatever staging holds by then.
    const check = between(release, "**Ask for one manual check**", "**The user reports a problem**");
    expect(check).toMatch(/no longer the commit that passed step 3[^.]*→ back to 2\b/i);
    // Step 6 would refuse this one only after the user has tested.
    expect(check).toMatch(/no longer contains `origin\/main`[^.]*→ back to 2\b/i);
    expect(check).toContain("git switch --detach <tested-sha>");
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
    // A revert undoes the whole change; only what landed after it counts.
    const counts = bullet(/^\*\*Counts/);
    expect(counts).toMatch(/merged after[^.]*last `Revert <change-id>`/i);
    expect(counts).toMatch(/undoes every[^.]*part/i);
    expect(counts).toMatch(/re-landed[^.]*from 1/i);
    expect(bullet(/^\*\*Started/)).toMatch(/at least one part that counts/i);
    // GitHub's button may undo a single part, which the title does not tell.
    // The answer goes into the titles, where every session and the archive read it.
    const button = bullet(/^\*\*A row starting with `Revert "`/);
    expect(button).toMatch(/ask the user[^.]*record the answer in the PR titles[^.]*`gh api -X PATCH`/i);
    expect(button).toMatch(/release and the archive (stop|wait)/i);
    expect(button).toMatch(/whole change[^.]*→ rename the revert PR to `Revert <change-id>`/i);
    expect(button).toMatch(/one part → remove the `\[<change-id> k\/n\]` suffix from that part's PR title[^.]*rename the revert PR/i);
    expect(button).toMatch(/re-lands as a new part PR with the same number/i);
    // The new title of the revert must not read as a part or as an unrecorded revert.
    const renamed = button.match(/rename the revert PR to `([^`]*<part name>[^`]*)`/)?.[1];
    expect(renamed, "no title for the revert of one part").toBeDefined();
    expect(renamed).not.toMatch(/^Revert|\[<change-id>/);
    expect(flat(staging())).toMatch(/titled `Revert <change-id>` that undoes all merged parts[^.]*related fixes/i);
    // Undoing a revert brings the change back, so neither title may still read as a revert.
    const restored = button.match(/A `Revert <change-id>` PR → rename that PR to `([^`]+)` and the revert PR to `([^`]+)`[^.]*count again/i);
    expect(restored, "no rule for an undone revert").not.toBeNull();
    for (const title of restored!.slice(1)) expect(title).not.toMatch(/^Revert|\[<change-id>/);
    // A part that lands while the revert is under review would survive it and stop counting.
    const abandoned = staging().split("\n").find((line) => /started change is abandoned/.test(line)) ?? "";
    expect(abandoned).toMatch(/before (it|the revert) merges[^.]*list the change's parts and related fixes again[^.]*undone/i);
    // GitHub's own title for a revert would count as a part.
    expect(flat(staging())).toMatch(/titled `Revert <change-id>`.*(by hand|manually|yourself)[^.]*suffix/i);
  });

  it("the deletion scan sees a quoted branch name", () => {
    for (const name of ["staging", '"staging"', "'staging'", '"<staging>"', '"refs/heads/staging"']) {
      expect(endangersStaging(`git push origin --delete ${name}`), name).toBe(true);
      expect(endangersStaging(`git branch -D ${name}`), name).toBe(true);
      expect(endangersStaging(`git push --force origin ${name}`), name).toBe(true);
    }
    expect(endangersStaging('git push origin ":staging"')).toBe(true);
    expect(endangersStaging('git push origin --delete "staging-fix"')).toBe(false);
  });

  it("no shipped skill deletes or force-pushes the staging branch", () => {
    const files = readdirSync(resolve(ROOT, "skills"), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => join(entry.parentPath, entry.name));
    expect(files.some((file) => file.endsWith("pavilio-execute-plan/STAGING.md"))).toBe(true);

    const hits: string[] = [];
    for (const file of files) {
      const raw = readFileSync(file, "utf8");
      for (const command of commandsIn(raw)) {
        if (endangersStaging(command)) hits.push(`${file}: ${command}`);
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
    expect(step1).toMatch(/shipped only when[^.]*count run from 1 to `n`[^.]*merged release PR contains every one/i);
    expect(step1).toContain('git merge-base --is-ancestor "$part" "$release"');
    expect(step1).toMatch(/not released → stop[^.]*open release PR[^]*none is open/i);
    // A fork's PR may have a head branch of the same name.
    const releaseQueries = commandsIn(between(skill(), "1. **Verify shipped.**", "2. **Fold delta specs")).filter((command) =>
      command.includes("gh pr list --base main --head <staging>"),
    );
    expect(releaseQueries).toHaveLength(2);
    for (const query of releaseQueries) {
      expect(query).toMatch(/--json \S*isCrossRepository.*--jq '.*select\(\.isCrossRepository \| not\)/);
    }
    const step4 = flat(between(skill(), "4. **Move the change dir", "5. **Ingest into the wiki**"));
    expect(step4).toMatch(/cut into part PRs[^.]*merge date is the date its release PR merged/i);
  });

  it("archive-plan never reads a reverted change as shipped", () => {
    const raw = between(skill(), "1. **Verify shipped.**", "2. **Fold delta specs");
    // Evaluated here instead of by jq, which a contributor may not have. The match pins the whole
    // selector, so another operator or a third condition fails instead of being ignored.
    const selector = raw.match(/gh pr list --base <staging>.*\n.*\| select\(\.title \| contains\(("[^"]*")\) or test\(("[^"]*")\)\) \|/);
    expect(selector, "the part listing has another selector").not.toBeNull();
    const [suffix, revert] = selector!.slice(1).map((literal) => (JSON.parse(literal) as string).replace("<change-id>", "2026-01-02-cart"));
    const listed = (title: string) => title.includes(suffix) || new RegExp(revert).test(title);
    expect(listed("feat(cart): totals [2026-01-02-cart 2/3]")).toBe(true);
    expect(listed("Revert 2026-01-02-cart")).toBe(true);
    expect(listed("Revert 2026-01-02-cart: broke checkout")).toBe(true);
    expect(listed('Revert "feat(cart): totals [2026-01-02-cart 2/3]"')).toBe(true);
    expect(listed("fix(cart): rounding")).toBe(false);
    expect(listed("fix: Revert 2026-01-02-cart")).toBe(false);
    expect(listed("feat(cart): totals [2026-01-02-cart-totals 1/2]")).toBe(false);
    expect(listed("Revert 2026-01-02-cart-totals")).toBe(false);

    const step1 = flat(raw);
    expect(step1).toMatch(/merged after the last `Revert <change-id>`[^.]*count/i);
    expect(step1).toMatch(/re-landed[^.]*from 1/i);
    expect(step1).toMatch(/none after it →[^.]*did not ship[^.]*stop/i);
    expect(step1).toMatch(/starting with `Revert "`[^.]*→ stop[^.]*`STAGING\.md`/i);
    // The revert rule is read first, so "shipped only when" cannot win over it.
    expect(step1.search(/none after it/i)).toBeLessThan(step1.search(/shipped only when/i));
  });

  it("archive-plan keeps a part branch with commits the release did not ship", () => {
    const step7 = flat(between(skill(), "7. **Retire the shipped branch", "## Living specs layout"));
    // A commit pushed after the merge is on both tips, so comparing them with each other shows nothing.
    expect(step7).toContain("git log --oneline <head-sha>..<branch>");
    expect(step7).toContain("git log --oneline <head-sha>..origin/<branch>");
    expect(step7).toMatch(/part branch[^.]*merged PR's head[^]*commits on either → keep/i);
    expect(step7).toMatch(/keep[^.]*reverted part[^.]*unless/i);
  });

  it("archive-plan never retires the staging branch", () => {
    const step7 = flat(between(skill(), "7. **Retire the shipped branch", "## Living specs layout"));
    expect(step7).toMatch(/(never|do not)\W+treat the staging branch as a candidate/i);
    expect(step7).toMatch(/every part branch is a candidate/i);
    expect(step7).toMatch(/proof for a part branch is its own merged PR plus the merged release/i);
  });
});
