import { Router, type Response } from "express";
import {
  pushEndpointBody,
  pushSubscriptionBody,
  type PushKeyResponse,
} from "../../shared/api/push.js";
import { parseBody } from "../lib/api/parse-body.js";
import { markFolder } from "../lib/projects/markFile.js";
import { renderMarkIcon } from "../lib/push/markIcon.js";
import { resolveProjectMark } from "../lib/push/projectMark.js";
import { removeSubscription, storeSubscription, vapidKeys } from "../lib/push/pushState.js";

/**
 * Web push for paired devices.
 *
 *   GET    /key             → { publicKey }
 *   POST   /subscriptions   { endpoint, keys } → 204 | 400
 *   DELETE /subscriptions   { endpoint } → 204, also for an unknown endpoint | 400
 *   GET    /icon/:project   → the project's mark as a 192 px PNG | 400 (invalid name)
 *                             | 404 (no such project, no mark, an emoji, an unusable image)
 */
const router = Router();

type Res<T> = Response<T | { error: string }>;

/** Run `use` on the push state; an I/O error answers 500. */
function withState<T>(res: Res<never>, use: () => T): T | null {
  try {
    return use();
  } catch (err) {
    // The code alone: an fs error's message holds the state file's path.
    console.error("[push] state access failed:", (err as NodeJS.ErrnoException).code ?? "unknown error");
    res.status(500).json({ error: "Push state is not available" });
    return null;
  }
}

router.get("/key", (_req, res: Res<PushKeyResponse>) => {
  const keys = withState(res, vapidKeys);
  if (keys) res.json({ publicKey: keys.publicKey });
});

router.post("/subscriptions", (req, res: Res<void>) => {
  const body = parseBody(pushSubscriptionBody, req, res);
  if (!body) return;
  withState(res, () => {
    storeSubscription(body);
    res.status(204).end();
  });
});

router.delete("/subscriptions", (req, res: Res<void>) => {
  const body = parseBody(pushEndpointBody, req, res);
  if (!body) return;
  withState(res, () => {
    removeSubscription(body.endpoint);
    res.status(204).end();
  });
});

router.get("/icon/:project", async (req, res: Res<Buffer>) => {
  const { project } = req.params;
  const folder = markFolder(project);
  if ("error" in folder) return res.status(folder.status).json({ error: folder.error });
  const mark = resolveProjectMark(project);
  const icon = mark && (await renderMarkIcon(mark, folder.dir));
  if (!icon) return res.status(404).json({ error: "No mark image" });
  // Revalidated on every use, like the mark image itself.
  res.setHeader("Cache-Control", "public, max-age=0");
  res.type("png").send(icon);
});

export default router;
