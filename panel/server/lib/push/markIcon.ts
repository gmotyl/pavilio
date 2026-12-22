import { createReadStream } from "node:fs";
import dynamicIconImports from "lucide-react/dynamicIconImports.mjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { PROJECT_MARK_LUCIDE_NAMES } from "../../../src/features/projects/projectIdentity";
import { MARK_MAX_BYTES, findMarkFile } from "../projects/markFile";
import type { ResolvedMark } from "./projectMark";

const SIZE = 192;
/** The glyph's share of the tile, as `ProjectMark` draws it. */
const GLYPH_SHARE = 0.6;
/** A 256 KB file can still declare an enormous picture. */
const MAX_INPUT_PIXELS = 8192 * 8192;
/** The service worker stops waiting for the icon after 2 s. */
const TIME_LIMIT_MS = 2000;

/** Black or white, whichever has the higher WCAG contrast with `hex` (`#rgb` or `#rrggbb`). */
function glyphColor(hex: string): string {
  const digits = hex.length === 4 ? [...hex.slice(1)].map((d) => d + d) : hex.slice(1).match(/../g)!;
  const [r, g, b] = digits.map((d) => {
    const c = parseInt(d, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000" : "#fff";
}

// `tsx`, which runs the panel, wraps the default export once more for some versions of the package.
const glyphImports =
  (dynamicIconImports as { default?: unknown }).default === undefined
    ? dynamicIconImports
    : (dynamicIconImports as unknown as { default: typeof dynamicIconImports }).default;

async function glyphSvg(name: string, color: string): Promise<Buffer> {
  // Loads one icon, by the package's public entry: its own files are laid out differently per version.
  const load = glyphImports[PROJECT_MARK_LUCIDE_NAMES[name] as keyof typeof glyphImports];
  const { default: Glyph } = await load();
  const size = SIZE * GLYPH_SHARE;
  const offset = (SIZE - size) / 2;
  const glyph = createElement(Glyph, { size, x: offset, y: offset, color: glyphColor(color) });
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}">${renderToStaticMarkup(glyph)}</svg>`,
  );
}

/**
 * The project's mark image, or null when there is none or it is over the upload limit, which a file
 * copied into the folder never met. The read itself stops one byte past the limit.
 */
async function markImage(dir: string): Promise<Buffer | null> {
  // Whichever mark file is there, not the one `mark` names: that is what the panel shows.
  const file = await findMarkFile(dir);
  if (!file) return null;
  const chunks: Buffer[] = [];
  for await (const chunk of createReadStream(file.path, { end: MARK_MAX_BYTES })) chunks.push(chunk as Buffer);
  const image = Buffer.concat(chunks);
  return image.length > MARK_MAX_BYTES ? null : image;
}

function draw(source: Buffer, color: string): Promise<Buffer> {
  return sharp(source, { limitInputPixels: MAX_INPUT_PIXELS })
    .resize(SIZE, SIZE, { fit: "cover" })
    .flatten({ background: color })
    .png()
    .toBuffer();
}

let lastDraw: Promise<unknown> = Promise.resolve();

/**
 * Load an image and draw it, or null when that fails or takes longer than `limitMs`. A crafted SVG
 * can keep librsvg busy for minutes and cannot be interrupted, so draws run one at a time: such a
 * file holds one thread of Node's pool, never all of them. An image is loaded only at its turn, so
 * those waiting behind a slow one hold no memory for theirs.
 */
async function drawWithin(
  load: () => Promise<Buffer | null>,
  color: string,
  limitMs: number,
): Promise<Buffer | null> {
  let expired = false;
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      resolve(null);
    }, limitMs);
  });
  const loadAndDraw = async () => {
    const source = expired ? null : await load();
    return source && !expired ? draw(source, color) : null;
  };
  const drawn = lastDraw.then(loadAndDraw).catch(() => null);
  lastDraw = drawn;
  try {
    return await Promise.race([drawn, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A project's mark as a 192 px PNG on its colour. An image fills the tile, as in the panel. Null
 * for an emoji, which the service worker draws itself, and for an image or a glyph that is gone,
 * too large or unusable.
 */
export async function renderMarkIcon(
  { mark, color }: ResolvedMark,
  dir: string,
  limitMs = TIME_LIMIT_MS,
): Promise<Buffer | null> {
  if (mark.startsWith("lucide:")) {
    return drawWithin(() => glyphSvg(mark.slice("lucide:".length), color), color, limitMs);
  }
  return mark.startsWith("image:") ? drawWithin(() => markImage(dir), color, limitMs) : null;
}
