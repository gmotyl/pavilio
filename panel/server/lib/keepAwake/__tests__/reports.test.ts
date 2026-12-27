import { afterEach, describe, expect, it } from "vitest"
import { getReport, removeReport, setReport } from "../reports"

const work = { tasks: [{ type: "shell", command: "sleep 40" }], wakeups: [{ nextFireAt: 1 }] }

afterEach(() => {
  removeReport("a")
  removeReport("b")
})

describe("background work reports", () => {
  it("keeps the latest report of each session", () => {
    setReport("a", work)
    setReport("b", work)
    const next = { tasks: [], wakeups: [{ nextFireAt: 2 }] }
    setReport("a", next)
    expect(getReport("a")).toEqual(next)
    expect(getReport("b")).toEqual(work)
  })

  it("an undefined report clears the earlier one", () => {
    setReport("a", work)
    setReport("a", undefined)
    expect(getReport("a")).toBeUndefined()
  })

  it("removes one session's report", () => {
    setReport("a", work)
    setReport("b", work)
    removeReport("a")
    expect(getReport("a")).toBeUndefined()
    expect(getReport("b")).toEqual(work)
  })
})
