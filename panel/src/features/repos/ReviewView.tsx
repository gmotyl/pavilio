import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ApiError, statusMessage } from "../../lib/api/client";
import { gitQueries, prsQueries, type OpenedPr } from "../../lib/query/keys";
import type { ChecksState, ReviewComment } from "../../../server/lib/prs/provider";
import FileTree, { type TreeFile } from "./FileTree";
import PrDescription, { prSpeechKey } from "./PrDescription";
import PrSwitcher from "./PrSwitcher";
import ReviewMarkdownFile, { isMarkdownPath } from "./ReviewMarkdownFile";
import { forgeCopy } from "./forgeCopy";
import { prKey } from "./PrRow";
import type { ParamsPatch, ReposViewProps } from "./types";
import { commentCount, groupThreads, type ReviewThread } from "./reviewThreads";
import type { PullRequest } from "./usePrs";
import { useWidth } from "./useWidth";
import { tooLargeMessage, tooLargeSize } from "./tooLarge";
import FileViewer from "./viewer/FileViewer";
import "./Review.css";

const STACK_MAX_WIDTH = 860;

interface ChangedFile {
  path: string;
  status: "M" | "A" | "D" | "R";
  add: number;
  del: number;
}

type Opened =
  | { status: "loading" }
  | { status: "error"; stage: "open" | "changed" | "history"; error: string }
  | { status: "ready"; head: string; base: string; changed: ChangedFile[] };

/** The PR description: null while `open` is in flight, failed when it errored before ever answering. */
type Description = string | null | { failed: true };

/** Review comments: null while loading; a failure keeps the review usable without markers. */
type Comments = ReviewComment[] | { error: string } | null;

// One empty map: the comment lane stays put while comments load or after they fail.
const NO_THREADS: Map<string, ReviewThread> = new Map();

/**
 * The selected file as read at the viewed head and base. Its reads are keyed by both SHAs and keep
 * no placeholder, so after a re-open to a newer head or a retargeted base it shows "Loading…" until
 * that revision's reads land: never the old diff with the new markers (a base change moves the old
 * side's line numbers).
 */
type Loaded = { path: string; head: string } & (
  | { diff?: string; content?: string; binary?: false; tooLarge?: false; error?: string; codeNote?: string }
  | { binary: true; tooLarge?: false }
  | { tooLarge: true; size?: number; binary?: false }
);

// A failed read shows `HTTP <status>`, not the server's `error`.
const message = statusMessage;

/** The error body's `code`, when the server sent one. */
const errorCode = (e: unknown) => (e instanceof ApiError ? (e.body as { code?: string } | null)?.code : undefined);

const CHECKS: Partial<Record<ChecksState, [string, string]>> = {
  pass: ["✓", "Checks passed"],
  fail: ["✕", "Checks failing"],
  running: ["●", "Checks running"],
};

function PrHeader({ pr, viewer }: { pr: PullRequest; viewer: string | null }) {
  const chk = CHECKS[pr.checks];
  const forge = forgeCopy(pr.forge);
  return (
    <header className="rv-head" data-testid="review-header">
      <h2>
        {pr.title} <span className="rv-num">{forge.number(pr.number)}</span>
      </h2>
      <div className="rv-head-row">
        <span className={`rv-state${pr.isDraft ? " rv-state-draft" : ""}`}>{pr.isDraft ? "Draft" : "Open"}</span>
        <span>
          <b>{viewer && pr.author === viewer ? "you" : pr.author}</b> wants to merge <code className="rv-ref">{pr.head}</code> into{" "}
          <code className="rv-ref">{pr.base}</code>
        </span>
        {chk && (
          <span className={`pr-chk pr-chk-${pr.checks}`}>
            {chk[0]} {chk[1]}
          </span>
        )}
        <a className="rv-ext" href={pr.url} target="_blank" rel="noopener noreferrer">
          Open on {forge.name} ↗
        </a>
      </div>
    </header>
  );
}

interface ReviewProps {
  project: string;
  pr: PullRequest;
  viewer: string | null;
  params: URLSearchParams;
  setParams: (patch: ParamsPatch) => void;
}

