import { Router } from "express";
import multer from "multer";
import { randomBytes } from "crypto";
import { lstatSync, readFileSync } from "fs";
import { promises as fs } from "fs";
import { join, resolve } from "path";
import { tmpdir, userInfo } from "os";
import {
  createSession,
  listSessions,
  closeSession,
  updateSession,
  getSessionOwner,
  setSessionAgent,
} from "../lib/terminal-manager.js";
import { appendReconnectMetric } from "../lib/reconnect-log.js";
import { getConfig } from "../config.js";
import { listOsUsers } from "../lib/os-users.js";
import { getDefaultUser } from "../lib/project-default-user.js";
import { isProjectDir } from "../lib/project-dir.js";
import { isDirectoryOnThisMachine } from "../lib/discovery.js";
import { expandHome } from "../lib/paths.js";
import { parseBody } from "../lib/api/parse-body.js";
import { agentBindingBody, createSessionBody, restoreBody } from "../../shared/api/terminal.js";
import { restorableSessions, restoreSessions } from "../lib/session-restore.js";

/**
 * The single expansion used for a requested directory: the presence check, the
 * path handed back to the client and the session cwd all go through it, so they
 * can never disagree (e.g. `~//repo`).
 */
function expandPath(p: string): string {
  return resolve(expandHome(p));
}

const router = Router();

router.get("/sessions", (_req, res) => {
  res.json(listSessions());
});

router.get("/os-users", (_req, res) => {
  // homeDir/shell are internal spawn details, not for the client — never
  // widen this beyond username without re-checking every caller.
  res.json(listOsUsers().map(({ username }) => ({ username })));
});

router.post("/sessions", (req, res) => {
  // Only `todo` goes through the contract; the other fields keep their
  // historical lenient handling below.
  const parsed = parseBody(createSessionBody, req, res);
  if (parsed === null) return;
  const todo = parsed?.todo;
  const { cwd, cols = 80, rows = 24, project = "", name, runAsUser } = req.body ?? {};
  const effectiveCwd =
    cwd && typeof cwd === "string"
      ? expandPath(cwd)
      : resolve(getConfig().projectsDir, "..");
  // Checked on the cwd as requested, before createSession's run-as
  // translation: the translated path is the same shared tree seen through the
  // target's `~/git` link, and a target without that link falls back to its
  // home inside createSession — so judging the translated path would refuse a
  // directory that exists. The omitted-cwd default is never refused here.
  if (cwd && typeof cwd === "string" && !isDirectoryOnThisMachine(effectiveCwd)) {
    return res.status(400).json({
      code: "cwd-missing",
      path: effectiveCwd,
      error: `Directory not on this machine: ${effectiveCwd}`,
    });
  }
  // An explicit runAsUser in the body always wins; only an omitted (or
  // non-string/empty) value falls back to the project's stored default.
  const effectiveRunAsUser =
    typeof runAsUser === "string" && runAsUser ? runAsUser : getDefaultUser(project);
  try {
    const session = createSession({
      cwd: effectiveCwd,
      cols,
      rows,
      project,
      name,
      runAsUser: effectiveRunAsUser,
      ...(todo ? { todo } : {}),
    });
    res.status(201).json(session);
  } catch (err) {
    // Matched by code, not instanceof: shutdown has begun and the final sweep
    // must not race a fresh PTY.
    if ((err as { code?: string }).code === "PANEL_SHUTTING_DOWN") {
      res.status(503).json({ error: "Panel is shutting down" });
      return;
    }
    throw err;
  }
});

router.patch("/sessions/:id", (req, res) => {
  // Only `name` is read. A `color` from a stale client is ignored rather than
  // rejected: PATCH is a partial update, and failing the whole request over one
  // field the model no longer has would break that client's renames too.
  // `project` moves the session: only discovered, live projects qualify —
  // archived ones sit under `archived/` and fail the discovery rule, and a
  // symlinked dir is skipped by discovery (Dirent.isDirectory), so lstat here too.
  const { name, project } = req.body ?? {};
  const updates: { name?: string; project?: string } = { name };
  if (project !== undefined) {
    const { projectsDir } = getConfig();
    if (
      typeof project !== "string" ||
      !isProjectDir(projectsDir, project) ||
      !lstatSync(join(projectsDir, project), { throwIfNoEntry: false })?.isDirectory()
    ) {
      return res.status(400).json({ error: "Unknown or archived project" });
    }
    updates.project = project;
  }
  const ok = updateSession(req.params.id, updates);
  if (!ok) return res.status(404).json({ error: "Session not found" });
  res.json({ ok: true });
});

