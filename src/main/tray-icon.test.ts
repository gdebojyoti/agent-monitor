import { describe, expect, it } from "vitest";
import { drawTrayDot } from "./tray-icon";

/** The pixel at (x, y), as [blue, green, red, alpha]. */
function pixel(bitmap: Buffer, size: number, x: number, y: number) {
  const at = (y * size + x) * 4;
  return [...bitmap.subarray(at, at + 4)];
}

describe("drawTrayDot", () => {
  it.each([16, 32])("draws a %i-pixel square, four bytes a pixel", (size) => {
    expect(drawTrayDot(size)).toHaveLength(size * size * 4);
  });

  it("fills the middle with the Idle green (#3fb871), fully opaque", () => {
    expect(pixel(drawTrayDot(16), 16, 8, 8)).toEqual([0x71, 0xb8, 0x3f, 0xff]);
  });

  it("leaves the corners transparent", () => {
    const bitmap = drawTrayDot(16);
    for (const [x, y] of [[0, 0], [15, 0], [0, 15], [15, 15]] as const) {
      expect(pixel(bitmap, 16, x, y)).toEqual([0, 0, 0, 0]);
    }
  });
});
