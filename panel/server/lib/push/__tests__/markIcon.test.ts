import { describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { configMock, withProjectsDir } from "../../../test-kit";

const projects = withProjectsDir("pavilio-mark-icon-test-");
vi.mock("../../../config", () => configMock(() => projects.dir()));

import { PROJECT_MARK_ICONS } from "../../../../src/features/projects/projectIdentity";
import { renderMarkIcon } from "../markIcon";

const BLUE = "#0000ff";
const RED = [255, 0, 0];
const GREEN = [0, 255, 0];

/** The project folder, holding the given files. */
function folder(files: Record<string, string | Buffer> = {}): string {
  const dir = join(projects.dir(), "alpha");
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}

const svg = (attrs: string, body: string) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`);

const picture = (width: number, height: number, background: string) =>
  sharp({ create: { width, height, channels: 4, background } });

/** The decoded icon: its format, size and the colour of one pixel. */
async function decode(icon: Buffer | null) {
  expect(icon).not.toBeNull();
  const { format, width, height } = await sharp(icon!).metadata();
  const { data, info } = await sharp(icon!).raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => {
    const start = (y * info.width + x) * info.channels;
    return [...data.subarray(start, start + 3)];
  };
  return { format, width, height, at, data };
}

const PNG_192 = { format: "png", width: 192, height: 192 };

describe("renderMarkIcon", () => {
  it("renders image and registered marks as a 192 px PNG", async () => {
    // A wide image: the panel covers the tile, so its middle fills the icon.
    const png = await picture(80, 40, "#ff0000").png().toBuffer();
    const webp = await picture(500, 500, "#ff0000").webp({ lossless: true }).toBuffer();
    const svgMark = svg('viewBox="0 0 10 10"', '<rect width="10" height="10" fill="#f00"/>');
    for (const [name, bytes] of [["mark.png", png], ["mark.webp", webp], ["mark.svg", svgMark]] as const) {
      const dir = join(projects.dir(), name.slice(5));
      mkdirSync(dir);
      writeFileSync(join(dir, name), bytes);
      const icon = await decode(await renderMarkIcon({ mark: `image:${name}`, color: BLUE }, dir));
      expect(icon).toMatchObject(PNG_192);
      for (const [x, y] of [[1, 1], [96, 96], [190, 190]]) expect(icon.at(x, y), name).toEqual(RED);
    }

    const drawn = new Set<string>();
    for (const name of PROJECT_MARK_ICONS) {
      const icon = await decode(await renderMarkIcon({ mark: `lucide:${name}`, color: BLUE }, folder()));
      expect(icon, name).toMatchObject(PNG_192);
      expect(icon.at(2, 2), name).toEqual([0, 0, 255]);
      drawn.add(icon.data.toString("base64"));
    }
    expect(drawn.size).toBe(PROJECT_MARK_ICONS.length);
  });

  // Vitest and `tsx`, which runs the panel, load the icon package differently.
  it("draws a registered mark in the panel's own runtime", async () => {
    const script = `
      const { renderMarkIcon } = await import(${JSON.stringify(new URL("../markIcon.ts", import.meta.url).href)});
      const icon = await renderMarkIcon({ mark: "lucide:term", color: "#0000ff" }, ".", 20_000);
      console.log("icon bytes:", icon?.length ?? 0);
      process.exit(0);`;
    const env = { ...process.env };
    delete env.PAVILIO_CANONICAL_ROOT;
    const args = ["--import", "tsx", "--input-type=module", "-e", script];
    const { stdout } = await promisify(execFile)(process.execPath, args, { env });
    expect(stdout).toMatch(/icon bytes: [1-9]/);
  }, 30_000);

  it("shows the project colour through a transparent image", async () => {
    const dir = folder({ "mark.svg": svg('viewBox="0 0 10 10"', '<rect x="4" y="4" width="2" height="2" fill="#f00"/>') });
    const icon = await decode(await renderMarkIcon({ mark: "image:mark.svg", color: "#0f0" }, dir));
    expect(icon.at(5, 5)).toEqual(GREEN);
    expect(icon.at(96, 96)).toEqual(RED);
  });

  it("draws a small SVG sharp instead of enlarging its pixels", async () => {
    const dir = folder({
      "mark.svg": svg('width="8" height="8" viewBox="0 0 8 8"', '<rect width="4" height="8" fill="#f00"/>'),
    });
    const icon = await decode(await renderMarkIcon({ mark: "image:mark.svg", color: BLUE }, dir));
    // Enlarged from 8 px, the edge would blend over some 24 px.
    expect(icon.at(94, 96)).toEqual(RED);
    expect(icon.at(97, 96)).toEqual([0, 0, 255]);
  });

  it("draws the glyph dark on a light colour and white on a dark one", async () => {
    // The middle of the box glyph is where its edges meet, so it is painted.
    const glyph = async (color: string) =>
      (await decode(await renderMarkIcon({ mark: "lucide:cube", color }, folder()))).at(96, 97)[0];
    expect(await glyph("#ffee88")).toBeLessThan(40);
    expect(await glyph("#fe8")).toBeLessThan(40);
    expect(await glyph("#101040")).toBe(255);
  });

  it("answers null for an emoji, and for a missing, linked or unreadable file", async () => {
    expect(await renderMarkIcon({ mark: "emoji:🚀", color: BLUE }, folder())).toBeNull();
    const image = { mark: "image:mark.png", color: BLUE };
    expect(await renderMarkIcon(image, folder())).toBeNull();

    writeFileSync(join(projects.root(), "outside.png"), await picture(9, 9, "#ff0000").png().toBuffer());
    symlinkSync(join(projects.root(), "outside.png"), join(folder(), "mark.png"));
    expect(await renderMarkIcon(image, folder())).toBeNull();

    const svgMark = { mark: "image:mark.svg", color: BLUE };
    expect(await renderMarkIcon(svgMark, folder({ "mark.svg": "<svg not xml" }))).toBeNull();
    const huge = svg('width="1000000" height="1000000"', "<rect/>");
    expect(await renderMarkIcon(svgMark, folder({ "mark.svg": huge }))).toBeNull();
  });

  it("does not load what an SVG refers to", async () => {
    const outside = join(projects.root(), "outside.png");
    writeFileSync(outside, await picture(9, 9, "#ff0000").png().toBuffer());
    const dir = folder({ "mark.svg": svg('viewBox="0 0 9 9"', `<image width="9" height="9" href="file://${outside}"/>`) });
    const icon = await decode(await renderMarkIcon({ mark: "image:mark.svg", color: BLUE }, dir));
    expect(icon.at(96, 96)).toEqual([0, 0, 255]);
  });

  it("answers null when the glyph's own file cannot be loaded", async () => {
    expect(await renderMarkIcon({ mark: "lucide:no-such-glyph", color: BLUE }, folder())).toBeNull();
  });
});
