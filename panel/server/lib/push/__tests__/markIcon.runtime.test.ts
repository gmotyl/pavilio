import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";

// Vitest and `tsx`, which runs the panel, load the icon package differently, so the in-process
// suite cannot tell whether the running panel can draw a registered mark.
it("draws a registered mark in the panel's own runtime", async () => {
  const module = new URL("../markIcon.ts", import.meta.url).href;
  const script = `
    const { renderMarkIcon } = await import(${JSON.stringify(module)});
    const icon = await renderMarkIcon({ mark: "lucide:term", color: "#0000ff" }, ".", 60_000);
    console.log("icon bytes:", icon?.length ?? 0);
    process.exit(0);`;
  const env = { ...process.env };
  delete env.PAVILIO_CANONICAL_ROOT;
  const args = ["--import", "tsx", "--input-type=module", "-e", script];
  const { stdout } = await promisify(execFile)(process.execPath, args, { env });
  expect(stdout).toMatch(/icon bytes: [1-9]/);
});
