import { act } from "@testing-library/react";
import { vi } from "vitest";
import { _applyEventForTests, type ActivityState } from "../../terminal/useTerminalActivityChannel";
import type { SessionMeta } from "../../terminal/useTerminalSessions";
import type { Project } from "../useProjects";

export const session = (id: string, project: string, name = id): SessionMeta => ({
  id,
  name,
  project,
  cwd: "/tmp",
  pid: 1,
  createdAt: "2026-01-02T03:04:05.000Z",
});

export const project = (name: string): Project => ({
  name,
  path: `/tmp/${name}`,
  hasIndex: false,
  hasNotes: false,
  hasProgress: false,
  hasPlans: false,
  hasWiki: false,
  latestProgressDate: null,
  kind: "project",
  lastActivity: null,
  repos: [],
  group: null,
});

/** Answers the session list and the project list; every other request gets a 404. */
export function serve(
  sessions: SessionMeta[] | Promise<SessionMeta[]>,
  projects: Project[] | (() => Promise<Response>),
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/api/terminal/sessions")) return Response.json(await sessions);
      if (url.endsWith("/api/projects")) {
        return typeof projects === "function" ? projects() : Response.json(projects);
      }
      return new Response("{}", { status: 404 });
    }),
  );
}

/** One frame of the activity channel. */
export function publish(sessionId: string, state: ActivityState, attentionSinceAt?: number) {
  act(() => _applyEventForTests({ sessionId, state, at: Date.now(), attentionSinceAt }));
}
