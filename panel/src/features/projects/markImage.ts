import { useSyncExternalStore } from "react";

import { ApiError, bodyError } from "../../lib/api/client";
import { projectsApi } from "../../lib/api/projects";
import { type RealtimeFrame, subscribeRealtime } from "../realtime/channel";

/**
 * A project's mark image on the server (`projectsApi.markUrl`: GET, plus
 * `projectsApi.uploadMark` / `projectsApi.deleteMark`).
 *
 * The `?v=<hash>` cache-buster lives here, in memory, and nowhere else: the
 * PUT answers with the content hash and this tab remembers it, so a replaced
 * image (same `image:mark.png` value, same URL) is fetched again instead of
 * served from the page's image cache. After a reload no hash is known and the
 * plain URL is used; the server answers it with `max-age=0` + ETag, so the
 * browser revalidates and still gets the current bytes. Keeping the hash out
 * of the preference keeps `project.mark` exactly `image:mark.<ext>`.
 *
 * A replacement made in another tab or on another device keeps the same
 * value and URL, so the watcher's `file-change` frame for `<project>/mark.*`
 * stands in for the PUT answer there: it gets a fresh token the same way.
 */

export const MARK_IMAGE_MAX_BYTES = 256 * 1024;

const MARK_IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  svg: "image/svg+xml",
  webp: "image/webp",
};

const hashes = new Map<string, string>();
const listeners = new Set<() => void>();
let detachRealtime: (() => void) | null = null;
let changes = 0;

/** `<projectsDir>/<project>/mark.<ext>`, live or under `archived/`; captures the project. */
const MARK_FILE = /[\\/]([^\\/]+)[\\/]mark\.(?:png|svg|webp)$/;

function onFrame(frame: RealtimeFrame): void {
  if (frame.type !== "file-change" || typeof frame.path !== "string") return;
  const project = MARK_FILE.exec(frame.path)?.[1];
  if (project) rememberMarkHash(project, `fc${Date.now().toString(36)}-${++changes}`);
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  detachRealtime ??= subscribeRealtime(onFrame);
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0 && detachRealtime) {
      detachRealtime();
      detachRealtime = null;
    }
  };
}

/** The `<img>` source for a project's stored mark image. */
export function markImageSrc(project: string, hash?: string): string {
  const url = projectsApi.markUrl(project);
  return hash ? `${url}?v=${encodeURIComponent(hash)}` : url;
}

export function rememberMarkHash(project: string, hash: string): void {
  hashes.set(project, hash);
  for (const cb of listeners) cb();
}

export function useMarkHash(project: string): string | undefined {
  return useSyncExternalStore(
    subscribe,
    () => hashes.get(project),
    () => undefined,
  );
}

export function __resetMarkHashesForTests(): void {
  hashes.clear();
  detachRealtime?.();
  detachRealtime = null;
}

/** Why `file` cannot be a mark image, or null when it can. */
export function markImageProblem(file: File): string | null {
  const ext = file.name.toLowerCase().split(".").pop() ?? "";
  if (!(ext in MARK_IMAGE_TYPES) || (file.type && file.type !== MARK_IMAGE_TYPES[ext])) {
    return "Use a PNG, SVG or WebP image";
  }
  if (file.size > MARK_IMAGE_MAX_BYTES) return "The image is larger than 256 KB";
  return null;
}

/** Store `file` as the project's mark image; resolves to the value to save in `project.mark`. */
export async function uploadMarkImage(project: string, file: File): Promise<string> {
  const body = new FormData();
  body.append("image", file);
  let data: { mark?: string; hash?: string; error?: string } | null;
  try {
    data = await projectsApi.uploadMark(project, body);
  } catch (e) {
    if (e instanceof ApiError) throw new Error(bodyError(e.body) ?? `Upload failed (${e.status})`);
    throw e;
  }
  // A 2xx without a mark (the server always sends one).
  if (!data?.mark) throw new Error(data?.error ?? "Upload failed");
  if (data.hash) rememberMarkHash(project, data.hash);
  return data.mark;
}

/** Remove the project's mark image (idempotent on the server). */
export async function deleteMarkImage(project: string): Promise<void> {
  try {
    await projectsApi.deleteMark(project);
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    // 404: already gone.
    if (e.status !== 404) throw new Error(`Delete failed (${e.status})`);
  }
}
