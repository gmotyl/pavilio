import { skipToken, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { Worktree } from "../../../shared/api/git";
import { ApiError, bodyError } from "../../lib/api/client";
import { gitApi } from "../../lib/api/git";
import { gitQueries } from "../../lib/query/keys";
import { refreshProjects, type RepoEntry } from "../projects/useProjects";
import "./Code.css";

/** The repo segment a null root observes: no checkout path nor the workspace repo (`""`) equals it. */
const NO_ROOT = "(no root)";

/** Each present repo's checkouts, main first; a failed listing falls back to the main checkout alone. */
export type WorktreeMap = Record<string, Worktree[]>;

/**
 * Worktrees of every present repo, from the cached `gitQueries.worktrees` read; a missing repo is
 * never queried. A repo shows once its listing is in, and a listing still valid for a repo stays
 * while the repo list changes, so the open checkout is not unmounted.
 */
export function useWorktrees(repos: RepoEntry[]): WorktreeMap {
  const present = repos.filter((r) => r.present);
  return useQueries({
    queries: present.map((r) => gitQueries.worktrees(r.path)),
    // The cache keeps the combined map referentially stable while its contents are unchanged.
    combine: (results) => {
      const map: WorktreeMap = {};
      results.forEach(({ data }, i) => {
        if (data) map[present[i].name] = data;
      });
      return map;
    },
  });
}

interface Props {
  /** Owning project; with a cloneable repo, a missing repo can be cloned. */
  project?: string;
  repos: RepoEntry[];
  worktrees: WorktreeMap;
  /** Open repo name and worktree path (null = its main checkout). */
  repo: string | null;
  wt: string | null;
  onPick: (repo: string, wt: string | null) => void;
  /** Directory the open checkout reads from; null hides Compare with…. */
  root?: string | null;
  /** Ref the tree is compared against, if any. */
  compare?: string | null;
  onCompare?: (ref: string) => void;
}

/**
 * The row that is the linked path itself (picked as `wt: null`). Usually the main checkout,
 * but a linked path may be a secondary worktree; an unmatched path keeps the first row.
 */
const homeIndex = (list: Worktree[], linked: string | undefined) => Math.max(0, list.findIndex((w) => w.path === linked));

const branchLabel = (w: Worktree | undefined) => (w ? (w.branch ?? `detached ${w.head.slice(0, 7)}`) : null);

type CloneState = "busy" | { error: string } | undefined;

/** A linked repo absent here: its path, and Clone when repos.json names a remote (never sent to the client). */
function MissingRepo({ repo: r, canClone, state, onClone }: { repo: RepoEntry; canClone: boolean; state: CloneState; onClone: () => void }) {
  return (
    <>
      <div className="cv-sw-missing-row">
        <button type="button" className="cv-sw-row" data-testid={`repo-switcher-missing-${r.name}`} disabled>
          <span className="cv-sw-path" title={r.path}>
            {r.path}
          </span>
          <span className="cv-sw-missing">Not on this machine</span>
        </button>
        {canClone && r.cloneable && (
          <button
            type="button"
            className="cv-sw-clone"
            data-testid={`repo-switcher-clone-${r.name}`}
            title={`Clone into ${r.path}`}
            disabled={state === "busy"}
            onClick={onClone}
          >
            {state === "busy" ? "Cloning…" : "Clone"}
          </button>
        )}
      </div>
      {typeof state === "object" && (
        <p className="cv-sw-clone-err" role="alert">
          {state.error}
        </p>
      )}
    </>
  );
}

/** Context-slot button + popover: repos grouped, each with its main checkout then its worktrees. */
export default function RefSwitcher({ project, repos, worktrees, repo, wt, onPick, root = null, compare = null, onCompare }: Props) {
  const [open, setOpen] = useState(false);
  // Picking a ref to compare with: the branch list takes over the popover body.
  const [picking, setPicking] = useState(false);
  const [filter, setFilter] = useState("");
  const client = useQueryClient();
  const [cloning, setCloning] = useState<Record<string, Exclude<CloneState, undefined>>>({});
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Uncommitted counts are read while the popover is open: the cached status of each checkout,
  // shared with its Changes panel, refetched once 30 s old.
  const paths = open ? Object.values(worktrees).flatMap((list) => list.map((w) => w.path)) : [];
  const dirty = useQueries({
    queries: paths.map((path) => gitQueries.status(path)),
    combine: (results) => Object.fromEntries(results.flatMap(({ data }, i) => (data ? [[paths[i], data.length]] : []))) as Record<string, number>,
  });

  // Refs to compare against, read while picking is possible. Keyed on whether compare is
  // offered, not the callback, which is new every render.
  const canCompare = !!onCompare;
  // No root reads nothing: a null root must not observe the workspace repo's `""` key.
  const listed = useQuery({
    ...gitQueries.branches(root ?? NO_ROOT),
    ...(root ? {} : { queryFn: skipToken }),
    enabled: open && canCompare,
  }).data?.branches;

  const close = () => {
    setOpen(false);
    setPicking(false);
  };

  // The server's identity: project, name and path (repos.json may repeat a name, other projects too).
  const cloneKey = (name: string, path: string) => `${project ?? ""}\0${name}\0${path}`;
  const clone = async ({ name, path }: RepoEntry) => {
    if (!project) return;
    const key = cloneKey(name, path);
    setCloning((c) => ({ ...c, [key]: "busy" }));
    let error = "";
    try {
      await gitApi.clone({ project, repo: name, path });
    } catch (e) {
      if (e instanceof ApiError) error = bodyError(e.body) ?? `HTTP ${e.status}`;
      else error = e instanceof Error ? e.message : String(e);
    }
    if (!error) await refreshProjects(client);
    setCloning(({ [key]: _, ...rest }) => (error ? { ...rest, [key]: { error } } : rest));
  };

  // The cache key is the checkout's, so another checkout's branches never show (or are picked) here.
  const branches = root && Array.isArray(listed) ? listed.filter((b): b is string => typeof b === "string") : [];
  const shown = filter ? branches.filter((b) => b.toLowerCase().includes(filter.toLowerCase())) : branches;

  const list = repo ? worktrees[repo] : undefined;
  const current = list ? (wt ? list.find((w) => w.path === wt) : list[homeIndex(list, repos.find((r) => r.name === repo)?.path)]) : undefined;

  return (
    <div className="cv-sw" ref={rootRef}>
      <button
        type="button"
        className="cv-sw-btn"
        data-testid="repo-switcher"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {repo ? (
          <>
            <span className="pr-repo">{repo}</span>
            {branchLabel(current) && <span className="cv-sw-branch">{branchLabel(current)}</span>}
            <span className="cv-sw-path">{wt ?? current?.path ?? repos.find((r) => r.name === repo)?.path}</span>
          </>
        ) : (
          <span className="cv-sw-path">Pick a repository</span>
        )}
        <span className="cv-sw-car" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <div className="cv-sw-pop" role="dialog" aria-label="Pick a repository or worktree">
          {root && onCompare && !picking && (
            // Pinned above the scrolling list so a long worktree list never hides it.
            <button
              type="button"
              className="cv-sw-row cv-sw-compare"
              data-testid="compare-with-toggle"
              onClick={() => {
                setFilter("");
                setPicking(true);
              }}
            >
              {compare ? `Comparing with ${compare} — change…` : "Compare with…"}
            </button>
          )}
          {picking && root && onCompare ? (
            <div className="cv-sw-cmp">
              <div className="cv-sw-cmp-head">
                <button type="button" className="cv-sw-cmp-back" data-testid="compare-with-back" onClick={() => setPicking(false)}>
                  ← Worktrees
                </button>
                <input
                  type="search"
                  aria-label="Filter branches"
                  placeholder="Filter branches…"
                  value={filter}
                  autoFocus
                  spellCheck={false}
                  onChange={(e) => setFilter(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && shown[0]) {
                      close();
                      onCompare(shown[0]);
                    }
                  }}
                />
              </div>
              <div className="cv-sw-list" role="listbox" aria-label="Compare with" data-testid="compare-with-list">
                {shown.length === 0 && <p className="cv-msg">No matching branches</p>}
                {shown.map((b) => (
                  <button
                    key={b}
                    type="button"
                    role="option"
                    aria-selected={b === compare}
                    className="cv-sw-row"
                    data-testid={`compare-with-option-${b}`}
                    title={b}
                    onClick={() => {
                      close();
                      onCompare(b);
                    }}
                  >
                    <span className="cv-sw-branch">{b}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="cv-sw-list" data-testid="repo-switcher-list">
              {repos.length === 0 && <p className="cv-msg">This project has no linked repositories.</p>}
              {repos.map((r) => (
                <div key={`${r.name}\0${r.path}`} className="cv-sw-group" role="group" aria-label={r.name}>
                  <div className="cv-sw-head">{r.name}</div>
                  {!r.present ? (
                    <MissingRepo repo={r} canClone={!!project} state={cloning[cloneKey(r.name, r.path)]} onClone={() => clone(r)} />
                  ) : !worktrees[r.name] ? (
                    <p className="cv-msg">Loading worktrees…</p>
                  ) : (
                    worktrees[r.name].map((w, i, all) => {
                      const home = i === homeIndex(all, r.path);
                      const isCurrent = r.name === repo && (wt ? w.path === wt : home);
                      const n = dirty[w.path];
                      return (
                        <button
                          key={w.path}
                          type="button"
                          className="cv-sw-row"
                          data-testid={`repo-switcher-wt-${w.path}`}
                          aria-current={isCurrent ? "true" : undefined}
                          onClick={() => {
                            close();
                            onPick(r.name, home ? null : w.path);
                          }}
                        >
                          <span className="cv-sw-line">
                            <span className="cv-sw-branch" title={branchLabel(w) ?? undefined}>
                              {branchLabel(w)}
                            </span>
                            {i === 0 && <span className="cv-sw-main">main checkout</span>}
                            {n ? <span className="cv-sw-dirty">{n} uncommitted</span> : null}
                          </span>
                          <span className="cv-sw-path" title={w.path}>
                            {w.path}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
