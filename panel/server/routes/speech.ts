import { Router } from "express";
import { randomUUID } from "node:crypto";
import { homedir, userInfo } from "node:os";
import { broadcast } from "../watcher.js";
import { findUtterance, rememberUtterance } from "../lib/speech/recentUtterances.js";
import { answerImageCandidates } from "../lib/speech/answerImagePath.js";
import { readAsOwner } from "../lib/speech/readAsOwner.js";
import { detectImageType } from "../lib/speech/imageType.js";
import { getSession, getSessionOwner, type TerminalOwner } from "../lib/terminal-manager.js";
import { listOsUsers } from "../lib/os-users.js";

// Keep in sync with panel/src/features/speech/types.ts
/**
 * An utterance is a live notification, not a log: the agent's finished response
 * arrives from the `Stop` hook inside the PTY, is kept as the *latest* one for
 * its session, and is broadcast to every open tab. Only the latest per session
 * is handed out again — heard or not, so it stays replayable — and nothing is
 * ever written to disk, so a restart leaves the panel with nothing to restore.
 * A live session's last few answers are also remembered by id
 * (`recentUtterances`), for lookups only.
 */
interface Utterance {
  /** Server-assigned; a fresh one on every utterance. */
  id: string;
  /** `PAVILIO_TERMINAL_ID` — the cell the response belongs to. */
  sessionId: string;
  /** Raw response markdown, exactly as the hook sent it. */
  text: string;
  /** Epoch ms, server-assigned. */
  at: number;
}

/**
 * Size cap for one utterance POST — a response long enough to exceed 100 KB of
 * markdown is not something anyone wants read aloud.
 *
 * This constant is the cap's single source: panel-server.ts feeds it to an
 * `express.json({ limit: MAX_UTTERANCE_BYTES })` mounted on `/api/speech`
 * *before* the global `express.json()`, because body-parser skips a request
 * whose stream it finds already finished — so the first parser to read the body
 * is the one whose limit applies. Changing the number here changes what the
 * route accepts, in both directions; no other route's limit moves with it.
 *
 * The cap cannot be enforced from inside this router: by the time a
 * router-level middleware runs, some app-level parser has already read the
 * body, which is why the parser lives at the mount point instead of here. The
 * boundary test in `__tests__/speech.test.ts` mirrors that mount order and
 * probes one byte either side of the constant.
 */
export const MAX_UTTERANCE_BYTES = 100 * 1024;

/** sessionId → its latest utterance. In memory only, by design. */
const latestBySession = new Map<string, Utterance>();

/** The raw markdown of a session's latest utterance, if it has spoken since the panel started. */
export function latestUtteranceText(sessionId: string): string | undefined {
  return latestBySession.get(sessionId)?.text;
}

const speechRouter = Router();

speechRouter.post("/utterance", (req, res) => {
  const { sessionId, text } = (req.body ?? {}) as Record<string, unknown>;

  if (typeof sessionId !== "string" || sessionId.trim() === "") {
    return res.status(400).json({ error: "sessionId is required" });
  }
  // Emptiness is judged after trimming, but the text is stored as sent: the
  // browser's preparation stage owns whitespace, not this route.
  if (typeof text !== "string" || text.trim() === "") {
    return res.status(400).json({ error: "text is required" });
  }

  // id and at are the server's to assign — anything the client sent is ignored.
  const utterance: Utterance = { id: randomUUID(), sessionId, text, at: Date.now() };
  latestBySession.set(sessionId, utterance);
  // Older answers stay findable by id for as long as a browser can show them.
  // Only for a live session: the remembered answers are dropped when their
  // session's PTY exits, so those of any other id would never be dropped.
  if (getSession(sessionId)) rememberUtterance(utterance);
  broadcast({ type: "speech-utterance", ...utterance });

  res.status(204).end();
});

speechRouter.get("/latest", (_req, res) => {
  res.json({ utterances: [...latestBySession.values()] });
});

/**
 * The home a `~/` in an answer stands for: the account the session runs as.
 * An owner that matches no known account has none, so its `~/` paths are
 * refused. A missing owner gets the panel's home only on a host without POSIX
 * uids, where no session has one; with POSIX uids it means the session is
 * gone, and a session that is gone has no home here.
 */
function sessionHome(owner: TerminalOwner | undefined): string | undefined {
  const panelUid = userInfo().uid;
  if (!owner) return panelUid < 0 ? homedir() : undefined;
  if (owner.uid === panelUid) return homedir();
  return listOsUsers().find((user) => user.uid === owner.uid)?.homeDir;
}

/**
 * An image file that an answer names, read with the rights of the session's
 * user. Every refusal is the same 404, so the reply does not reveal whether a
 * file exists; the reason goes to the server log.
 */
speechRouter.get("/image", async (req, res) => {
  const { utterance: id, src } = req.query;
  res.set({ "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
  const refuse = (reason: string, detail?: string) => {
    // Never the answer's text, and so never the path either. The id comes
    // from the request, hence the quoting.
    console.warn(
      `[speech] image refused: utterance=${JSON.stringify(id)} reason=${reason}${detail ? ` (${detail})` : ""}`,
    );
    res.status(404).json({ error: "Image not found" });
  };

  try {
    // A repeated parameter arrives as an array and `a[b]=c` as an object.
    if (typeof id !== "string" || typeof src !== "string") return refuse("bad-parameters");
    const answer = findUtterance(id);
    if (!answer) return refuse("unknown-utterance");
    // The rights and the home are those of a live session. One that is gone
    // lends neither, and the panel's own are never used in its place.
    if (!getSession(answer.sessionId)) return refuse("unknown-session");

    const owner = getSessionOwner(answer.sessionId);
    let reason = "not-named";
    let detail: string | undefined;
    for (const path of answerImageCandidates(answer.text, src, sessionHome(owner))) {
      const read = await readAsOwner(owner, path);
      if (!read.ok) {
        ({ reason, detail } = read);
        continue;
      }
      const type = detectImageType(read.bytes);
      if (type) {
        // `end`, not `send`: `send` would add an ETag, and a conditional
        // request would then be answered 304 in spite of `no-store`.
        res.status(200).type(type).set("Content-Length", String(read.bytes.length)).end(read.bytes);
        return;
      }
      reason = "not-an-image";
      detail = undefined;
    }
    refuse(reason, detail);
  } catch (err) {
    // A helper that throws must not become Express's 500 page with a stack.
    if (res.headersSent) return void res.end();
    // Not the message: an fs-style one carries the path, and the path is part
    // of the answer's text.
    refuse("internal", err instanceof Error ? ((err as NodeJS.ErrnoException).code ?? err.name) : "unknown");
  }
});

// An over-limit body throws inside the app-level parser mounted at
// `/api/speech`, i.e. before this router runs at all, so a router-level error
// handler for `entity.too.large` can never be reached and is deliberately
// absent. The 413 and its JSON body come from the error handler sitting next to
// that parser in panel-server.ts, which is the only place the throw passes
// through.

export default speechRouter;
