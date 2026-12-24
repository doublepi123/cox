import { describe, expect, it } from "vite-plus/test";

import { graphemeCutIndex, truncate } from "./String.ts";

describe("truncate", () => {
  it("cuts by Unicode code point so emoji stay whole", () => {
    expect(truncate("👍👍👍", 5)).toBe("👍👍👍");
    expect(truncate("👍👍👍👍", 3)).toBe("👍👍👍...");
  });

  it("trims before measuring", () => {
    expect(truncate("  hello  ", 5)).toBe("hello");
  });

  it("drops whitespace at the cut before the ellipsis", () => {
    expect(truncate("hello world", 6)).toBe("hello...");
  });

  it("moves the cut back so combining marks stay with their base", () => {
    expect(truncate("cafe\u0301!", 4)).toBe("caf...");
    expect(truncate("नमस्ते", 3)).toBe("नम...");
    expect(truncate("บ้านที่", 6)).toBe("บ้าน...");
    expect(truncate("\u26A0\uFE0F\u26A0\uFE0F", 3)).toBe("\u26A0\uFE0F...");
  });

  it("moves the cut back so flag emoji stay whole", () => {
    expect(truncate("Trip 🇯🇵🇰🇷 plans", 6)).toBe("Trip...");
    expect(truncate("Trip 🇯🇵🇰🇷 plans", 7)).toBe("Trip 🇯🇵...");
  });

  it("moves the cut back so Indic conjuncts stay whole", () => {
    expect(truncate("नमस्ते", 4)).toBe("नम...");
    expect(truncate("Go क्ष्मा notes", 7)).toBe("Go...");
    expect(truncate("Go ক্ষমা notes", 5)).toBe("Go...");
    expect(truncate("Go क्षमा notes", 6)).toBe("Go क्ष...");
    expect(truncate("Go क्\u200dष notes", 5)).toBe("Go...");
    expect(truncate("Go क्\u200dष notes", 6)).toBe("Go...");
    expect(truncate("Go क्\u200cष notes", 6)).toBe("Go क्\u200c...");
  });

  it("keeps Unicode 17 conjuncts whole at the title cutoff", () => {
    const prefix = "a".repeat(47);
    for (const conjunct of ["ក្ក", "က္က", "ᩈ᩠ᩈ", "ᬓ᭄ᬓ", "ꦏ꧀ꦏ", "𑼒𑽂𑼒"]) {
      expect(truncate(`${prefix} ${conjunct} additional text`), conjunct).toBe(`${prefix}...`);
      expect(truncate(`${prefix.slice(1)} ${conjunct} additional text`)).toBe(
        `${prefix.slice(1)} ${conjunct}...`,
      );
    }
  });

  it("keeps conjoining Hangul syllables whole at the title cutoff", () => {
    expect(truncate(`${"a".repeat(48)} ᄒᆞᆫ글 follows`)).toBe(`${"a".repeat(48)}...`);
  });

  it("keeps Thai and Lao AM vowels with their consonant", () => {
    expect(truncate("Go \u0e01\u0e33 notes", 4)).toBe("Go...");
    expect(truncate("Go \u0e81\u0eb3 notes", 4)).toBe("Go...");
    expect(truncate("Go \u0e01\u0e33 notes", 5)).toBe("Go \u0e01\u0e33...");
  });

  it("moves the cut back so flag emoji stay whole", () => {
    expect(truncate("Trip 🇯🇵🇰🇷 plans", 6)).toBe("Trip...");
    expect(truncate("Trip 🇯🇵🇰🇷 plans", 7)).toBe("Trip 🇯🇵...");
  });

  it("moves the cut back so prepend signs stay with their following character", () => {
    expect(truncate(`${"a".repeat(49)}\u0600\u0661 notes`, 50)).toBe(`${"a".repeat(49)}...`);
    expect(truncate(`${"a".repeat(48)}\u0600 notes`, 50)).toBe(`${"a".repeat(48)}...`);
    expect(truncate(`${"a".repeat(48)}\u0600\u0601\u0661 notes`, 50)).toBe(`${"a".repeat(48)}...`);
    expect(truncate(`${"a".repeat(49)}\u0600\nnotes`, 50)).toBe(`${"a".repeat(49)}\u0600...`);
  });
});

describe("graphemeCutIndex", () => {
  it("keeps CRLF together and breaks before or after other controls", () => {
    expect(graphemeCutIndex(["a", "\r", "\n", "b"], 2)).toBe(1);
    expect(graphemeCutIndex(["a", "\n", "\u0301"], 2)).toBe(2);
    expect(graphemeCutIndex(["a", "\n", "b"], 1)).toBe(1);
  });

  it("keeps a prepend character with the character after it", () => {
    expect(graphemeCutIndex(["a", "\u0600", "b"], 2)).toBe(1);
    expect(graphemeCutIndex(["a", "\u0600"], 2)).toBe(2);
  });

  it("keeps Sinhala conjuncts and NFKC Thai/Lao am whole", () => {
    expect(graphemeCutIndex(["ක", "\u0DCA", "\u200D", "ර"], 3)).toBe(0);
    expect(graphemeCutIndex(["ก", "\u0E4D", "\u0E32"], 2)).toBe(0);
    expect(graphemeCutIndex(["ກ", "\u0ECD", "\u0EB2"], 2)).toBe(0);
  });
});
