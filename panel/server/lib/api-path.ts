/**
 * Whether a request pathname belongs to the panel API: `/api` itself and anything below
 * `/api/`, in any case, because Express matches routes whatever their case. The auth gates
 * and the SPA fallback share this one test, so a path that Express can take to an API router
 * is never treated as a page. `/apiary` or `/api.json` do not count — those are SPA routes.
 * Dependency-free so the test config (`vitest.config.ts`) can use it too.
 */
export function isApiPath(pathname: string): boolean {
  return /^\/api(?:\/|$)/i.test(pathname);
}
