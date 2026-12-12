/**
 * Where the boot legend's jsdom tests place a row control. jsdom lays nothing
 * out, so `BootLegend.test.tsx` stubs the rects; these are the stubbed numbers,
 * and `SpeechControlBar.surface.layout.test.tsx` measures the real row against
 * them, so the stub cannot drift from the row it stands in for.
 *
 * Offsets are from the top of the speech bar (the cell's top edge).
 */
export const CONTROL_TOP = 6;
export const CONTROL_SIZE = 44;
export const CONTROL_CENTRE_Y = CONTROL_TOP + CONTROL_SIZE / 2;
