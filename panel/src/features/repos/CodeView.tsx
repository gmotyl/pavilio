import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { statusMessage } from "../../lib/api/client";
import { gitQueries } from "../../lib/query/keys";
import FileSearch, { type OpenRequest } from "./FileSearch";
import FileTree, { type TreeFile } from "./FileTree";
import { useBranches } from "../git/useBranches";
import { useGitChanges } from "../git/useGitChanges";
import { useCommitFiles, type Commit } from "../git/useGitHistory";
import ChangesPanel from "./ChangesPanel";
import { CodeBranchPicker } from "./CodeBranchPicker";
import { CodeTerminalButton } from "./CodeTerminalButton";
import HistoryPanel from "./HistoryPanel";
import Outline, { OUTLINE_FILE, outlineOf } from "./Outline";
import RefSwitcher, { useWorktrees } from "./RefSwitcher";
import type { ParamsPatch, ReposViewProps } from "./types";
import { useDefinitionNav, type DefinitionLocation } from "./useDefinitionNav";
import type { SearchRequest } from "./useSearchShortcut";
import { useWidth } from "./useWidth";
import { tooLargeMessage, tooLargeSize } from "./tooLarge";
import FileViewer from "./viewer/FileViewer";
import "./Code.css";

const RAIL_MIN_WIDTH = 1100;
const STACK_MAX_WIDTH = 860;

type Loaded = { path: string } & (
  | { diff?: string; content?: string; binary?: false; tooLarge?: false; error?: string }
  | { binary: true; tooLarge?: false }
  | { tooLarge: true; size?: number; binary?: false }
);

// A failed read shows `HTTP <status>`, not the server's `error`.
const message = statusMessage;

// FileViewer knows three statuses; untracked reads as new, renamed as modified.
const viewerStatus = (s: TreeFile["status"]) => (s === "?" || s === "A" ? "A" : s === "D" ? "D" : s ? "M" : null);

interface ChooserProps {
  choices: DefinitionLocation[];
  onChoose: (d: DefinitionLocation) => void;
  onDismiss: () => void;
}

/** Plain list of buttons: Tab moves through it, Escape or an outside click closes it. */
function DefinitionChooser({ choices, onChoose, onDismiss }: ChooserProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector("button")?.focus();
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onDismiss();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDismiss();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onDismiss]);
  return (
    <div className="cv-defs" ref={ref}>
      <div className="cv-defs-list" role="group" aria-label="Definitions">
        {choices.map((d) => (
          <button key={`${d.path}:${d.line}:${d.col}`} type="button" data-testid={`code-def-${d.path}:${d.line}:${d.col}`} onClick={() => onChoose(d)}>
            {d.path}:{d.line}
          </button>
        ))}
      </div>
      <button type="button" data-testid="code-defs-close" aria-label="Close definitions" onClick={onDismiss}>
        ×
      </button>
    </div>
  );
}

interface RootProps {
  project: string;
  repoName: string;
  /** Directory every read targets: the repo's main checkout or one of its worktrees. */
  root: string;
  /** Toolbar spot after the repo switcher: this checkout's branch picker and Terminal go here. */
  tools: HTMLElement | null;
  params: URLSearchParams;
  setParams: (patch: ParamsPatch) => void;
  searchRequest: SearchRequest | null;
  onSearchHandled: () => void;
}

type Panel = "outline" | "changes" | "history";
type Listing = TreeFile[] | { error: string } | null;

// Commit-file and compare statuses onto the tree's letters; copies and type changes read as modified.
const treeStatus = (s: string): TreeFile["status"] => (s === "A" || s === "D" || s === "R" ? s : "M");

/** Base and HEAD resolved once per comparison; every compare read uses these SHAs. */
type Pin = { base: string; head: string };
type Compared = { base: string; files: Listing; pin?: Pin; reload?: () => void };

/**
 * Compare mode's listing: HEAD's files with `base...HEAD` statuses. Both refs are resolved first
 * (timed reads, re-asked on `git-change`); the tree and changed-files reads wait for both SHAs and
 * are keyed by them, so a re-resolve to the same SHAs reuses them and a moved HEAD reads anew.
 * Until a new pin's answers land, the previous comparison of the same base stays shown.
 */
