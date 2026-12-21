import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir, userInfo } from "node:os"
import {
  _resetAssignedNamesForTests,
  createSession,
  getSession,
  listSessions,
  setSessionAgent,
} from "../terminal-manager"
import { _resetReplayForTests } from "../terminalReplay"
import { agentBindingBody } from "../../../shared/api/terminal"

// Fictional account, so a run-as session always differs from the account
// running the suite and goes through the wrapped spawn path.
const RUN_AS_USER = "pavilio-runas-target"

vi.mock("../os-users", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../os-users")>()
  return {
    ...actual,
    listOsUsers: () => [
      { username: RUN_AS_USER, homeDir: "/home/pavilio-runas-target", shell: "/bin/bash", uid: 64001, gid: 64002 },
    ],
    hasGitBindMount: () => true,
  }
})

// Fake node-pty: counts spawns so a rejected id can be shown to spawn nothing.
const spawnControl = vi.hoisted(() => ({ count: 0 }))
const ptyExitHandlers = new WeakMap<object, () => void>()

vi.mock("node-pty", () => ({
  spawn: () => {
    spawnControl.count++
    const fakePty = {
      pid: 4321,
      onData: () => ({ dispose: () => {} }),
      onExit: (cb: () => void) => {
        ptyExitHandlers.set(fakePty, cb)
        return { dispose: () => {} }
      },
      resize: () => {},
      kill: () => {},
      write: () => {},
    }
    return fakePty
  },
}))

function destroySession(id: string): void {
  const session = getSession(id)
  if (session) ptyExitHandlers.get(session.pty)?.()
}

// createSession writes an identity file; keep it out of the real home.
let previousStateDir: string | undefined
let tempDir: string

beforeEach(() => {
  previousStateDir = process.env.PANEL_AUTH_STATE_DIR
  tempDir = mkdtempSync(join(tmpdir(), "panel-terminal-restore-fields-"))
  process.env.PANEL_AUTH_STATE_DIR = tempDir
  _resetAssignedNamesForTests()
})

afterEach(() => {
  for (const s of listSessions()) destroySession(s.id)
  _resetReplayForTests()
  if (previousStateDir === undefined) delete process.env.PANEL_AUTH_STATE_DIR
  else process.env.PANEL_AUTH_STATE_DIR = previousStateDir
  rmSync(tempDir, { recursive: true, force: true })
})

const base = { cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" }
const SAVED_ID = "3f2b8c1e-4d5a-4b6c-8e9f-0a1b2c3d4e5f"

describe("terminal-manager restore fields", () => {
  it("createSession uses a supplied UUID id", () => {
    const meta = createSession({ ...base, id: SAVED_ID })
    expect(meta.id).toBe(SAVED_ID)
    expect(getSession(SAVED_ID)).toBeDefined()
  })

  it("createSession rejects a malformed or live id", () => {
    createSession({ ...base, id: SAVED_ID })
    const before = spawnControl.count
    expect(() => createSession({ ...base, id: "not-a-uuid" })).toThrow()
    expect(() => createSession({ ...base, id: "../../etc/passwd" })).toThrow()
    expect(() => createSession({ ...base, id: SAVED_ID })).toThrow()
    expect(spawnControl.count).toBe(before)
    expect(listSessions()).toHaveLength(1)
  })

  it("run-as session meta carries runAsUser", () => {
    const runAs = createSession({ ...base, runAsUser: RUN_AS_USER })
    expect(runAs.runAsUser).toBe(RUN_AS_USER)

    // The owner's own sessions omit the key: no runAsUser, an unknown one,
    // or the owner's own username all spawn directly.
    const plain = createSession(base)
    const unknown = createSession({ ...base, runAsUser: "no-such-user" })
    const self = createSession({ ...base, runAsUser: userInfo().username })
    for (const meta of [plain, unknown, self]) expect("runAsUser" in meta).toBe(false)

    const listed = listSessions().find((s) => s.id === runAs.id)
    expect(listed?.runAsUser).toBe(RUN_AS_USER)
  })

  it("setSessionAgent stores and replaces the binding", () => {
    const meta = createSession(base)
    expect("agent" in listSessions()[0]!).toBe(false)

    const first = { kind: "claude" as const, conversationId: "abc-123", cwd: "/tmp/a" }
    expect(setSessionAgent(meta.id, first)).toBe(true)
    expect(listSessions()[0]!.agent).toEqual(first)

    const second = { kind: "codex" as const, conversationId: "def_456", cwd: "/tmp/b" }
    expect(setSessionAgent(meta.id, second)).toBe(true)
    expect(listSessions()[0]!.agent).toEqual(second)

    // Stored as a copy: mutating the caller's object changes nothing.
    second.conversationId = "mutated"
    expect(listSessions()[0]!.agent?.conversationId).toBe("def_456")

    expect(setSessionAgent("3f2b8c1e-0000-4000-8000-000000000000", first)).toBe(false)
  })

  it("agentBindingBody rejects unsafe conversation ids", () => {
    const ok = { kind: "opencode", conversationId: "ses_AbC-09", cwd: "/srv/x" }
    expect(agentBindingBody.safeParse(ok).success).toBe(true)

    for (const conversationId of ["", "a b", "x;rm -rf /", "$(id)", "a/b", "a\nb", "'q'"]) {
      expect(agentBindingBody.safeParse({ ...ok, conversationId }).success).toBe(false)
    }
    // A leading '-' would be read as an option by the agent CLI.
    for (const conversationId of ["-x", "--flag", "_x", "a".repeat(201)]) {
      expect(agentBindingBody.safeParse({ ...ok, conversationId }).success).toBe(false)
    }
    // Real id formats: Claude / codex UUIDs, opencode `ses_...`.
    for (const conversationId of [
      "3f2b8c1e-4d5a-4b6c-8e9f-0a1b2c3d4e5f",
      "019a2b3c-4d5e-7f60-8a9b-0c1d2e3f4a5b",
      "ses_4f1a2b3c4d5eAbCdEfGhIjKl",
    ]) {
      expect(agentBindingBody.safeParse({ ...ok, conversationId }).success).toBe(true)
    }
    expect(agentBindingBody.safeParse({ ...ok, cwd: "relative/dir" }).success).toBe(false)
    expect(agentBindingBody.safeParse({ ...ok, kind: "gemini" }).success).toBe(false)
  })
})
