import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import {
  __resetShuttingDownForTests,
  __setCloseDeps,
  _resetAssignedNamesForTests,
  closeAllSessions,
  createSession,
  getSession,
  listSessions,
  setSessionAgent,
  updateSession,
} from "../terminal-manager"
import { _resetReplayForTests } from "../terminalReplay"
import {
  __resetSnapshotForTests,
  readSnapshot,
  setSnapshotPort,
  snapshotPath,
} from "../session-snapshot"

// Records every rename so the atomic write can be asserted; passes through otherwise.
const fsCalls = vi.hoisted(() => ({ renames: [] as Array<[string, string]> }))
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>()
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      fsCalls.renames.push([from, to])
      return actual.renameSync(from, to)
    },
  }
})

// Fake node-pty: each spawn gets its own fictional pid; a session exits only
// when the test fires its exit handler (directly or via the fake kill below).
const fake = vi.hoisted(() => ({
  nextPid: 900_000,
  exits: new Map<number, () => void>(),
  data: new Map<number, Array<(d: string) => void>>(),
}))
vi.mock("node-pty", () => ({
  spawn: () => {
    const pid = fake.nextPid++
    const callbacks: Array<(d: string) => void> = []
    fake.data.set(pid, callbacks)
    return {
      pid,
      onData: (cb: (d: string) => void) => {
        callbacks.push(cb)
        return { dispose: () => {} }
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
      write: () => {},
    }
  },
}))

function exitSession(id: string): void {
  const session = getSession(id)
  if (session) fake.exits.get(session.pty.pid)?.()
}

function emit(id: string, data: string): void {
  const session = getSession(id)
  for (const cb of fake.data.get(session!.pty.pid) ?? []) cb(data)
}

let previousStateDir: string | undefined
let previousPort: string | undefined
let tempDir: string

beforeEach(() => {
  previousStateDir = process.env.PANEL_AUTH_STATE_DIR
  previousPort = process.env.PANEL_PORT
  tempDir = mkdtempSync(join(tmpdir(), "panel-session-snapshot-"))
  process.env.PANEL_AUTH_STATE_DIR = tempDir
  delete process.env.PANEL_PORT
  fsCalls.renames.length = 0
  _resetAssignedNamesForTests()
  __resetSnapshotForTests()
  // Never signal real processes: a "kill" ends the matching fake PTY.
  __setCloseDeps({
    kill: (pid) => void setTimeout(() => fake.exits.get(pid)?.(), 0),
    readTable: () => new Map(),
    isAlive: (pid) => fake.exits.has(pid),
  })
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  for (const s of listSessions()) exitSession(s.id)
  __resetSnapshotForTests()
  __setCloseDeps()
  __resetShuttingDownForTests()
  _resetReplayForTests()
  vi.restoreAllMocks()
  if (previousStateDir === undefined) delete process.env.PANEL_AUTH_STATE_DIR
  else process.env.PANEL_AUTH_STATE_DIR = previousStateDir
  if (previousPort === undefined) delete process.env.PANEL_PORT
  else process.env.PANEL_PORT = previousPort
  rmSync(tempDir, { recursive: true, force: true })
})

const base = { cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" }

describe("session snapshot", () => {
  it("snapshot lists live sessions after a debounced write", () => {
    const a = createSession(base)
    const b = createSession({ ...base, todo: { project: "contoso", taskId: "t-1" } })
    // Debounced: nothing on disk before the window elapses.
    expect(existsSync(snapshotPath())).toBe(false)
    vi.advanceTimersByTime(250)

    const snap = readSnapshot()
    expect(snap?.version).toBe(1)
    expect(snap?.sessions.map((s) => s.id).sort()).toEqual([a.id, b.id].sort())
    const savedB = snap?.sessions.find((s) => s.id === b.id)
    expect(savedB).toEqual({
      id: b.id,
      name: b.name,
      project: "contoso",
      cwd: base.cwd,
      createdAt: b.createdAt,
      todo: { project: "contoso", taskId: "t-1" },
    })

    // Each trigger alone, with the debounce flushed in between, so dropping
    // any single one leaves the snapshot stale and fails its step.
    const savedA = () => readSnapshot()?.sessions.find((s) => s.id === a.id)

    updateSession(a.id, { name: "renamed" })
    vi.advanceTimersByTime(250)
    expect(savedA()?.name).toBe("renamed")

    updateSession(a.id, { project: "fabrikam" })
    vi.advanceTimersByTime(250)
    expect(savedA()?.project).toBe("fabrikam")

    setSessionAgent(a.id, { kind: "claude", conversationId: "conv-1", cwd: "/work" })
    vi.advanceTimersByTime(250)
    expect(savedA()?.agent).toEqual({ kind: "claude", conversationId: "conv-1", cwd: "/work" })

    emit(a.id, "\x1b]0;building\x07")
    vi.advanceTimersByTime(250)
    expect(savedA()?.title).toBe("building")

    emit(a.id, "\x1b]0;\x07")
    vi.advanceTimersByTime(250)
    expect(savedA()?.title).toBeUndefined()

    // A shell exit drops the session from the list.
    exitSession(b.id)
    vi.advanceTimersByTime(250)
    expect(readSnapshot()?.sessions.map((s) => s.id)).toEqual([a.id])
  })

  it("an unchanged agent binding does not rewrite the snapshot", () => {
    const a = createSession(base)
    const agent = { kind: "claude" as const, conversationId: "conv-1", cwd: "/work" }
    setSessionAgent(a.id, agent)
    vi.advanceTimersByTime(250)
    const writes = fsCalls.renames.length
    expect(setSessionAgent(a.id, { ...agent })).toBe(true)
    vi.advanceTimersByTime(250)
    expect(fsCalls.renames.length).toBe(writes)
    setSessionAgent(a.id, { ...agent, conversationId: "conv-2" })
    vi.advanceTimersByTime(250)
    expect(fsCalls.renames.length).toBe(writes + 1)
  })

  it("snapshot is written atomically", () => {
    createSession(base)
    vi.advanceTimersByTime(250)
    const path = snapshotPath()
    expect(fsCalls.renames).toEqual([[`${path}.tmp`, path]])
    expect(readdirSync(tempDir).filter((f) => f.endsWith(".tmp"))).toEqual([])
    if (process.platform !== "win32") {
      expect(statSync(path).mode & 0o777).toBe(0o600)
    }
  })

  it("closing the last session deletes the snapshot", () => {
    const a = createSession(base)
    const b = createSession(base)
    vi.advanceTimersByTime(250)
    expect(existsSync(snapshotPath())).toBe(true)

    exitSession(a.id)
    vi.advanceTimersByTime(250)
    expect(existsSync(snapshotPath())).toBe(true)

    exitSession(b.id)
    vi.advanceTimersByTime(250)
    expect(existsSync(snapshotPath())).toBe(false)
  })

  it("shutdown sweep leaves the snapshot untouched", async () => {
    vi.useRealTimers()
    createSession(base)
    createSession(base)
    // Flushed before shutdown starts: nothing is pending.
    await new Promise((r) => setTimeout(r, 300))
    const before = readFileSync(snapshotPath(), "utf8")
    const renamesBefore = fsCalls.renames.length

    await closeAllSessions({ hupToTermMs: null, termToKillMs: 10, afterKillMs: 10 })
    expect(listSessions()).toEqual([])
    await new Promise((r) => setTimeout(r, 300))

    // Neither the sweep's exits nor the freeze itself rewrote the file.
    expect(readFileSync(snapshotPath(), "utf8")).toBe(before)
    expect(fsCalls.renames.length).toBe(renamesBefore)
  })

  it("shutdown flushes a change still inside the debounce window", async () => {
    vi.useRealTimers()
    const a = createSession(base)
    const b = createSession(base)
    await new Promise((r) => setTimeout(r, 300))
    // A rename and a bind inside the 250 ms window right before a clean stop.
    updateSession(a.id, { name: "late-rename" })
    setSessionAgent(b.id, { kind: "claude", conversationId: "conv-late", cwd: "/work" })

    await closeAllSessions({ hupToTermMs: null, termToKillMs: 10, afterKillMs: 10 })
    expect(listSessions()).toEqual([])
    await new Promise((r) => setTimeout(r, 300))

    // The pending change is on disk; the sweep's own exits are not recorded.
    const saved = new Map((readSnapshot()?.sessions ?? []).map((s) => [s.id, s]))
    expect([...saved.keys()].sort()).toEqual([a.id, b.id].sort())
    expect(saved.get(a.id)?.name).toBe("late-rename")
    expect(saved.get(b.id)?.agent).toEqual({ kind: "claude", conversationId: "conv-late", cwd: "/work" })
  })

  it("shutdown with no snapshot and nothing pending writes none", async () => {
    vi.useRealTimers()
    createSession(base)
    await new Promise((r) => setTimeout(r, 300))
    rmSync(snapshotPath())

    await closeAllSessions({ hupToTermMs: null, termToKillMs: 10, afterKillMs: 10 })
    await new Promise((r) => setTimeout(r, 300))
    expect(existsSync(snapshotPath())).toBe(false)
  })

  it("write failure is logged and swallowed", () => {
    // A regular file where the state directory should be: mkdir/write throw.
    const blocker = join(tempDir, "not-a-dir")
    writeFileSync(blocker, "")
    process.env.PANEL_AUTH_STATE_DIR = blocker
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

    const meta = createSession(base)
    expect(meta.id).toBeTruthy()
    expect(() => vi.advanceTimersByTime(250)).not.toThrow()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("[session-snapshot]"), expect.anything())
  })

  it("snapshot path includes the panel port", () => {
    expect(snapshotPath()).toBe(join(tempDir, "sessions-3010.json"))
    process.env.PANEL_PORT = "3123"
    expect(snapshotPath()).toBe(join(tempDir, "sessions-3123.json"))
  })

  it("snapshot path follows the port the panel resolved to", () => {
    // No PANEL_PORT: a configured port the panel stepped past (3010 taken,
    // listening on 3011) must not share the other instance's file.
    setSnapshotPort(3011)
    expect(snapshotPath()).toBe(join(tempDir, "sessions-3011.json"))
    createSession(base)
    vi.advanceTimersByTime(250)
    expect(existsSync(join(tempDir, "sessions-3011.json"))).toBe(true)
    expect(existsSync(join(tempDir, "sessions-3010.json"))).toBe(false)
  })

  it("an ephemeral panel port turns the snapshot off", () => {
    // Another instance's (or a fixed-port run's) file must not be offered either.
    const otherFile = join(tempDir, "sessions-3010.json")
    const otherContent = JSON.stringify({
      version: 1,
      savedAt: "x",
      sessions: [{ id: "s1", name: "n", project: "p", cwd: "/", createdAt: "x" }],
    })
    writeFileSync(otherFile, otherContent)
    setSnapshotPort(null)
    expect(readSnapshot()).toBeNull()
    const a = createSession(base)
    vi.advanceTimersByTime(250)
    updateSession(a.id, { name: "renamed" })
    vi.advanceTimersByTime(250)
    expect(readdirSync(tempDir).filter((f) => f.startsWith("sessions-"))).toEqual(["sessions-3010.json"])
    // The path still falls back to 3010, so only the write guard keeps a
    // port-0 panel from overwriting that instance's snapshot.
    expect(readFileSync(otherFile, "utf8")).toBe(otherContent)
    expect(readSnapshot()).toBeNull()
  })

  it("readSnapshot returns null for invalid or unknown-version files", () => {
    expect(readSnapshot()).toBeNull()
    writeFileSync(snapshotPath(), "{ not json")
    expect(readSnapshot()).toBeNull()
    writeFileSync(snapshotPath(), JSON.stringify({ version: 2, savedAt: "x", sessions: [] }))
    expect(readSnapshot()).toBeNull()
    writeFileSync(snapshotPath(), JSON.stringify({ version: 1, savedAt: "x" }))
    expect(readSnapshot()).toBeNull()
    writeFileSync(snapshotPath(), JSON.stringify({ version: 1, savedAt: "x", sessions: [] }))
    expect(readSnapshot()).toEqual({ version: 1, savedAt: "x", sessions: [] })
  })

  it("readSnapshot drops null and malformed entries", () => {
    const valid = {
      id: "3f2b8c1e-4d5a-4b6c-8e9f-0a1b2c3d4e5f",
      name: "contoso-1",
      project: "contoso",
      cwd: "/srv/repo",
      createdAt: "2026-12-20T10:00:00.000Z",
      title: "building",
      todo: { project: "contoso", taskId: "t-1" },
      runAsUser: "someone",
      agent: { kind: "claude", conversationId: "conv-1", cwd: "/srv/repo" },
    }
    const minimal = { id: "m", name: "n", project: "p", cwd: "/c", createdAt: "t" }
    writeFileSync(
      snapshotPath(),
      JSON.stringify({
        version: 1,
        savedAt: "x",
        sessions: [
          null,
          valid,
          "junk",
          { ...minimal, id: 42 },
          { name: "no-id", project: "p", cwd: "/c", createdAt: "t" },
          { ...minimal, todo: { project: "p" } },
          { ...minimal, runAsUser: 7 },
          { ...minimal, title: null },
          minimal,
        ],
      }),
    )
    expect(readSnapshot()?.sessions).toEqual([valid, minimal])
  })

  it("readSnapshot keeps an entry but drops its invalid agent binding", () => {
    const entry = { id: "m", name: "n", project: "p", cwd: "/c", createdAt: "t" }
    writeFileSync(
      snapshotPath(),
      JSON.stringify({
        version: 1,
        savedAt: "x",
        sessions: [{ ...entry, agent: { kind: "claude", conversationId: "--flag", cwd: "/srv" } }],
      }),
    )
    expect(readSnapshot()?.sessions).toEqual([entry])
  })
})
