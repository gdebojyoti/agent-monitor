// The tray icon: a green dot, drawn in code so the overlay needs no image file.

/** The Idle green from the renderer's styles, #3fb871. */
const DOT = { red: 0x3f, green: 0xb8, blue: 0x71 };
/** How far the dot reaches from the middle, as a share of the icon's width. */
const RADIUS = 0.4;
/** Samples per pixel along each side, to smooth the dot's edge. */
const SAMPLES = 4;

/**
 * A size × size bitmap of the dot, four bytes a pixel in the order blue, green, red, alpha, with
 * the colour multiplied by the alpha: the raw form nativeImage's createFromBitmap and
 * addRepresentation (given a width and height) take on Windows.
 */
export function drawTrayDot(size: number): Buffer {
  const bitmap = Buffer.alloc(size * size * 4);
  const middle = size / 2;
  const radius = size * RADIUS;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let inside = 0;
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const dx = x + (sx + 0.5) / SAMPLES - middle;
          const dy = y + (sy + 0.5) / SAMPLES - middle;
          if (dx * dx + dy * dy <= radius * radius) inside++;
        }
      }
      const alpha = inside / (SAMPLES * SAMPLES);
      const at = (y * size + x) * 4;
      bitmap[at] = Math.round(DOT.blue * alpha);
      bitmap[at + 1] = Math.round(DOT.green * alpha);
      bitmap[at + 2] = Math.round(DOT.red * alpha);
      bitmap[at + 3] = Math.round(255 * alpha);
    }
  }
  return bitmap;
}
