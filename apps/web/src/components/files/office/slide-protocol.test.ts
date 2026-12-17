import { describe, expect, it } from "vite-plus/test";
import { cappedVectorSize, intrinsicTileScale, vectorRasterSize } from "./slide-protocol";

describe("SVG picture sizes", () => {
  it("caps a picture's natural size at the longest kept side", () => {
    expect(cappedVectorSize({ width: 4000, height: 2000 })).toEqual({ width: 2560, height: 1280 });
    expect(cappedVectorSize({ width: 300, height: 200 })).toEqual({ width: 300, height: 200 });
  });

  it("rasterizes a tiled picture at least at its capped natural size", () => {
    const natural = { width: 4000, height: 2000 };

    expect(vectorRasterSize({ size: undefined }, natural)).toEqual({ width: 2560, height: 1280 });
    expect(vectorRasterSize({ size: { width: 100, height: 100 } }, natural)).toEqual({
      width: 100,
      height: 100,
    });
    expect(vectorRasterSize({ size: { width: 100, height: 3000 }, tile: true }, natural)).toEqual({
      width: 2560,
      height: 3000,
    });
    expect(vectorRasterSize({ size: undefined }, undefined)).toBeUndefined();
  });

  it("scales a capped tile back to the picture's intrinsic size", () => {
    expect(
      intrinsicTileScale({ width: 4000, height: 2000 }, { width: 2560, height: 1280 }),
    ).toEqual({ x: 4000 / 2560, y: 2000 / 1280 });
    expect(
      intrinsicTileScale({ width: 300, height: 200 }, { width: 300, height: 200 }),
    ).toBeUndefined();
    expect(intrinsicTileScale(undefined, { width: 300, height: 200 })).toBeUndefined();
  });
});
