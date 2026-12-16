/**
 * Whether a request pathname belongs to the panel API: `/api` itself and anything below
 * `/api/`. `/apiary` or `/api.json` do not — those are SPA routes. Dependency-free so the
 * test config (`vitest.config.ts`) can share it with the production SPA fallback.
 */
export function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}
