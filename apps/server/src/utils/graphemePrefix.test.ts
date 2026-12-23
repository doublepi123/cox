import { describe, expect, it } from "@effect/vitest";

import { graphemePrefix, graphemePrefixByCodePoints } from "@t3tools/shared/graphemes";

describe("graphemePrefix", () => {
  it("cuts ASCII text at the limit", () => {
    expect(graphemePrefix("hello world", 5)).toBe("hello");
    expect(graphemePrefix("hello", 10)).toBe("hello");
    expect(graphemePrefix("hello", 0)).toBe("");
  });

  it("never splits a CRLF pair, a combining mark or an emoji", () => {
    expect(graphemePrefix("ab\r\ncd", 3)).toBe("ab");
    expect(graphemePrefix("cafe\u0301 au lait", 4)).toBe("caf");
    expect(graphemePrefix("a👍🏽b", 2)).toBe("a");
    expect(graphemePrefix("a👍🏽b", 5)).toBe("a👍🏽");
  });

  it("keeps code points when the first grapheme alone exceeds the limit", () => {
    expect(graphemePrefix("👨‍👩‍👧‍👦x", 4)).toBe("👨‍");
    expect(graphemePrefixByCodePoints("👨‍👩‍👧‍👦x", 1)).toBe("👨");
    expect(graphemePrefixByCodePoints("ab👍🏽", 4)).toBe("ab👍🏽");
  });
});