/** One PR's review; keyed by PR so switching starts from a clean slate and drops stale responses. */
function PrReview({ project, pr, viewer, params, setParams }: ReviewProps) {
  const forge = forgeCopy(pr.forge);
  const repo = pr.repoPath;
  const openQ = useQuery(prsQueries.open(project, repo, pr.number));
  // Independent of the branch fetch: comments come from the forge, not the clone.
  const commentsOptions = prsQueries.comments(project, repo, pr.number);
  const commentsQ = useQuery(commentsOptions);
  const client = useQueryClient();
  // A Retry or Re-open in flight: the review waits for the new answer rather than showing the
  // revision it may replace.
  const [reopening, setReopening] = useState(false);
  // The revision on screen: the first answer of `open`, then only a completed Retry or Re-open.
  // A background answer (reconnect, stale remount) only updates the cache: the review never moves
  // or breaks without the user asking.
  const [viewed, setViewed] = useState<OpenedPr | null>(null);
  // The user's own Retry or Re-open failed: its error replaces the review, a background one never does.
  const [reopenError, setReopenError] = useState<unknown>(null);
  // Comments asked for again by the user: none shown until that answer lands, so a retargeted
  // base never carries the old list onto its diff.
  const [commentsReloading, setCommentsReloading] = useState(false);
  // The comments on screen, held like `viewed`: the first answer, then only the user's own
  // refetch. A background answer (same head, retargeted base) would otherwise land on the old diff.
  const [shownComments, setShownComments] = useState<ReviewComment[] | null>(null);
  // The user's own comments refetch failed: its error replaces the markers, a background one never does.
  const [commentsError, setCommentsError] = useState<unknown>(null);
  if (!viewed && !reopening && openQ.data) setViewed(openQ.data);
  if (!shownComments && !commentsReloading && commentsQ.data) setShownComments(commentsQ.data);
  const [changedOnly, setChangedOnly] = useState(true);
  // Bound to its file: a line is meaningless on another one. A link's line
  // without a file (old links opened the first file) is ignored.
  const [scroll, setScroll] = useState<{ line: number; side?: "old" | "new"; key: number; file: string } | null>(() => {
    const line = Number(params.get("line"));
    const file = params.get("file");
    return line > 0 && file ? { line, key: 0, file } : null;
  });
  const [bodyRef, width] = useWidth<HTMLDivElement>();

  // Shown only with no revision on screen yet, or for the user's own Retry / Re-open.
  const openError = reopening ? null : (reopenError ?? (!viewed && openQ.isError ? openQ.error : null));
  // The SHAs `open` resolved, not the PR refs: another tab re-opening the PR moves the refs, and
  // the review must stay on one revision. Every read below is pinned to them.
  const at = !reopening && !openError ? (viewed ?? undefined) : undefined;
  const changedQ = useQuery({
    ...gitQueries.changed(repo, at?.base ?? "", at?.head ?? ""),
    // Nothing to compare until `open` answers. Leaving this key while a re-open runs also
    // re-reads a failed listing when the same SHAs come back.
    ...(at ? {} : { queryFn: skipToken }),
  });

  let opened: Opened;
  if (openError)
    // No merge base: a shallow clone missing history; re-opening deepens it, a plain retry would not.
    opened = { status: "error", stage: errorCode(openError) === "no-merge-base" ? "history" : "open", error: message(openError) };
  else if (!at) opened = { status: "loading" };
  else if (changedQ.isError)
    opened = { status: "error", stage: errorCode(changedQ.error) === "no-merge-base" ? "history" : "changed", error: message(changedQ.error) };
  else if (!changedQ.data) opened = { status: "loading" };
  else opened = { status: "ready", head: at.head, base: at.base, changed: changedQ.data as ChangedFile[] };

  // A description once shown stays through a retry; one that failed is asked for again.
  const description: Description = viewed ? (viewed.body ?? "") : openError ? { failed: true } : null;
  // A failure shows only before any comments were shown, or for the user's own refetch.
  const comments: Comments = commentsReloading
    ? null
    : commentsError
      ? { error: message(commentsError) }
      : (shownComments ?? (commentsQ.isError && !commentsQ.isFetching ? { error: message(commentsQ.error) } : null));
  // A background answer that differs from the comments on screen (structural sharing keeps an
  // equal answer the same reference): offer Re-open, don't overlay it.
  const commentsMoved = !commentsReloading && !!shownComments && !!commentsQ.data && commentsQ.data !== shownComments;

  /** Retry, Re-open: `open` again (new SHAs mean new keys), and the comments too when asked. */
  const reopen = ({ comments: withComments }: { comments: boolean }) => {
    setReopening(true);
    setReopenError(null);
    if (withComments) {
      setCommentsReloading(true);
      setCommentsError(null);
      // A background read in flight was asked before the click, maybe before a retarget, and a
      // refetch joins it when the query holds no data yet: cancel it, so the list shown is one
      // asked for now.
      void client
        .cancelQueries({ queryKey: commentsOptions.queryKey, exact: true })
        .then(() => commentsQ.refetch())
        .then((r) => {
          if (r.isSuccess) setShownComments(r.data);
          else setCommentsError(r.error);
          setCommentsReloading(false);
        });
    }
    void openQ.refetch().then((r) => {
      if (r.isSuccess) setViewed(r.data);
      else setReopenError(r.error);
      setReopening(false);
    });
  };

  // A background answer for another revision than the one on screen: offer Re-open, don't switch.
  const moved = !!viewed && !reopening && !!openQ.data && (openQ.data.head !== viewed.head || openQ.data.base !== viewed.base);

  const ready = opened.status === "ready" ? opened : null;
  const head = ready?.head;

  // Listed at the viewed head: a re-open to a newer head lists the repo again.
  const treeQ = useQuery({
    ...gitQueries.tree(repo, head ?? ""),
    ...(head && !changedOnly ? {} : { queryFn: skipToken }),
  });
  const whole: TreeFile[] | { error: string } | null = treeQ.isError
    ? { error: message(treeQ.error) }
    : ((treeQ.data as TreeFile[] | undefined) ?? null);

  // Comments load apart from `open`: after a push they can carry line numbers for a newer
  // head than the diff shown. Only those made at the viewed head are overlaid. A retargeted
  // base keeps `commitId` but moves old-side lines, so only the user's comments request (Retry,
  // Re-open) replaces the list shown; it re-runs `open` with it, and shows no comments until
  // its own answer lands.
  const { threads, stale: commentsStale } = useMemo(() => {
    if (!Array.isArray(comments) || !head) return { threads: null, stale: false };
    const atHead = comments.filter((c) => c.commitId === head);
    return { threads: groupThreads(atHead), stale: atHead.length < comments.length };
  }, [comments, head]);

  const stale = commentsStale || moved || commentsMoved;

  const changedByPath = useMemo(() => new Map((ready?.changed ?? []).map((f) => [f.path, f])), [ready?.changed]);

  const files = useMemo<TreeFile[]>(() => {
    const changed = ready?.changed ?? [];
    if (changedOnly || !Array.isArray(whole)) return changed;
    const seen = new Set<string>();
    const merged = whole.map((f) => {
      seen.add(f.path);
      return changedByPath.get(f.path) ?? f;
    });
    // Deleted files are absent at head but still part of the review.
    return [...merged, ...changed.filter((f) => !seen.has(f.path))];
  }, [ready?.changed, changedOnly, whole, changedByPath]);

  const counted = useMemo<TreeFile[]>(() => {
    if (!threads) return files;
    return files.map((f) => {
      const n = commentCount(threads.get(f.path));
      return n > 0 ? { ...f, comments: n } : f;
    });
  }, [files, threads]);

  // No file: the Description entry.
  const selected = params.get("file") || null;
  const change = selected ? changedByPath.get(selected) : undefined;

  // The selected file: its patch when it changed, and its content at head unless it was deleted.
  const path = selected ?? "";
  const diffQ = useQuery({
    ...gitQueries.diffRef(repo, ready?.base ?? "", head ?? "", path),
    ...(ready && change ? {} : { queryFn: skipToken }),
  });
  const fileQ = useQuery({
    ...gitQueries.file(repo, head ?? "", path),
    ...(ready && selected && change?.status !== "D" ? {} : { queryFn: skipToken }),
  });
  const current = ((): Loaded | null => {
    if (!ready || !selected) return null;
    const base = { path: selected, head: ready.head };
    if (diffQ.isError) return { ...base, error: message(diffQ.error) };
    if (change && diffQ.data === undefined) return null;
    const diff = change ? diffQ.data : undefined;
    if (change?.status === "D") return { ...base, diff };
    if (fileQ.isError) return { ...base, error: message(fileQ.error) };
    const read = fileQ.data;
    if (!read) return null;
    if ("content" in read) return { ...base, diff, content: read.content };
    if (read.refused === 415) return { ...base, binary: true };
    // A patch already in hand outranks the whole file (huge file, submodule pointer): only Code mode is lost.
    if (diff && (read.refused === 413 || read.refused === 404)) {
      const why = read.refused === 413 ? "too large to load" : "not a readable file at the PR head";
      return { ...base, diff, codeNote: `The whole file is ${why}; Diff shows the changes.` };
    }
    if (read.refused === 413) return { ...base, tooLarge: true, size: tooLargeSize(read.body) };
    return { ...base, error: `HTTP ${read.refused}` };
  })();

  // Description opens at the top, not at the scroll offset of the diff left behind.
  const mainRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (selected === null && mainRef.current) mainRef.current.scrollTop = 0;
  }, [selected]);

  const select = (path: string | null) => {
    setScroll(null);
    setParams({ file: path, line: null });
  };

  const stack = width !== null && width < STACK_MAX_WIDTH;
  const scrollHere = scroll && scroll.file === selected ? scroll : null;

  let tree: ReactNode;
  if (opened.status === "error" && opened.stage === "history")
    tree = (
      <div className="rv-msg" role="alert">
        This clone is missing history needed to compare this PR with its base.{" "}
        <button type="button" data-testid="review-fetch-history" onClick={() => reopen({ comments: false })}>
          Fetch more history
        </button>
      </div>
    );
  else if (opened.status === "error")
    tree = (
      <div className="rv-msg" role="alert">
        {opened.stage === "open" ? "Couldn't fetch this PR's branch" : "Couldn't load this PR's changes"} ({opened.error}).{" "}
        <button type="button" data-testid="review-retry" onClick={() => reopen({ comments: false })}>
          Retry
        </button>
      </div>
    );
  else if (!ready) tree = <p className="rv-msg">Fetching the PR's branch…</p>;
  else
    tree = (
      <>
        {!changedOnly && whole && !Array.isArray(whole) && (
          <p className="rv-msg" role="status">
            Couldn't list the repo at the PR head ({whole.error}).{" "}
            <button type="button" data-testid="review-tree-retry" onClick={() => void treeQ.refetch()}>
              Retry
            </button>
          </p>
        )}
        {changedOnly && ready.changed.length === 0 ? (
          <p className="rv-msg">This pull request changes no files.</p>
        ) : (
          <FileTree files={counted} selected={selected ?? undefined} reveal={ready.changed[0]?.path} onSelect={select} changedOnly={changedOnly} aria-label="Pull request files" />
        )}
      </>
    );

  let viewerPane: ReactNode;
  if (!selected)
    viewerPane = <PrDescription project={project} pr={pr} body={typeof description === "object" && description !== null ? undefined : description} />;
  else if (!ready) viewerPane = null;
  else if (!current) viewerPane = <p className="fv-empty">Loading {selected}…</p>;
  else if (current.binary) viewerPane = <p className="fv-empty">{selected} is a binary file and can't be shown.</p>;
  else if (current.tooLarge) viewerPane = <p className="fv-empty">{tooLargeMessage(current.size)}</p>;
  else if (current.error) viewerPane = <p className="fv-empty" role="alert">Couldn't load {selected} ({current.error}).</p>;
  else
    viewerPane = (
      <>
        {current.codeNote && (
          <p className="rv-msg" role="status" data-testid="review-code-note">
            {current.codeNote}
          </p>
        )}
        <FileViewer
          key={current.path}
          path={current.path}
          diff={current.diff}
          content={current.content}
          status={change?.status === "R" ? "M" : change?.status}
          counts={change ? { add: change.add, del: change.del } : undefined}
          defaultMode={change ? "diff" : "code"}
          scrollToLine={scrollHere?.line}
          scrollSide={scrollHere?.side}
          scrollKey={scrollHere?.key}
          comments={threads?.get(current.path) ?? NO_THREADS}
          commentSpeechKey={prSpeechKey(project, pr)}
          viewer={viewer}
          forge={pr.forge}
          rendered={
            // A deleted file has nothing at head to render.
            isMarkdownPath(current.path) && change?.status !== "D" ? (
              <ReviewMarkdownFile
                speechKey={`${prSpeechKey(project, pr)}/f/${current.path}`}
                content={current.content}
                // A codeNote is already shown above the viewer.
                note={current.codeNote ? undefined : "File content is not loaded."}
                linkBase={forge.blobUrl(pr.url, current.head, current.path)}
                imageBase={forge.rawUrl(pr.url, current.head, current.path)}
              />
            ) : undefined
          }
        />
      </>
    );

  return (
    <>
      <PrHeader pr={pr} viewer={viewer} />
      <div
        ref={bodyRef}
        className={`rv-body${stack ? " rv-stack" : ""}`}
        data-testid="review-body"
      >
        <div className="rv-side" data-testid="review-tree">
          <div className="rv-treehead">
            <span>
              at <code className="rv-ref">{pr.head}</code>
            </span>
            <label className="rv-toggle">
              <input type="checkbox" checked={changedOnly} onChange={(e) => {
                  // A failed listing is read again on the next untick: re-enabling a key that holds
                  // no data fetches it.
                  setChangedOnly(e.target.checked);
                }} /> Changed files only
            </label>
          </div>
          {/* A sibling of the tree: neither the branch fetch nor "Changed files only" moves it. */}
          <button
            type="button"
            className="rv-descentry"
            data-testid="review-desc-entry"
            aria-current={selected === null ? "true" : undefined}
            onClick={() => select(null)}
          >
            <span className="rv-descentry-ico" aria-hidden="true">
              ☰
            </span>
            Description
            <span className="rv-descentry-num" aria-hidden="true">
              PR {forge.number(pr.number)}
            </span>
          </button>
          <hr className="rv-sep" />
          {tree}
        </div>
        <div className="rv-main" ref={mainRef}>
          {stale && (
            <p className="rv-msg" role="status" data-testid="review-stale-note">
              This PR changed since it was opened — markers may be out of date.{" "}
              <button
                type="button"
                data-testid="review-stale-reopen"
                // Both again: the diff moves to the new head, and comments older than it catch up.
                onClick={() => reopen({ comments: true })}
              >
                Re-open
              </button>
            </p>
          )}
          {comments && !Array.isArray(comments) && (
            <p className="rv-msg" role="status" data-testid="review-comments-note">
              Couldn't load review comments ({comments.error}).{" "}
              <button
                type="button"
                data-testid="review-comments-retry"
                // The branch again too: the PR may have been retargeted since it was opened.
                onClick={() => reopen({ comments: true })}
              >
                Retry
              </button>
            </p>
          )}
          {viewerPane}
        </div>
      </div>
    </>
  );
}