function useCompare(root: string, base: string | null): Compared | null {
  const on = !!base;
  const baseRef = useQuery({ ...gitQueries.resolve(root, base ?? ""), enabled: on });
  const headRef = useQuery({ ...gitQueries.resolve(root, "HEAD"), enabled: on });
  const [baseSha, headSha] = [baseRef.data, headRef.data];
  const pin = useMemo<Pin | null>(() => (on && baseSha && headSha ? { base: baseSha, head: headSha } : null), [on, baseSha, headSha]);
  const atHead = useQuery({ ...gitQueries.tree(root, pin?.head ?? ""), enabled: !!pin });
  const changed = useQuery({ ...gitQueries.changed(root, pin?.base ?? "", pin?.head ?? ""), enabled: !!pin });
  const merged = useMemo<Compared | null>(() => {
    if (!base || !pin || !atHead.data || !changed.data) return null;
    const byPath = new Map(changed.data.map((c) => [c.path, { ...c, status: treeStatus(c.status) }]));
    const files: TreeFile[] = atHead.data.map((f) => byPath.get(f.path) ?? { path: f.path, status: null });
    // Deletions are absent at HEAD, so they are appended.
    const seen = new Set(atHead.data.map((f) => f.path));
    return { base, files: [...files, ...[...byPath.values()].filter((c) => !seen.has(c.path))], pin };
  }, [base, pin, atHead.data, changed.data]);
  // The last full comparison, kept through a re-pin (adjusting state during render, not in an effect).
  const [last, setLast] = useState<Compared | null>(null);
  if (merged && merged !== last) setLast(merged);
  if (!base) return null;
  const shown = merged ?? (last?.base === base ? last : null);
  if (shown) return shown;
  const failed = [baseRef, headRef, atHead, changed].filter((q) => q.error && !q.isFetching);
  if (!failed.length) return null;
  return { base, files: { error: message(failed[0].error) }, reload: () => failed.forEach((q) => void q.refetch()) };
}

/** Where a file is read from: the working tree, a commit, or a comparison's pinned SHAs. */
type Source = { kind: "work" } | { kind: "commit"; sha: string } | ({ kind: "cmp" } & Pin);

/** A patch read, normalised: commit and working-tree diffs answer JSON, a compare diff text. */
type Patch = { diff?: string; tooLarge?: true; size?: number; binary?: true };

/**
 * A compare read's placeholder across a re-pin: while the read at a moved HEAD loads, the answer
 * of the same read at the previous HEAD stays shown, so the open file does not flash to its
 * loading line. Only when every other key segment (repo, base, path) is unchanged: another file
 * or another base never shows the previous one's answer. The diff and the file each keep their
 * own placeholder, so for a moment the two shown may come from different HEADs.
 */
function keepAcrossRePin(key: readonly unknown[], headAt: number) {
  return <T,>(prev: T | undefined, prevQuery?: { queryKey: readonly unknown[] }): T | undefined => {
    const was = prevQuery?.queryKey;
    return was && was.length === key.length && was.every((seg, i) => i === headAt || seg === key[i]) ? prev : undefined;
  };
}

/**
 * What the viewer shows for `path` read from `source` (null while it loads). A read at a SHA is
 * cached for good; a working-tree read is re-asked on `git-change`. The file read's refusals
 * (413 / 415 / 404) are answers, shown as before: a patch in hand outranks them. In compare mode a
 * moved HEAD keeps the previous answer shown until the new one lands (`keepAcrossRePin`).
 */