// Called by an agent's Stop hook running inside the session: binds the
// conversation so a restore can resume it. A new binding replaces the old one.
router.put("/sessions/:id/agent", (req, res) => {
  const agent = parseBody(agentBindingBody, req, res);
  if (agent === null) return;
  if (!setSessionAgent(req.params.id, agent)) {
    return res.status(404).json({ error: "Session not found" });
  }
  res.status(204).end();
});

// The saved sessions the restore dialog offers: only while nothing is live.
router.get("/restorable", (_req, res) => {
  res.json({ sessions: restorableSessions() });
});

// Recreates the chosen snapshot sessions with their saved ids; each failure
// is reported in `skipped` and does not stop the others. A recreated session
// whose agent could not be resumed (its cwd is gone) is reported in `notes`.
router.post("/restore", (req, res) => {
  const body = parseBody(restoreBody, req, res);
  if (body === null) return;
  const result = restoreSessions(body.ids, {
    fallbackCwd: resolve(getConfig().projectsDir, ".."),
  });
  res.status(201).json(result);
});

router.delete("/sessions/:id", async (req, res) => {
  let outcome: Awaited<ReturnType<typeof closeSession>>;
  try {
    outcome = await closeSession(req.params.id);
  } catch (err) {
    // An async handler's rejection would escape Express 4 as an unhandled
    // rejection, so answer it here.
    console.error(`[terminal] closing session ${req.params.id} failed:`, err);
    return res.status(500).json({ error: "Session close failed" });
  }
  if (outcome === "not-found") {
    return res.status(404).json({ error: "Session not found" });
  }
  if (outcome === "still-alive") {
    return res.status(500).json({ error: "Session did not exit" });
  }
  res.json({ ok: true });
});

router.post("/reconnect-log", (req, res) => {
  const b = req.body ?? {};
  const num = (v: unknown) => (typeof v === "number" ? v : undefined);
  const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined);
  try {
    appendReconnectMetric({
      sessionId: typeof b.sessionId === "string" ? b.sessionId : undefined,
      blankAtClick: bool(b.blankAtClick),
      wsReadyState: num(b.wsReadyState),
      pingMs: num(b.pingMs),
      frameMs: num(b.frameMs),
      cols: num(b.cols),
      rows: num(b.rows),
      stale: bool(b.stale),
      // Forwarded as sent. Keeping the trigger column an enum is the log's
      // job, in one place: appendReconnectMetric coerces a present value and
      // leaves an absent one absent. Normalising here too would default an
      // unattributed POST to "manual" — recording a click that never happened.
      trigger: b.trigger,
    });
    res.json({ ok: true });
  } catch (err) {
    console.warn("[terminal] reconnect-log append failed:", err);
    res.status(500).json({ ok: false });
  }
});

router.get("/start-dirs", (req, res) => {
  const { projectsDir } = getConfig();
  const home = process.env.HOME || "/tmp";
  const project = typeof req.query.project === "string" ? req.query.project : "";

  const dirs: { label: string; path: string }[] = [
    { label: "Projects", path: projectsDir },
    { label: "Home", path: home },
  ];

  if (project) {
    try {
      const reposPath = resolve(projectsDir, project, "repos.json");
      const repos = JSON.parse(readFileSync(reposPath, "utf-8")) as unknown;
      for (const repo of Array.isArray(repos) ? repos : []) {
        // Skip a malformed entry (as discovery does) rather than letting
        // expandPath throw and end the loop for every repo after it.
        if (
          typeof repo?.name !== "string" ||
          typeof repo?.path !== "string" ||
          repo.path.trim() === ""
        ) {
          continue;
        }
        // A linked repo that is not on this machine is no place to start a shell.
        const path = expandPath(repo.path);
        if (!isDirectoryOnThisMachine(path)) continue;
        dirs.push({ label: repo.name, path });
      }
    } catch {
      // repos.json optional
    }
  }

  res.json(dirs);
});

// Pasted images from the browser (e.g. Mac browser → panel on another
// machine): the terminal CLI can only read the clipboard of the machine it
// runs on, so the browser uploads the image here and pastes the saved path.
const pasteUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
};

