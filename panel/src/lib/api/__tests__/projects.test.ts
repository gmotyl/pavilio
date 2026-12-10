import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { projectsApi } from "../projects";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  // A fresh Response per call: a body can be read only once.
  fetchMock.mockImplementation(async () => new Response("null", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const P = "my proj";
const E = encodeURIComponent(P);
const ABS = "/srv/projects/my proj/plans/a&b.md";

const JSON_HEADERS = { "Content-Type": "application/json" };

describe("projectsApi", () => {
  it("projectsApi builds each endpoint's URL and query string as before", async () => {
    // Each pair: the call, then the URL the replaced call site built.
    const cases: [() => Promise<unknown>, string][] = [
      [() => projectsApi.list(), "/api/projects"],
      [() => projectsApi.detail(P), `/api/projects/${E}`],
      [() => projectsApi.wiki(P), `/api/projects/${E}/wiki`],
      [() => projectsApi.context(P), `/api/projects/${E}/context`],
      [() => projectsApi.contextFile(P, ABS), `/api/projects/${E}/context/read?path=${encodeURIComponent(ABS)}`],
      [() => projectsApi.plansTree(P), `/api/projects/${E}/plans-tree`],
      [() => projectsApi.planFile(P, ABS), `/api/projects/${E}/plans/read?path=${encodeURIComponent(ABS)}`],
      [() => projectsApi.defaultTerminalUsers(), "/api/projects/default-terminal-users"],
    ];
    for (const [call] of cases) await call();
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(cases.map(([, url]) => url));
    // Every one of those call sites called `fetch(url)` with nothing else.
    for (const call of fetchMock.mock.calls) expect(call, call[0]).toHaveLength(1);

    // mockups/today always passed an init, signal or not.
    fetchMock.mockClear();
    const controller = new AbortController();
    await projectsApi.mockupsToday(P, { signal: controller.signal });
    await projectsApi.mockupsToday(P);
    expect(fetchMock.mock.calls).toEqual([
      [`/api/projects/${E}/mockups/today`, { signal: controller.signal }],
      [`/api/projects/${E}/mockups/today`, { signal: undefined }],
    ]);

    // The mark URL the `<img>` loads and the PUT/DELETE target.
    expect(projectsApi.markUrl(P)).toBe(`/api/projects/${E}/mark`);
  });

  it("projectsApi sends JSON bodies unchanged and mockup import as FormData", async () => {
    const json = (method: string, body: unknown) => ({ method, headers: JSON_HEADERS, body: JSON.stringify(body) });
    const cases: [() => Promise<unknown>, string, RequestInit][] = [
      [
        () => projectsApi.create({ title: "Edge TTS", kind: "research", topic: "voices" }),
        "/api/projects",
        json("POST", { title: "Edge TTS", kind: "research", topic: "voices" }),
      ],
      [() => projectsApi.setGroup(P, { group: "Fabrikam" }), `/api/projects/${E}/group`, json("PUT", { group: "Fabrikam" })],
      [() => projectsApi.setGroup(P, { group: null }), `/api/projects/${E}/group`, json("PUT", { group: null })],
      [
        () => projectsApi.renameGroup({ from: "A", to: "B" }),
        "/api/projects/groups/rename",
        json("POST", { from: "A", to: "B" }),
      ],
      [
        () => projectsApi.setDefaultTerminalUser(P, { username: "greg" }),
        `/api/projects/${E}/default-terminal-user`,
        json("PUT", { username: "greg" }),
      ],
      // Bodyless calls: method only.
      [() => projectsApi.runScript(P, "build x"), `/api/projects/${E}/scripts/build%20x/run`, { method: "POST" }],
      [() => projectsApi.deleteQa(P, "runs/r 1"), `/api/projects/${E}/qa/runs/r%201`, { method: "DELETE" }],
      [() => projectsApi.deleteMark(P), `/api/projects/${E}/mark`, { method: "DELETE" }],
    ];
    for (const [call] of cases) await call();
    expect(fetchMock.mock.calls).toEqual(cases.map(([, url, init]) => [url, init]));

    // Multipart: the FormData goes through as is, with no Content-Type header.
    fetchMock.mockClear();
    const form = new FormData();
    form.append("files", new File(["x"], "a.png"));
    const controller = new AbortController();
    await projectsApi.importMockups(P, form);
    await projectsApi.inspectMockups(P, form, { signal: controller.signal });
    await projectsApi.uploadMark(P, form);
    expect(fetchMock.mock.calls).toEqual([
      [`/api/projects/${E}/mockups/import`, { method: "POST", body: form }],
      [`/api/projects/${E}/mockups/inspect`, { method: "POST", body: form, signal: controller.signal }],
      [`/api/projects/${E}/mark`, { method: "PUT", body: form }],
    ]);
    for (const [, init] of fetchMock.mock.calls) expect((init as RequestInit).body).toBe(form);
  });
});
