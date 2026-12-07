import { describe, expect, it } from "vite-plus/test";

import { formatCompactDiffCount } from "./DiffStatLabel";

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
