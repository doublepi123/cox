import { describe, expect, it } from "vite-plus/test";

import { loneImageFrameSize } from "./TimelineUserMessageRow.logic";

describe("loneImageFrameSize", () => {
  it("keeps the image's shape, caps it at 192px tall and never upscales it", () => {
    expect(loneImageFrameSize({ width: 1600, height: 1000 })).toEqual({
      width: 307.2,
      height: 192,
    });
    expect(loneImageFrameSize({ width: 300, height: 100 })).toEqual({ width: 300, height: 100 });
  });

  it("keeps a sliver of a very tall image tappable", () => {
    expect(loneImageFrameSize({ width: 10, height: 4000 })).toEqual({ width: 10, height: 192 });
    expect(loneImageFrameSize({ width: 100, height: 4000 })).toEqual({ width: 24, height: 192 });
  });
});
