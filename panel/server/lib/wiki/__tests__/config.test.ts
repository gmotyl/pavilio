import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { readWikiConfig, WIKI_CONFIG_DEFAULTS } from "../config";

let dir = "";
let prefsPath = "";

function writePrefs(doc: unknown) {
  writeFileSync(prefsPath, typeof doc === "string" ? doc : JSON.stringify(doc));
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wiki-config-"));
  prefsPath = join(dir, "preferences.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("readWikiConfig", () => {
  it("defaults when keys are absent", () => {
    writePrefs({ version: 1, "view.wide": true });
    expect(readWikiConfig(prefsPath)).toEqual({ sessionStartIngest: true, writerModel: "haiku", searchMinPages: 300 });
    // A missing file and a corrupt one are the same "nothing configured".
    expect(readWikiConfig(join(dir, "missing.json"))).toEqual(WIKI_CONFIG_DEFAULTS);
    writePrefs("{ not json");
    expect(readWikiConfig(prefsPath)).toEqual(WIKI_CONFIG_DEFAULTS);
    writePrefs([1, 2, 3]);
    expect(readWikiConfig(prefsPath)).toEqual(WIKI_CONFIG_DEFAULTS);
  });

  it("reads sessionStartIngest false", () => {
    writePrefs({ version: 1, "wiki.sessionStartIngest": false, "wiki.writerModel": "sonnet" });
    expect(readWikiConfig(prefsPath)).toEqual({ sessionStartIngest: false, writerModel: "sonnet", searchMinPages: 300 });
  });

  it("falls back on wrong types", () => {
    writePrefs({ version: 1, "wiki.sessionStartIngest": "false", "wiki.writerModel": 42 });
    expect(() => readWikiConfig(prefsPath)).not.toThrow();
    expect(readWikiConfig(prefsPath)).toEqual({ sessionStartIngest: true, writerModel: "haiku", searchMinPages: 300 });
    // A blank model names nothing, so it is treated like a missing one.
    writePrefs({ version: 1, "wiki.sessionStartIngest": null, "wiki.writerModel": "  " });
    expect(readWikiConfig(prefsPath)).toEqual({ sessionStartIngest: true, writerModel: "haiku", searchMinPages: 300 });
  });

  it("searchMinPages defaults to 300 and accepts a positive number", () => {
    writePrefs({ version: 1 });
    expect(readWikiConfig(prefsPath).searchMinPages).toBe(300);
    writePrefs({ version: 1, "wiki.searchMinPages": 500 });
    expect(readWikiConfig(prefsPath).searchMinPages).toBe(500);
    // A non-number, zero or a negative count reads like a missing one.
    for (const bad of ["x", "500", 0, -5, null, Number.NaN]) {
      writePrefs({ version: 1, "wiki.searchMinPages": bad });
      expect(readWikiConfig(prefsPath).searchMinPages).toBe(300);
    }
  });
});
