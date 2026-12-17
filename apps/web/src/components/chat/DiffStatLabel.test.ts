import { describe, expect, it } from "vite-plus/test";

import { formatCompactDiffCount, formatDiffTotal } from "./DiffStatLabel";

describe("formatCompactDiffCount", () => {
  const decimal = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

  it("promotes counts when rounding reaches the next suffix", () => {
    expect(formatCompactDiffCount(999_499, decimal)).toBe("999k");
    expect(formatCompactDiffCount(999_500, decimal)).toBe("1m");
    expect(formatCompactDiffCount(999_499_999, decimal)).toBe("999m");
    expect(formatCompactDiffCount(999_500_000, decimal)).toBe("1b");
  });

  it("formats fractional counts with the active locale's decimal separator", () => {
    expect(formatCompactDiffCount(1500, decimal)).toBe("1.5k");
    expect(
      formatCompactDiffCount(1500, new Intl.NumberFormat("de", { maximumFractionDigits: 1 })),
    ).toBe("1,5k");
  });
});

describe("formatDiffTotal", () => {
  it("keeps exact counts below 100,000 and shortens larger ones", () => {
    expect(formatDiffTotal(99_999, "en")).toBe("99,999");
    expect(formatDiffTotal(123_456, "en")).toBe("123k");
    expect(formatDiffTotal(2_345_678, "en")).toBe("2.3m");
    expect(formatDiffTotal(2_345_678, "de")).toBe("2,3m");
  });

  it("formats small compact counts with the locale's digits", () => {
    expect(formatCompactDiffCount(42, new Intl.NumberFormat("ar-EG"))).toBe("٤٢");
  });
});