function useFileRead(root: string, path: string | null, source: Source | null, status: TreeFile["status"]): Loaded | null {
  const p = path ?? "";
  const kind = path && source ? source.kind : null;
  const sha = source?.kind === "commit" ? source.sha : source?.kind === "cmp" ? source.head : "";
  const base = source?.kind === "cmp" ? source.base : "";
  const commitDiff = useQuery({ ...gitQueries.diff(root, sha, p), enabled: kind === "commit" });
  const refDiffRead = gitQueries.diffRef(root, base, sha, p);
  const refDiff = useQuery({
    ...refDiffRead,
    enabled: kind === "cmp" && !!status,
    placeholderData: kind === "cmp" ? keepAcrossRePin(refDiffRead.queryKey, 4) : undefined,
  });
  // Against HEAD so staged edits count as uncommitted too.
  const workDiff = useQuery({ ...gitQueries.workDiff(root, p), enabled: kind === "work" && !!status });

  let patch: { data: Patch | undefined; error: unknown } | null = null;
  if (kind === "commit") patch = { data: commitDiff.data === undefined ? undefined : { diff: commitDiff.data?.diff }, error: commitDiff.error };
  else if (kind === "cmp" && status) patch = { data: refDiff.data === undefined ? undefined : { diff: refDiff.data }, error: refDiff.error };
  else if (kind === "work" && status) patch = { data: workDiff.data === undefined ? undefined : (workDiff.data ?? {}), error: workDiff.error };

  // Untracked past the diff cap or binary: reading it whole would stall or fail anyway.
  const skip = kind === "work" && !!(patch?.data?.tooLarge || patch?.data?.binary);
  // A working-tree file waits for its patch, which may rule the read out; a SHA's is read alongside.
  const needFile = !!kind && status !== "D" && !skip && (kind !== "work" || !patch || patch.data !== undefined);
  const workFile = useQuery({ ...gitQueries.workFile(root, p), enabled: needFile && kind === "work" });
  const shaFileRead = gitQueries.file(root, sha, p);
  const shaFile = useQuery({
    ...shaFileRead,
    enabled: needFile && kind !== "work",
    placeholderData: kind === "cmp" ? keepAcrossRePin(shaFileRead.queryKey, 3) : undefined,
  });
  const file = kind === "work" ? workFile : shaFile;

  if (!path || !kind) return null;
  if (patch && patch.data === undefined) return patch.error ? { path, error: message(patch.error) } : null;
  if (skip && patch?.data?.tooLarge) return { path, tooLarge: true, size: patch.data.size };
  if (skip) return { path, binary: true };
  const diff = patch?.data?.diff;
  if (status === "D") return { path, diff };
  if (file.data === undefined) return file.error ? { path, error: message(file.error) } : null;
  const read = file.data;
  if ("content" in read) return { path, diff, content: read.content };
  if (read.refused === 415) return { path, binary: true };
  // A patch in hand outranks the whole file (huge file, submodule pointer): Diff still shows it.
  if (diff && (read.refused === 413 || read.refused === 404)) return { path, diff };
  if (read.refused === 413) return { path, tooLarge: true, size: tooLargeSize(read.body) };
  // What a failed read shows (`statusMessage` of the refusal).
  return { path, error: `HTTP ${read.refused}` };
}