// Resolved per call so tests (and operators) can point pastes somewhere else
// via PAVILIO_PASTE_DIR without restarting the panel. The default is the
// machine-shared directory under the system tmpdir.
export function pasteDir(): string {
  return process.env.PAVILIO_PASTE_DIR || join(tmpdir(), "pavilio-pastes");
}
const PASTE_TTL_MS = 24 * 60 * 60 * 1000;
// Traversal-only (--x--x on top of the panel's own rwx): a `runAsUser`
// session can reach the random filename it was handed, but cannot list the
// directory to discover anyone else's pastes. 0700 would keep the whole tree
// out of that account's reach; 0755 would let it enumerate them.
const PASTE_DIR_MODE = 0o711;

// Nothing else ever deletes these files, so each upload sweeps expired ones.
export async function sweepOldPastes(dir: string): Promise<void> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const p = join(dir, name);
    try {
      const stat = await fs.stat(p);
      if (Date.now() - stat.mtimeMs > PASTE_TTL_MS) await fs.unlink(p);
    } catch {
      // raced with another sweep — ignore
    }
  }
}

router.post("/paste-image", (req, res) => {
  pasteUpload.single("image")(req, res, async (err: unknown) => {
    if (err) {
      const tooBig = (err as { code?: string })?.code === "LIMIT_FILE_SIZE";
      return res
        .status(tooBig ? 413 : 400)
        .json({ error: tooBig ? "Image too large (max 20MB)" : "Upload failed" });
    }
    const file = req.file;
    if (!file) return res.status(400).json({ error: "Missing image" });
    const ext = EXT_BY_MIME[file.mimetype];
    if (!ext) return res.status(400).json({ error: "Not an image" });

    // The saved file is private to one account, so the upload has to name the
    // session it belongs to before anything is written.
    const sessionId = req.body?.sessionId;
    if (typeof sessionId !== "string" || !sessionId)
      return res.status(400).json({ error: "Missing sessionId" });
    if (!listSessions().some((s) => s.id === sessionId))
      return res.status(404).json({ error: "Session not found" });

    // A known session with no owner means a host without POSIX uids, not an
    // unknown id — the file simply stays with the panel process identity.
    const owner = getSessionOwner(sessionId);
    const panel = userInfo();
    const handover =
      owner && (owner.uid !== panel.uid || owner.gid !== panel.gid)
        ? owner
        : undefined;

    // Under a traversal-only directory the name is the only thing keeping a
    // paste from other local accounts for its whole 24 hours — a terminal
    // user is handed its own names, which is enough to reconstruct a
    // `Math.random` stream and predict everyone else's.
    const pasteRoot = pasteDir();
    const path = join(
      pasteRoot,
      `paste-${Date.now()}-${randomBytes(12).toString("hex")}.${ext}`,
    );
    try {
      await fs.mkdir(pasteRoot, { recursive: true, mode: PASTE_DIR_MODE });
      // /tmp is world-writable, so the path may have been pre-planted: mkdir
      // accepts an existing directory and follows a symlink. Anything but a
      // real directory owned by this process fails the paste rather than
      // being chmod'ed and written into while its owner keeps rwx.
      const dir = await fs.lstat(pasteRoot);
      if (!dir.isDirectory() || dir.uid !== panel.uid)
        throw new Error("paste directory is not the panel's own");
      // `mkdir` only applies a mode when it creates; normalise a directory an
      // older panel left behind as 0700.
      await fs.chmod(pasteRoot, PASTE_DIR_MODE);
      // Fire-and-forget: don't delay this upload's response on the sweep.
      sweepOldPastes(pasteRoot).catch(() => {});
      // Screenshots often contain secrets — the file is readable by its owner
      // alone, and that owner is the account the session's pty runs as. `wx`
      // fails on a pre-planted name or symlink instead of reusing it, which
      // `writeFile` would do while silently ignoring its own `mode`.
      const handle = await fs.open(path, "wx", 0o600);
      try {
        await handle.writeFile(file.buffer);
      } finally {
        await handle.close();
      }
      if (handover) await fs.chown(path, handover.uid, handover.gid);
      res.json({ path });
    } catch (err) {
      // The client is told no more than "Upload failed", so a hostile paste
      // directory would otherwise look exactly like a full disk — the reason
      // only ever reaches the operator through this line.
      console.warn("[terminal] paste-image save failed:", err);
      // A file the session could never read is worse than no file: drop any
      // partial write rather than leaving it to the sweep 24 hours later.
      await fs.rm(path, { force: true }).catch(() => {});
      res.status(500).json({ error: "Upload failed" });
    }
  });
});

export default router;
