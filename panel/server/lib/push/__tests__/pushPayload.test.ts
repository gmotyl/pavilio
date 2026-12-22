import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { notificationText } from "../../../../src/features/notifications/notificationText";
import { derivedProjectColor } from "../../../../src/features/projects/projectIdentity";

let root = "";
vi.mock("../../../config.js", () => ({ getConfig: () => ({ projectsDir: root }) }));

import { buildPushPayload } from "../pushPayload";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "panel-push-payload-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function project(name: string, identity?: object, kind = "project") {
  mkdirSync(join(root, name));
  writeFileSync(join(root, name, "PROJECT.md"), `---\nkind: ${kind}\n---\n# ${name}\n`);
  if (identity) writeFileSync(join(root, name, "identity.json"), JSON.stringify(identity));
}

const session = { id: "sess-42", name: "claude-3", project: "alpha" };
const iconOf = (name: string) => buildPushPayload({ session: { ...session, project: name } }).icon;

describe("push payload", () => {
  it("carries the same words as the page's notification", () => {
    project("alpha", { mark: "emoji:🚀" });
    const inputs = [
      { session },
      { session: { ...session, title: "Fix  the\nreader bar" } },
      { session, latestUtterance: `## Done\n\n**All** tests pass, see [the log](https://example.com). ${"word ".repeat(60)}` },
    ];
    for (const input of inputs) {
      const { icon: _icon, ...words } = buildPushPayload(input);
      expect(words).toEqual(notificationText(input));
    }
  });

  it("sends an emoji mark with the project colour", () => {
    project("alpha", { mark: "emoji:🚀", color: "#61afef" });
    project("beta", { mark: "emoji:🚀" });
    project("gamma", { mark: "emoji:🚀", color: "var(--accent)" });
    expect(iconOf("alpha")).toEqual({ emoji: "🚀", color: "#61afef" });
    expect(iconOf("beta")).toEqual({ emoji: "🚀", color: derivedProjectColor("beta") });
    // The worker paints with it, so anything but a hex must not get through.
    expect(iconOf("gamma")).toEqual({ emoji: "🚀", color: derivedProjectColor("gamma") });
  });

  it("sends a URL for image and registered marks", () => {
    project("alpha", { mark: "image:mark.webp" });
    project("beta & co", { mark: "lucide:rocket" });
    expect(iconOf("alpha")).toEqual({ url: "/api/push/icon/alpha" });
    expect(iconOf("beta & co")).toEqual({ url: "/api/push/icon/beta%20%26%20co" });
  });

  it("sends no icon for a project without a mark", () => {
    project("alpha", { color: "#61afef" });
    project("beta", { mark: "lucide:unregistered" });
    for (const name of ["alpha", "beta"]) {
      expect(buildPushPayload({ session: { ...session, project: name } })).not.toHaveProperty("icon");
    }
  });

  it("uses the fixed mark of a research or knowledge project", () => {
    project("alpha", { mark: "emoji:🚀" }, "research");
    project("beta", undefined, "knowledge");
    expect(iconOf("alpha")).toEqual({ url: "/api/push/icon/alpha" });
    expect(iconOf("beta")).toEqual({ url: "/api/push/icon/beta" });
  });

  it("sends the words without an icon when the project is unknown or unreadable", () => {
    // A directory in place of each file: reading it fails whoever runs the test.
    mkdirSync(join(root, "no-card", "PROJECT.md"), { recursive: true });
    writeFileSync(join(root, "no-card", "identity.json"), JSON.stringify({ mark: "emoji:🚀" }));
    project("no-identity");
    mkdirSync(join(root, "no-identity", "identity.json"));
    for (const name of ["deleted", "", "..", "no-card", "no-identity"]) {
      const input = { session: { ...session, project: name } };
      expect(buildPushPayload(input)).toEqual(notificationText(input));
    }
  });

  it("stays under 3 KB at maximum lengths", () => {
    // 255 bytes is the longest directory name; percent-encoding triples it. A
    // session name has no limit of its own.
    const longest = "ł".repeat(127);
    project(longest, { mark: "lucide:rocket" });
    const payload = buildPushPayload({
      session: { id: "0".repeat(36), name: "漢".repeat(5000), project: longest },
      latestUtterance: "漢".repeat(5000),
    });
    expect(payload.icon).toBeDefined();
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThan(3 * 1024);
  });
});
