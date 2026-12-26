import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import AgentSettings from "../AgentSettings";
import { stubFetch } from "../../../test-utils";

afterEach(() => {
  vi.unstubAllGlobals();
});

const FILE = "/home/acme/.config/opencode/agents/reviewer.md";
const AGENTS = [
  { agent: "OpenCode", icon: "opencode", files: [{ name: "reviewer.md", path: FILE, exists: true, editable: true }] },
];
const ACTIONS = [{ id: "setup", script: "bootstrap", label: "Setup workspace", description: "Prepares this clone." }];

const json = (status: number, body: unknown) => () => Response.json(body, { status });
const text = (status: number, body: string) => () => new Response(body, { status });
const offline = () => {
  throw new TypeError("Failed to fetch");
};

/** The page with every agent-settings endpoint healthy, except for `overrides`. */
async function open(overrides: Record<string, unknown> = {}) {
  // The first matching fragment wins, so overrides lead and the family root comes last; they are
  // spread again at the end because a default of the same key would replace their value.
  const fetchMock = stubFetch(
    {
      ...overrides,
      "/api/agent-settings/read": { path: FILE, content: "before" },
      "/api/agent-settings/actions": ACTIONS,
      "/api/agent-settings": AGENTS,
      ...overrides,
    },
    [],
  );
  render(<AgentSettings />);
  await screen.findByRole("heading", { level: 1, name: "Settings" });
  return fetchMock;
}

async function runSetup(answer: unknown) {
  await open({ "/api/agent-settings/run-action": answer });
  await userEvent.click(await screen.findByTestId("agent-settings-action-setup"));
  await userEvent.click(screen.getByTestId("agent-action-confirm-setup"));
  await screen.findByTestId("agent-action-close-setup");
}

describe("AgentSettings workspace action result", () => {
  it("a successful action shows its output", async () => {
    await runSetup({ ok: true, output: "all set" });
    expect(screen.getByText("Completed successfully")).toBeInTheDocument();
    expect(screen.getByText("all set")).toBeInTheDocument();
  });

  it("a failed action shows its output", async () => {
    await runSetup(json(504, { ok: false, output: "Timed out after 300s\ninstalling" }));
    expect(screen.getByText("Completed with errors")).toBeInTheDocument();
    expect(screen.getByText(/Timed out after 300s\s+installing/)).toBeInTheDocument();
  });

  it("an action that ran and failed on a 200 is shown as failed", async () => {
    await runSetup({ ok: false, output: "exit 1" });
    expect(screen.getByText("Completed with errors")).toBeInTheDocument();
    expect(screen.getByText("exit 1")).toBeInTheDocument();
  });

  it("a refused action shows the server's error", async () => {
    await runSetup(json(404, { error: "Script bootstrap not defined in package.json" }));
    expect(screen.getByText("Completed with errors")).toBeInTheDocument();
    expect(screen.getByText("Script bootstrap not defined in package.json")).toBeInTheDocument();
  });

  it("a non-JSON failure shows its status", async () => {
    await runSetup(text(502, "<html>Bad gateway</html>"));
    expect(screen.getByText("Completed with errors")).toBeInTheDocument();
    expect(screen.getByText("HTTP 502")).toBeInTheDocument();
  });

  it("no answer shows the network error", async () => {
    await runSetup(offline);
    expect(screen.getByText("Completed with errors")).toBeInTheDocument();
    expect(screen.getByText("Failed to fetch")).toBeInTheDocument();
  });
});

describe("AgentSettings lists", () => {
  it.each([
    ["a JSON error", json(500, { error: "boom" })],
    ["no answer", offline],
  ])("a failed agent list renders an empty page: %s", async (_name, answer) => {
    stubFetch({ "/api/agent-settings/actions": ACTIONS, "/api/agent-settings": answer }, []);
    render(<AgentSettings />);
    expect(await screen.findByText("No agent configuration files found on this system.")).toBeInTheDocument();
    expect(await screen.findByTestId("agent-settings-action-setup")).toBeInTheDocument();
  });

  it("an unavailable action list names its status", async () => {
    await open({ "/api/agent-settings/actions": json(503, { error: "starting" }) });
    expect(await screen.findByTestId("agent-settings-actions-error")).toHaveTextContent("answered 503");
  });

  it("an action list with no answer shows the no-answer advice", async () => {
    await open({ "/api/agent-settings/actions": offline });
    expect(await screen.findByTestId("agent-settings-actions-error")).toHaveTextContent("did not answer");
  });
});

describe("AgentSettings files", () => {
  it.each([
    ["Error: 404", json(404, { error: "File not found" })],
    ["Failed to load file", offline],
  ])("an unreadable file shows its status: %s", async (shown, answer) => {
    await open({ "/api/agent-settings/read": answer });
    await userEvent.click(screen.getByTestId(`agent-settings-file-toggle-${FILE}`));
    expect(await screen.findByText(shown)).toBeInTheDocument();
  });

  async function editAndSave(answer: unknown) {
    const fetchMock = await open({ "/api/agent-settings/write": answer });
    await userEvent.click(screen.getByTestId(`agent-settings-file-toggle-${FILE}`));
    await screen.findByText("before");
    await userEvent.click(screen.getByTestId(`agent-settings-file-edit-${FILE}`));
    const editor = screen.getByDisplayValue("before");
    await userEvent.clear(editor);
    await userEvent.type(editor, "after");
    await userEvent.click(screen.getByTestId(`agent-settings-file-save-${FILE}`));
    return fetchMock;
  }

  it.each([
    ["a refusal", json(403, { error: "Path outside home directory" })],
    ["no answer", offline],
  ])("a failed save keeps the draft: %s", async (_name, answer) => {
    await editAndSave(answer);
    expect(await screen.findByText("Error")).toBeInTheDocument();
    expect(screen.getByDisplayValue("after")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId(`agent-settings-file-save-${FILE}`)).toBeEnabled());
  });

  it("a save closes the editor on any 2xx, even with an unreadable body", async () => {
    const fetchMock = await editAndSave(text(200, "not json"));
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    const writes = fetchMock.mock.calls.filter(([url]) => url === "/api/agent-settings/write");
    expect(writes.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ path: FILE, content: "after" }]);
    expect(screen.queryByDisplayValue("after")).toBeNull();
    expect(screen.getByText("after")).toBeInTheDocument();
  });
});