/** One checkout's code; keyed by root so a switch drops stale state and responses. */
function RootCode({ project, repoName, root, tools, params, setParams, searchRequest, onSearchHandled }: RootProps) {
  const [panel, setPanel] = useState<Panel>("outline");
  const [commit, setCommit] = useState<Commit | null>(null);
  const [highlight, setHighlight] = useState<string | undefined>(undefined);
  const [scroll, setScroll] = useState<{ line: number; key: number } | null>(() => {
    const line = Number(params.get("line"));
    return line > 0 ? { line, key: 0 } : null;
  });
  const [bodyRef, width] = useWidth<HTMLDivElement>();
  const askedCmp = params.get("cmp");
  const cmp = commit ? null : askedCmp;
  const { files: commitFiles, error: commitError, loading: commitLoading, reload: reloadCommitFiles } = useCommitFiles(root, commit?.sha ?? null);
  // One instance for the toolbar picker and the Changes panel, so a switch from either shows in both.
  // The picker lists branches through useBranches, so the flat list is not read here.
  const changes = useGitChanges(root, { branches: false });
  const branches = useBranches(root);
  const head = useDetachedHead(root, changes.branch === "HEAD");
  // The branch the last switch asked for, named in the toolbar's error.
  const [target, setTarget] = useState("");
  const switchTo = (to: string, { track }: { track: boolean }) => {
    setTarget(track ? (branches.remote.find((r) => r.ref === to)?.name ?? to.slice(to.indexOf("/") + 1)) : to);
    // The checkout refreshes this repo's git reads, the tree and the open file included.
    void changes.checkout(to, track ? { track } : undefined);
  };

  // Asking to compare wins over a picked commit, so the compare shows.
  useEffect(() => {
    if (askedCmp) setCommit(null);
  }, [askedCmp]);

  // A refresh (a commit, a git-change) keeps the tree shown until the new listing lands.
  const work = useQuery(gitQueries.workTree(root));
  const files: Listing = work.data ?? (work.error && !work.isFetching ? { error: message(work.error) } : null);
  const compared = useCompare(root, cmp);

  const commitList = useMemo<TreeFile[] | null>(
    () => (commit && !commitLoading && !commitError ? commitFiles.map((f) => ({ path: f.path, status: treeStatus(f.status) })) : null),
    [commit, commitLoading, commitError, commitFiles],
  );
  const working = Array.isArray(files) ? files : null;
  const changedCount = working ? working.filter((f) => f.status).length : 0;
  const shown: Listing = commit ? (commitError ? { error: commitError } : commitList) : cmp ? (compared?.files ?? null) : files;
  const list = Array.isArray(shown) ? shown : null;
  const pin = cmp ? compared?.pin : undefined;
  // Identifies where reads come from, so a mode switch never shows the previous mode's answer.
  const src = commit ? `commit:${commit.sha}` : cmp ? `cmp:${cmp}` : "work";

  const byPath = useMemo(() => new Map((list ?? []).map((f) => [f.path, f])), [list]);
  const paths = useMemo(() => (list ?? []).map((f) => f.path), [list]);
  const selected = params.get("file");
  const entry = selected ? byPath.get(selected) : undefined;
  const status = entry?.status ?? null;

  // Status comes from the tree, so wait for it before choosing what to read; a listed compare
  // always carries its pin, and without one there is nothing consistent to read.
  const source: Source | null = !list ? null : commit ? { kind: "commit", sha: commit.sha } : cmp ? (pin ? { kind: "cmp", ...pin } : null) : { kind: "work" };
  const current = useFileRead(root, selected, source, status);

  const open = useCallback(
    (path: string, at: OpenRequest = {}, patch: ParamsPatch = {}) => {
      // Text hits come from the working tree: show that, not a commit or compare missing the line.
      if (at.working) {
        setCommit(null);
        patch = { ...patch, cmp: null };
      }
      // A commit lists only what it touched.
      else if (commitList && !commitList.some((f) => f.path === path)) setCommit(null);
      setHighlight(at.highlight || undefined);
      setScroll((s) => (at.line ? { line: at.line, key: (s?.key ?? 0) + 1 } : null));
      setParams({ ...patch, file: path, line: at.line ? String(at.line) : null });
    },
    [setParams, commitList],
  );
  // Definition jumps and Back carry working-tree coordinates: land in the working tree.
  const openAt = useCallback((path: string, line: number) => open(path, { line, working: true }), [open]);
  const nav = useDefinitionNav({ root, file: selected, open: openAt });
  const jump = (line: number) => {
    setScroll((s) => ({ line, key: (s?.key ?? 0) + 1 }));
    setParams({ line: String(line) });
  };

  // A picked commit opens its first file once the listing lands.
  useEffect(() => {
    if (!commitList?.length || selected) return;
    open(commitList[0].path);
  }, [commitList, selected, open]);

  const leaveCommit = () => {
    setCommit(null);
    setParams({ file: null, line: null });
  };
  const togglePanel = (next: Panel) => {
    const to = panel === next ? "outline" : next;
    if (to !== "history" && commit) leaveCommit();
    setPanel(to);
  };
  const pickCommit = (c: Commit) => {
    setCommit(c);
    setParams({ cmp: null, file: null, line: null });
  };

  const showRail = panel !== "outline" || width === null || width >= RAIL_MIN_WIDTH;
  const stack = width !== null && width < STACK_MAX_WIDTH;
  const content = current && !current.binary && !current.tooLarge && !current.error ? current.content : undefined;
  const outline = useMemo(
    () => (selected && content != null && OUTLINE_FILE.test(selected) ? outlineOf(content) : null),
    [selected, content],
  );

  let tree: ReactNode;
  if (shown && !Array.isArray(shown))
    tree = (
      <p className="cv-msg" role="alert">
        Couldn't list files ({shown.error}).{" "}
        <button
          type="button"
          data-testid="code-tree-retry"
          onClick={() => {
            if (commit) reloadCommitFiles();
            else if (cmp) compared?.reload?.();
            else void work.refetch();
          }}
        >
          Retry
        </button>
      </p>
    );
  else if (!list) tree = <p className="cv-msg">Listing files…</p>;
  else tree = <FileTree files={list} selected={selected ?? undefined} onSelect={(p) => open(p)} aria-label="Repository files" />;

  let viewer: ReactNode;
  if (!selected) viewer = <p className="fv-empty">Pick a file from the tree, or press Ctrl+P.</p>;
  else if (!current) viewer = <p className="fv-empty">Loading {selected}…</p>;
  else if (current.binary) viewer = <p className="fv-empty">{selected} is a binary file and can't be shown.</p>;
  else if (current.tooLarge) viewer = <p className="fv-empty">{tooLargeMessage(current.size)}</p>;
  else if (current.error) viewer = <p className="fv-empty" role="alert">Couldn't load {selected} ({current.error}).</p>;
  else
    viewer = (
      <FileViewer
        // defaultMode only seeds state: a refresh that loses (or regains) the whole file remounts to re-pick it.
        key={`${src}:${current.path}:${current.content == null ? "patch" : "file"}`}
        path={current.path}
        diff={current.diff}
        content={current.content}
        status={viewerStatus(status)}
        uncommitted={src === "work" && !!status}
        defaultMode={(src !== "work" && status) || (current.content == null && current.diff) ? "diff" : "code"}
        highlight={highlight}
        // Lookups read the working tree, so a commit's or HEAD's lines would resolve the wrong spot.
        onIdentifierClick={src === "work" ? nav.onIdentifierClick : undefined}
        scrollToLine={scroll?.line}
        scrollKey={scroll?.key}
      />
    );

  let rail: ReactNode = null;
  if (panel === "changes")
    // Changes are working-tree edits, so a click leaves compare.
    rail = (
      <ChangesPanel
        changes={changes}
        branches={branches}
        head={head}
        onSwitch={switchTo}
        selected={selected}
        onOpen={(p) => open(p, {}, { cmp: null })}
      />
    );
  else if (panel === "history") rail = <HistoryPanel root={root} sha={commit?.sha ?? null} onPick={pickCommit} />;
  else if (showRail) rail = <Outline items={outline} onJump={jump} />;

  return (
    <>
      {tools &&
        createPortal(
          <>
            <CodeBranchPicker changes={changes} branches={branches} head={head} onSwitch={switchTo} />
            <CodeTerminalButton project={project} root={root} repoName={repoName} />
          </>,
          tools,
        )}
      {/* An open Changes panel shows the error itself; never both. */}
      {changes.checkoutError && panel !== "changes" && (
        <p className="cv-checkout-err" role="alert" data-testid="code-checkout-error">
          Couldn't switch to <b>{target}</b>: {changes.checkoutError}{" "}
          <button type="button" data-testid="code-checkout-error-dismiss" onClick={() => changes.setCheckoutError("")}>
            dismiss
          </button>
        </p>
      )}
      <div
        ref={bodyRef}
        className={`cv-body${showRail ? "" : " cv-norail"}${panel !== "outline" ? " cv-widerail" : ""}${stack ? " cv-stack" : ""}`}
        data-testid="code-body"
      >
        <div className="cv-side">
          <FileSearch root={root} paths={paths} request={searchRequest} onRequestHandled={onSearchHandled} onOpen={open} />
          <div className="cv-tree">{tree}</div>
        </div>
        <div className="cv-main">
          <div className="cv-backbar" data-testid="code-backbar">
            <button type="button" data-testid="code-back" disabled={!nav.canBack} onClick={nav.back}>
              ← Back
            </button>
            {nav.notice && (
              <span className="cv-notice" role="status">
                No definition found
              </span>
            )}
            {nav.choices && <DefinitionChooser choices={nav.choices} onChoose={nav.choose} onDismiss={nav.dismiss} />}
            {commit && (
              <span className="cv-mode" data-testid="code-commit-indicator">
                Commit <code>{commit.shortSha}</code> {commit.message}
                <button type="button" data-testid="code-commit-exit" onClick={leaveCommit}>
                  Exit
                </button>
              </span>
            )}
            {cmp && (
              <span className="cv-mode" data-testid="code-compare-indicator">
                Comparing with {cmp}
                <button type="button" data-testid="code-compare-exit" onClick={() => setParams({ cmp: null })}>
                  Exit compare
                </button>
              </span>
            )}
            <span className="cv-tools">
              <button type="button" data-testid="code-changes-toggle" aria-pressed={panel === "changes"} onClick={() => togglePanel("changes")}>
                Changes {changedCount}
              </button>
              <button type="button" data-testid="code-history-toggle" aria-pressed={panel === "history"} onClick={() => togglePanel("history")}>
                History
              </button>
            </span>
          </div>
          <div className="cv-viewer">{viewer}</div>
        </div>
        {rail}
      </div>
    </>
  );
}