/** Read-only PR review: switcher in the context slot, header, file list led by the PR description, viewer. */
export default function ReviewView({ project, repos, prs, filter, setFilter, params, setParams, contextSlot }: ReposViewProps) {
  const key = params.get("pr");
  const pr = key ? prs.all.find((p) => prKey(p) === key) : undefined;

  const pick = (picked: PullRequest) => setParams({ pr: prKey(picked), file: null, line: null });
  const { revalidate, loading } = prs;
  // A PR opened since the list loaded: refetch rather than call it gone. Once per
  // project + PR, so a slow list for a closed PR can't loop; Retry stays manual.
  const revalidated = useRef<string | null>(null);
  useEffect(() => {
    const once = `${project}\0${key}`;
    if (!key || pr || loading || revalidated.current === once) return;
    revalidated.current = once;
    revalidate();
  }, [project, key, pr, loading, revalidate]);

  let body: ReactNode;
  if (!key) body = <p className="rv-msg">Pick a pull request from the switcher above.</p>;
  // Keyed by the clone, not the display name: a repo repointed under the same
  // name with the same PR number is another PR, and must not keep this one's state.
  else if (pr) body = <PrReview key={`${pr.repoPath}#${pr.number}`} project={project} pr={pr} viewer={pr.viewer || null} params={params} setParams={setParams} />;
  else if (prs.error)
    body = (
      <p className="rv-msg" role="alert">
        Couldn't load pull requests ({prs.error}).{" "}
        <button type="button" data-testid="review-prs-retry" onClick={prs.reload}>
          Retry
        </button>
      </p>
    );
  else if (prs.loading) body = <p className="rv-msg">Loading pull request…</p>;
  else body = <p className="rv-msg">{key} is not an open pull request in this project. Pick another from the switcher above.</p>;

  return (
    <div className="rv" data-testid="review-view">
      {contextSlot &&
        createPortal(
          <PrSwitcher
            project={project}
            repos={repos}
            prs={prs}
            filter={filter}
            setFilter={setFilter}
            current={pr}
            currentKey={key}
            onPick={pick}
          />,
          contextSlot,
        )}
      {body}
    </div>
  );
}
