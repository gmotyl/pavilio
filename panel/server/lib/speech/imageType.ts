/** The image types an answer may show; SVG is left out because it can carry script. */
export type ImageMimeType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((byte, i) => bytes[offset + i] === byte);
}

const ascii = (text: string) => Array.from(text, (ch) => ch.charCodeAt(0));

/**
 * The image type the content itself announces in its first bytes. A file name
 * is never consulted, so `shot.png` holding SVG, HTML or text has no type.
 * This checks the signature only, not that the rest of the file decodes.
 */
export function detectImageType(bytes: Uint8Array): ImageMimeType | undefined {
  if (startsWith(bytes, PNG)) return "image/png";
  if (startsWith(bytes, JPEG)) return "image/jpeg";
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) return "image/gif";
  // RIFF is a container shared with WAV and AVI; the form type after the
  // 4-byte length is what makes it WebP.
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) return "image/webp";
  return undefined;
}