/** HEAD's sha while it is detached; re-asked with every git read of the repo (`git-change`, a write). */
function useDetachedHead(root: string, detached: boolean): string | null {
  const { data } = useQuery({ ...gitQueries.resolve(root, "HEAD"), enabled: detached });
  return detached ? (data ?? null) : null;
}

/** Browse a linked repo or one of its worktrees: switcher in the context slot, search + tree, viewer, outline. */
export default function CodeView({ project, repos, params, setParams, contextSlot, searchRequest, onSearchHandled }: ReposViewProps) {
  const worktrees = useWorktrees(repos);
  const named = params.get("repo");
  // Older links carry the repo's path instead of its name. A name several entries share
  // means the present one, which is the one a defaulted tab pinned.
  const lookup = (key: string) =>
    repos.find((r) => r.name === key && r.present) ?? repos.find((r) => r.name === key) ?? repos.find((r) => r.path === key);
  const byName = named ? lookup(named) : undefined;
  const repo = byName ?? repos.find((r) => r.present);
  // Rewrite a path only when its name leads back to the same entry; else keep the path.
  const legacy = !!byName && byName.name !== named && lookup(byName.name) === byName;
  const unknown = !!named && repos.length > 0 && !byName;
  const asked = params.get("wt");
  const listed = repo ? worktrees[repo.name] : undefined;
  // The URL is untrusted: only a listed worktree of this repo is ever read.
  const wt = asked && listed?.some((w) => w.path === asked) ? asked : null;
  const waiting = !!asked && !!repo?.present && !listed;
  const root = repo?.present && !waiting ? (wt ?? repo.path) : null;

  // A path becomes the name; an unknown repo drops its file rather than open it in the fallback repo.
  useEffect(() => {
    if (legacy && byName) setParams({ repo: byName.name });
    else if (unknown) setParams({ repo: null, wt: null, file: null, line: null, cmp: null });
  }, [legacy, unknown, byName, setParams]);

  // Pin a defaulted repo in the URL: a later presence change (a clone) must not move this tab to another repo.
  const defaulted = !named && repo ? repo.name : null;
  useEffect(() => {
    if (defaulted) setParams({ repo: defaulted });
  }, [defaulted, setParams]);

  const stale = !!asked && !!listed && !wt;
  // Drop a wt the listing doesn't know, so the URL matches what is shown.
  useEffect(() => {
    if (stale) setParams({ wt: null });
  }, [stale, setParams]);

  // State, not a ref: RootCode portals into it and must re-render once it exists.
  const [tools, setTools] = useState<HTMLElement | null>(null);

  const pick = (name: string, path: string | null) => setParams({ repo: name, wt: path, file: null, line: null, cmp: null });

  let body: ReactNode;
  if (repos.length === 0) body = <p className="cv-msg">This project has no linked repositories.</p>;
  else if (!repo) body = <p className="cv-msg">None of this project's linked repositories are on this machine.</p>;
  else if (waiting) body = <p className="cv-msg">Listing worktrees…</p>;
  else if (!root) body = <p className="cv-msg">{repo.name} is not on this machine. Pick another repository above.</p>;
  else if (unknown) body = null;
  else
    body = (
      <RootCode
        key={root}
        project={project}
        repoName={repo.name}
        root={root}
        tools={tools}
        params={params}
        setParams={setParams}
        searchRequest={searchRequest}
        onSearchHandled={onSearchHandled}
      />
    );

  return (
    <div className="cv" data-testid="code-view">
      {contextSlot &&
        createPortal(
          <>
            <RefSwitcher
              project={project}
              repos={repos}
              worktrees={worktrees}
              repo={repo?.name ?? null}
              wt={wt}
              onPick={pick}
              root={root}
              compare={params.get("cmp")}
              onCompare={(ref) => setParams({ cmp: ref })}
            />
            {/* The open checkout's branch picker and Terminal, portalled in by RootCode. */}
            <span className="cv-ctx-tools" ref={setTools} />
          </>,
          contextSlot,
        )}
      {body}
    </div>
  );
}
