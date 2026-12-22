import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

// Fictional account, so a run-as session always goes through the wrapped spawn path.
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

vi.mock("../../watcher", () => ({ broadcast: () => {} }))

// `restoreSessions` picks the resume line by the host platform (PowerShell on win32), so the
// shell-independent cases below pin a POSIX host; a win32 case sets it explicitly.
const host = vi.hoisted(() => ({ platform: "linux" as NodeJS.Platform }))
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>()
  const platform = () => host.platform
  return { ...actual, default: { ...actual, platform }, platform }
})

// Fake node-pty: a test drives each PTY's output and exit, and reads what was typed.
const fake = vi.hoisted(() => ({
  nextPid: 900_000,
  data: new Map<number, Array<(d: string) => void>>(),
  exits: new Map<number, () => void>(),
  writes: new Map<number, string[]>(),
  spawnCwds: [] as string[],
}))
vi.mock("node-pty", () => ({
  spawn: (_file: string, _args: string[], opts: { cwd: string }) => {
    const pid = fake.nextPid++
    fake.spawnCwds.push(opts.cwd)
    const callbacks: Array<(d: string) => void> = []
    fake.data.set(pid, callbacks)
    fake.writes.set(pid, [])
    return {
      pid,
      onData: (cb: (d: string) => void) => {
        callbacks.push(cb)
        return {
          dispose: () => {
            const i = callbacks.indexOf(cb)
            if (i >= 0) callbacks.splice(i, 1)
          },
        }
      },
      onExit: (cb: () => void) => {
        fake.exits.set(pid, () => {
          fake.exits.delete(pid)
          cb()
        })
        return { dispose: () => {} }
      },
      resize: () => {},
      kill: () => {},
      write: (d: string) => fake.writes.get(pid)!.push(d),
    }
  },
}))

import {
  __setCloseDeps,
  _resetAssignedNamesForTests,
  closeSession,
  createSession,
  getSession,
  listSessions,
} from "../terminal-manager"
import { _resetReplayForTests } from "../terminalReplay"
import { __resetSnapshotForTests, readSnapshot, snapshotPath, type SnapshotSession } from "../session-snapshot"
import { RESUME_FALLBACK_MS, RESUME_QUIET_MS, restoreSessions, resumeCommand } from "../session-restore"

const ID_A = "3f2b8c1e-4d5a-4b6c-8e9f-0a1b2c3d4e5f"
const ID_B = "7a1c2d3e-4f50-4612-8a3b-9c0d1e2f3a4b"
const ID_C = "0b9e8d7c-6a5f-4e3d-9c2b-1a0f9e8d7c6b"
const ID_GONE = "11111111-2222-4333-8444-555555555555"

function exitSession(id: string): void {
  const session = getSession(id)
  if (session) fake.exits.get(session.pty.pid)?.()
}
function emit(id: string, data: string): void {
  for (const cb of [...(fake.data.get(getSession(id)!.pty.pid) ?? [])]) cb(data)
}
function typed(id: string): string[] {
  return fake.writes.get(getSession(id)!.pty.pid) ?? []
}

function snap(over: Partial<SnapshotSession> & { id: string }): SnapshotSession {
  return {
    name: "contoso-1",
    project: "contoso",
    cwd: process.cwd(),
    createdAt: "2026-12-20T10:00:00.000Z",
    ...over,
  }
}
function writeSnapshot(sessions: SnapshotSession[]): void {
  writeFileSync(snapshotPath(), JSON.stringify({ version: 1, savedAt: "2026-12-20T10:00:00.000Z", sessions }))
}

let previousStateDir: string | undefined
let tempDir: string

beforeEach(() => {
  previousStateDir = process.env.PANEL_AUTH_STATE_DIR
  tempDir = mkdtempSync(join(tmpdir(), "panel-session-restore-"))
  process.env.PANEL_AUTH_STATE_DIR = tempDir
  _resetAssignedNamesForTests()
  __resetSnapshotForTests()
  fake.spawnCwds.length = 0
  host.platform = "linux"
})

afterEach(() => {
  vi.useRealTimers()
  for (const s of listSessions()) exitSession(s.id)
  __resetSnapshotForTests()
  _resetReplayForTests()
  if (previousStateDir === undefined) delete process.env.PANEL_AUTH_STATE_DIR
  else process.env.PANEL_AUTH_STATE_DIR = previousStateDir
  rmSync(tempDir, { recursive: true, force: true })
})

const fallbackCwd = tmpdir()
/**
 * The agent cwd: a fixture dir created for this file, so it exists on every test host (a
 * missing one is never typed), and created under a base with no quote character in it, so
 * the expectations below can name it verbatim. Quoting itself is pinned separately, by the
 * `resumeCommand` cases with quotes in the path.
 */
const QUOTE = /['\u2018\u2019\u201a\u201b]/
// Picked (and refused) before anything is created, so a refusal leaves no directory behind
// without its cleanup; mkdtemp's suffix adds no quote.
const AGENT_CWD_BASE = [tmpdir(), process.cwd()].find((base) => !QUOTE.test(base))
if (AGENT_CWD_BASE === undefined) {
  throw new Error(`no quote-free base for the agent cwd fixture: ${tmpdir()}, ${process.cwd()}`)
}
const AGENT_CWD = mkdtempSync(join(AGENT_CWD_BASE, "panel-agent-cwd-"))
afterAll(() => rmSync(AGENT_CWD, { recursive: true, force: true }))

describe("session restore", () => {
  it("resumeCommand per agent kind with quoted cwd", () => {
    expect(resumeCommand({ kind: "claude", conversationId: "abc-123", cwd: "/srv/repo" })).toBe(
      "cd '/srv/repo' && claude --resume abc-123",
    )
    expect(resumeCommand({ kind: "codex", conversationId: "019a_x", cwd: "/srv/repo" })).toBe(
      "cd '/srv/repo' && codex resume --no-daemon 019a_x",
    )
    expect(resumeCommand({ kind: "opencode", conversationId: "ses_AbC", cwd: "/srv/repo" })).toBe(
      "cd '/srv/repo' && opencode -s ses_AbC",
    )
    expect(resumeCommand({ kind: "claude", conversationId: "c1", cwd: "/srv/it's here" })).toBe(
      "cd '/srv/it'\\''s here' && claude --resume c1",
    )
  })

  it("resumeCommand on win32 builds a PowerShell line", () => {
    // defaultShell() is powershell.exe there: no `&&`, and `'` doubles inside '…'.
    expect(resumeCommand({ kind: "claude", conversationId: "abc-123", cwd: "C:\\work\\repo" }, "win32")).toBe(
      "Set-Location -LiteralPath 'C:\\work\\repo'; if ($?) { claude --resume abc-123 }",
    )
    expect(resumeCommand({ kind: "codex", conversationId: "c9", cwd: "C:/it's here" }, "win32")).toBe(
      "Set-Location -LiteralPath 'C:/it''s here'; if ($?) { codex resume --no-daemon c9 }",
    )
    // PowerShell also ends a '…' string on typographic single quotes.
    expect(resumeCommand({ kind: "opencode", conversationId: "ses_A", cwd: "C:\\a\u2019b\u2018c" }, "win32")).toBe(
      "Set-Location -LiteralPath 'C:\\a\u2019\u2019b\u2018\u2018c'; if ($?) { opencode -s ses_A }",
    )
    // Any other platform keeps the POSIX line.
    expect(resumeCommand({ kind: "claude", conversationId: "c1", cwd: "/srv" }, "darwin")).toBe(
      "cd '/srv' && claude --resume c1",
    )
    // The same validation applies on win32.
    expect(resumeCommand({ kind: "claude", conversationId: "$(id)", cwd: "C:\\x" }, "win32")).toBeNull()
    expect(resumeCommand({ kind: "claude", conversationId: "ok", cwd: "C:\\a\nb" }, "win32")).toBeNull()
  })

  it("unsafe conversation id restores a plain shell", () => {
    // Re-validated at type time: a snapshot edited on disk must not reach the shell.
    for (const conversationId of ["", "a b", "x;rm -rf /", "$(id)", "a\nb", "'q'", "-x", "--flag", "a".repeat(201)]) {
      expect(resumeCommand({ kind: "claude", conversationId, cwd: "/srv" })).toBeNull()
    }
    for (const cwd of ["relative", "/srv/a\nrm -rf ~", "/srv/a\rb", "/srv/\0x", "/srv/\x1b[2J"]) {
      expect(resumeCommand({ kind: "claude", conversationId: "ok", cwd })).toBeNull()
    }
    expect(resumeCommand({ kind: "gemini" as never, conversationId: "ok", cwd: "/srv" })).toBeNull()

    vi.useFakeTimers()
    writeSnapshot([
      snap({ id: ID_A, agent: { kind: "claude", conversationId: "$(id)", cwd: "/srv" } }),
      snap({ id: ID_B, name: "contoso-2" }),
    ])
    const { sessions, skipped } = restoreSessions([ID_A, ID_B], { fallbackCwd })
    expect(skipped).toEqual([])
    expect(sessions.map((s) => s.id)).toEqual([ID_A, ID_B])
    emit(ID_A, "$ ")
    emit(ID_B, "$ ")
    vi.advanceTimersByTime(RESUME_FALLBACK_MS.runAs + 1000)
    expect(typed(ID_A)).toEqual([])
    expect(typed(ID_B)).toEqual([])
  })

  it("restored session keeps its agent binding", () => {
    vi.useFakeTimers()
    const agent = { kind: "claude" as const, conversationId: "conv-1", cwd: AGENT_CWD }
    writeSnapshot([
      snap({ id: ID_A, agent }),
      snap({ id: ID_B, name: "contoso-2" }),
      snap({ id: ID_C, name: "contoso-3", agent: { kind: "claude", conversationId: "$(id)", cwd: "/srv" } }),
    ])
    const { sessions, skipped } = restoreSessions([ID_A, ID_B, ID_C], { fallbackCwd })
    expect(skipped).toEqual([])
    expect(sessions.find((s) => s.id === ID_A)?.agent).toEqual(agent)

    const byId = new Map(listSessions().map((s) => [s.id, s]))
    expect(byId.get(ID_A)?.agent).toEqual(agent)
    expect(byId.get(ID_B)?.agent).toBeUndefined()
    // A binding that fails validation is not carried onto the restored session.
    expect(byId.get(ID_C)?.agent).toBeUndefined()

    // Flush the debounced snapshot write: the next restart still has the binding.
    vi.advanceTimersByTime(1000)
    const saved = new Map((readSnapshot()?.sessions ?? []).map((s) => [s.id, s]))
    expect(saved.get(ID_A)?.agent).toEqual(agent)
    expect(saved.get(ID_B)?.agent).toBeUndefined()
    expect(saved.get(ID_C)?.agent).toBeUndefined()

    // The resume command is still typed exactly once.
    emit(ID_A, "$ ")
    vi.advanceTimersByTime(RESUME_FALLBACK_MS.runAs + 1000)
    expect(typed(ID_A)).toEqual([`cd '${AGENT_CWD}' && claude --resume conv-1\r`])
  })

  it("restore on a win32 host types the PowerShell resume line", () => {
    vi.useFakeTimers()
    host.platform = "win32"
    const agent = { kind: "claude" as const, conversationId: "conv-w", cwd: AGENT_CWD }
    writeSnapshot([snap({ id: ID_A, agent })])
    restoreSessions([ID_A], { fallbackCwd })
    emit(ID_A, "PS> ")
    vi.advanceTimersByTime(RESUME_FALLBACK_MS.runAs + 1000)
    expect(typed(ID_A)).toEqual([`Set-Location -LiteralPath '${AGENT_CWD}'; if ($?) { claude --resume conv-w }\r`])
  })

  it("resume command is typed after first output", () => {
    vi.useFakeTimers()
    const agent = { kind: "codex" as const, conversationId: "conv-9", cwd: AGENT_CWD }
    writeSnapshot([
      snap({ id: ID_A, agent }),
      snap({ id: ID_B, name: "contoso-2", agent }),
      snap({ id: ID_C, name: "contoso-3", agent, runAsUser: RUN_AS_USER }),
      snap({ id: ID_GONE, name: "contoso-4", agent }),
    ])
    restoreSessions([ID_A, ID_B, ID_C, ID_GONE], { fallbackCwd })
    const command = `cd '${AGENT_CWD}' && codex resume --no-daemon conv-9\r`
    const gonePid = getSession(ID_GONE)!.pty.pid
    exitSession(ID_GONE)

    // Nothing before the shell speaks, nor until its output has gone quiet.
    expect(typed(ID_A)).toEqual([])
    emit(ID_A, "prompt$ ")
    expect(typed(ID_A)).toEqual([])
    vi.advanceTimersByTime(RESUME_QUIET_MS)
    expect(typed(ID_A)).toEqual([command])
    // Exactly once: later output and the fallback type nothing more.
    emit(ID_A, "more")
    vi.advanceTimersByTime(RESUME_FALLBACK_MS.runAs + 1000)
    expect(typed(ID_A)).toEqual([command])

    // A silent shell gets the command on the owner fallback (2 s) …
    expect(typed(ID_B)).toEqual([command])
    // … and a run-as one on its longer fallback, not earlier.
    expect(RESUME_FALLBACK_MS).toEqual({ owner: 2000, runAs: 5000 })
    expect(typed(ID_C)).toEqual([command])

    // A session closed before its shell spoke is never typed into.
    expect(fake.writes.get(gonePid)).toEqual([])
  })

  it("resume waits for output before readiness to go quiet", () => {
    vi.useFakeTimers()
    const agent = { kind: "claude" as const, conversationId: "c1", cwd: AGENT_CWD }
    writeSnapshot([
      snap({ id: ID_A, agent, runAsUser: RUN_AS_USER }),
      snap({ id: ID_B, name: "contoso-2", agent }),
    ])
    restoreSessions([ID_A], { fallbackCwd })
    const command = `cd '${AGENT_CWD}' && claude --resume c1\r`

    // A login banner, then more output (a run-as wrapper, rc files) before the
    // prompt: each chunk restarts the quiet window.
    emit(ID_A, "Last login: Mon Dec 21\r\n")
    vi.advanceTimersByTime(RESUME_QUIET_MS - 50)
    emit(ID_A, "motd line\r\n")
    vi.advanceTimersByTime(RESUME_QUIET_MS - 50)
    emit(ID_A, "user@host:~$ ")
    vi.advanceTimersByTime(RESUME_QUIET_MS - 1)
    expect(typed(ID_A)).toEqual([])
    vi.advanceTimersByTime(1)
    expect(typed(ID_A)).toEqual([command])
    // Exactly once.
    emit(ID_A, "more")
    vi.advanceTimersByTime(RESUME_FALLBACK_MS.runAs)
    expect(typed(ID_A)).toEqual([command])

    // Output that never goes quiet is still capped by the fallback from spawn.
    // (Re-written: the first restore's debounced write replaced the file.)
    writeSnapshot([snap({ id: ID_B, name: "contoso-2", agent })])
    restoreSessions([ID_B], { fallbackCwd })
    for (let t = 0; t < RESUME_FALLBACK_MS.owner; t += 100) {
      emit(ID_B, ".")
      expect(typed(ID_B)).toEqual([])
      vi.advanceTimersByTime(100)
    }
    expect(typed(ID_B)).toEqual([command])
    // No quiet window or fallback left behind (after the snapshot debounce).
    vi.advanceTimersByTime(1000)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("resume types nothing after a close during the quiet window", () => {
    vi.useFakeTimers()
    writeSnapshot([snap({ id: ID_A, agent: { kind: "claude", conversationId: "c1", cwd: AGENT_CWD } })])
    restoreSessions([ID_A], { fallbackCwd })
    const pid = getSession(ID_A)!.pty.pid
    emit(ID_A, "$ ")
    exitSession(ID_A)
    vi.advanceTimersByTime(RESUME_FALLBACK_MS.runAs)
    expect(fake.writes.get(pid)).toEqual([])
  })

  it("resume fallback waits its owner / run-as delay", () => {
    vi.useFakeTimers()
    const agent = { kind: "claude" as const, conversationId: "c1", cwd: AGENT_CWD }
    writeSnapshot([
      snap({ id: ID_A, agent }),
      snap({ id: ID_C, name: "contoso-3", agent, runAsUser: RUN_AS_USER }),
      snap({ id: ID_B, name: "contoso-2", agent }),
    ])
    restoreSessions([ID_A, ID_C, ID_B], { fallbackCwd })
    const pidB = getSession(ID_B)!.pty.pid
    exitSession(ID_B)
    vi.advanceTimersByTime(RESUME_FALLBACK_MS.owner - 1)
    expect(typed(ID_A)).toEqual([])
    vi.advanceTimersByTime(1)
    expect(typed(ID_A)).toHaveLength(1)
    expect(typed(ID_C)).toEqual([])
    vi.advanceTimersByTime(RESUME_FALLBACK_MS.runAs - RESUME_FALLBACK_MS.owner)
    expect(typed(ID_C)).toHaveLength(1)
    // Closed before its fallback fired: nothing typed into the dead PTY.
    expect(fake.writes.get(pidB)).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it("restore skips unknown, live and failing ids", () => {
    createSession({ id: ID_B, cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })
    writeSnapshot([
      snap({ id: ID_A }),
      snap({ id: ID_B, name: "contoso-2" }),
      // Not a UUID: createSession throws, the rest continues.
      snap({ id: "not-a-uuid", name: "contoso-3" }),
      // Run-as account gone: never silently restored as the panel owner.
      snap({ id: ID_C, name: "contoso-4", runAsUser: "no-such-user" }),
    ])
    const unknown = "99999999-8888-4777-8666-555555555555"
    const { sessions, skipped } = restoreSessions([unknown, ID_B, "not-a-uuid", ID_C, ID_A], {
      fallbackCwd,
    })
    expect(sessions.map((s) => s.id)).toEqual([ID_A])
    expect(skipped.map((s) => s.id)).toEqual([unknown, ID_B, "not-a-uuid", ID_C])
    for (const s of skipped) expect(s.reason).toMatch(/\S/)
    expect(skipped[0]!.reason).toMatch(/not in the snapshot/)
    expect(skipped[1]!.reason).toMatch(/already live/)
    expect(skipped[2]!.reason).toMatch(/invalid session id/)
    expect(skipped[3]!.reason).toMatch(/no-such-user/)
    expect(listSessions().map((s) => s.id).sort()).toEqual([ID_A, ID_B].sort())
  })

  it("restore skips an id whose close is still pending", async () => {
    vi.useFakeTimers()
    const live = createSession({ id: ID_A, cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })
    const lingering = new Set([live.pid + 50_000])
    __setCloseDeps({
      kill: () => {},
      readTable: () => new Map([[live.pid, [live.pid + 50_000]]]),
      isAlive: (pid) => lingering.has(pid),
    })
    try {
      const closing = closeSession(ID_A)
      exitSession(ID_A)
      writeSnapshot([snap({ id: ID_A })])
      const { sessions, skipped } = restoreSessions([ID_A], { fallbackCwd })
      expect(sessions).toEqual([])
      expect(skipped).toEqual([{ id: ID_A, reason: expect.stringMatching(/still closing/) }])
      expect(getSession(ID_A)).toBeUndefined()
      lingering.clear()
      await vi.advanceTimersByTimeAsync(100)
      expect(await closing).toBe("exited")
    } finally {
      __setCloseDeps()
    }
  })

  it("resume is not typed when the agent cwd is gone, and is noted", () => {
    vi.useFakeTimers()
    const gone = join(tempDir, "deleted-repo")
    const file = join(tempDir, "a-file")
    writeFileSync(file, "")
    writeSnapshot([
      snap({ id: ID_A, agent: { kind: "claude", conversationId: "c1", cwd: gone } }),
      snap({ id: ID_B, name: "contoso-2", agent: { kind: "codex", conversationId: "c2", cwd: file } }),
      snap({ id: ID_C, name: "contoso-3", agent: { kind: "claude", conversationId: "c3", cwd: AGENT_CWD } }),
    ])
    const { sessions, skipped, notes } = restoreSessions([ID_A, ID_B, ID_C], { fallbackCwd })
    // The sessions themselves still come back; only the resume is dropped.
    expect(sessions.map((s) => s.id)).toEqual([ID_A, ID_B, ID_C])
    expect(skipped).toEqual([])
    expect(notes).toEqual([
      { id: ID_A, reason: `agent working directory not found: ${gone}` },
      { id: ID_B, reason: `agent working directory not found: ${file}` },
    ])
    for (const id of [ID_A, ID_B, ID_C]) emit(id, "$ ")
    vi.advanceTimersByTime(RESUME_FALLBACK_MS.runAs + 1000)
    expect(typed(ID_A)).toEqual([])
    expect(typed(ID_B)).toEqual([])
    expect(typed(ID_C)).toEqual([`cd '${AGENT_CWD}' && claude --resume c3\r`])
  })

  it("restore falls back to a default cwd when the saved one is gone", () => {
    writeSnapshot([snap({ id: ID_A, cwd: join(tempDir, "deleted-dir") })])
    const { sessions, skipped } = restoreSessions([ID_A], { fallbackCwd })
    expect(skipped).toEqual([])
    expect(sessions[0]!.cwd).toBe(fallbackCwd)
    expect(fake.spawnCwds.at(-1)).toBe(fallbackCwd)
  })

  it("name counter continues past restored names", () => {
    writeSnapshot([
      snap({ id: ID_A, name: "workspace-1", project: "workspace" }),
      snap({ id: ID_C, name: "workspace-3", project: "workspace" }),
    ])
    restoreSessions([ID_A, ID_C], { fallbackCwd })
    const next = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "workspace" })
    expect(next.name).toBe("workspace-4")
  })
})
