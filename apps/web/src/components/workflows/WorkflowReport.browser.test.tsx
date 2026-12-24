import { describe, expect, it, vi } from "vite-plus/test";
import { page as browserPage } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { WorkflowReport } from "./WorkflowReport";

const recommendations = [
  {
    title: "Adopt caching",
    recommendation: "adopt",
    priority: "high",
    rationale: "Cuts latency",
    files: ["src/cache.ts"],
  },
  {
    title: "Drop legacy",
    recommendation: "skip",
    priority: "low",
    rationale: "No callers",
    files: [],
  },
  {
    title: "Add tests",
    recommendation: "adopt",
    priority: "high",
  },
];

async function viewport(width: number, height: number) {
  const previousWidth = window.innerWidth;
  const previousHeight = window.innerHeight;
  await browserPage.viewport(width, height);
  return {
    [Symbol.asyncDispose]: () => browserPage.viewport(previousWidth, previousHeight),
  };
}

describe("WorkflowReport", () => {
  it("renders Markdown reports with raw HTML disabled", async () => {
    const report = "<img src=x onerror=alert(1)>\n\n# Review\n\n**All good**";
    await using screen = await render(<WorkflowReport result={{ report, verdict: "approve" }} />, {
      router: false,
    });

    const markdown = screen.container.querySelector(".chat-markdown");
    expect(markdown).not.toBeNull();
    expect(markdown?.querySelector("img, script")).toBeNull();
    expect(markdown?.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(markdown?.querySelector("strong")?.textContent).toBe("All good");
    await expect
      .element(screen.getByRole("heading", { name: "Review" }))
      .toHaveAttribute("aria-level", "2");
    expect(screen.getByText("Verdict").query()).not.toBeNull();
    expect(screen.getByText("approve").query()).not.toBeNull();
  });

  it("expands nested facts, reveals long values, and renders safe code links", async () => {
    const long = Array.from({ length: 70 }, (_, index) => `token${index}`).join(" ");
    await using screen = await render(
      <WorkflowReport
        result={{
          nested: { attempt: 2, verdict: "needs work" },
          url: "https://example.com/review?pr=7,",
          source: "src/workflows/report.ts:42",
          detail: long,
        }}
      />,
      { router: false },
    );

    const nested = screen.getByRole("button", { name: "2 fields" });
    await expect.element(nested).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("Attempt").query()).toBeNull();
    await nested.click();
    await expect.element(nested).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Attempt").query()).not.toBeNull();
    expect(screen.getByText("needs work").query()).not.toBeNull();

    const link = screen.getByRole("link", {
      name: /https:\/\/example\.com\/review\?pr=7/,
    });
    const anchor = link.query();
    expect(anchor?.getAttribute("href")).toBe("https://example.com/review?pr=7");
    expect(anchor?.getAttribute("target")).toBe("_blank");
    expect(anchor?.getAttribute("rel")).toContain("noreferrer");

    const source = screen.getByText("src/workflows/report.ts:42").query();
    expect(source?.closest("code")).not.toBeNull();

    expect(screen.container.textContent).not.toContain(long);
    const showFull = screen.getByRole("button", { name: "Show full value" });
    await expect.element(showFull).toHaveAttribute("aria-expanded", "false");
    await showFull.click();
    await expect
      .element(screen.getByRole("button", { name: "Show less" }))
      .toHaveAttribute("aria-expanded", "true");
    expect(screen.container.textContent).toContain(long);
  });

  it("filters recommendation tables, expands clickable rows, and copies JSON", async () => {
    await using _ = await viewport(1280, 800);
    const result = {
      summary: "Review done.",
      verdict: "fix-first",
      recommendations,
    };
    await using screen = await render(<WorkflowReport result={result} />, { router: false });

    await expect.element(screen.getByRole("region", { name: "Recommendations" })).toBeVisible();
    expect(screen.getByRole("table", { name: "Recommendations" }).query()).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Show details for Adopt caching" }).query(),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Show details for Drop legacy" }).query(),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Show details for Add tests" }).query(),
    ).not.toBeNull();

    const recommendationGroup = screen.getByRole("group", {
      name: "Filter by Recommendation",
    });
    await recommendationGroup.getByRole("button", { name: /adopt/ }).click();
    await expect.element(screen.getByRole("status")).toHaveTextContent("Showing 2 of 3");
    expect(screen.getByRole("button", { name: "Show details for Drop legacy" }).query()).toBeNull();

    const priorityGroup = screen.getByRole("group", { name: "Filter by Priority" });
    await priorityGroup.getByRole("button", { name: /low/ }).click();
    await expect.element(screen.getByRole("status")).toHaveTextContent("Showing 0 of 3");
    expect(screen.getByText("No rows match these filters.").query()).not.toBeNull();

    await screen.getByRole("button", { name: "Clear filters" }).click();
    expect(
      screen.getByRole("button", { name: "Show details for Drop legacy" }).query(),
    ).not.toBeNull();
    expect(screen.getByRole("status").query()).toBeNull();

    await screen.getByText("Cuts latency").click();
    await expect.element(screen.getByText("Row details")).toBeVisible();
    expect(screen.getByText("src/cache.ts").query()).not.toBeNull();

    await screen.getByRole("button", { name: "Hide details for Adopt caching" }).click();
    await expect.element(screen.getByText("Row details")).not.toBeInTheDocument();

    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await screen.getByRole("button", { name: "Copy JSON" }).click();
    await expect.element(screen.getByRole("button", { name: "Copied JSON" })).toBeVisible();
    expect(write).toHaveBeenCalledWith(JSON.stringify(result, null, 2));
  });

  it("keeps compact chat reports limited to a few rows until expanded", async () => {
    const rows = Array.from({ length: 8 }, (_, index) => ({
      title: `Item ${index + 1}`,
      verdict: index % 2 === 0 ? "approve" : "reject",
    }));
    await using screen = await render(
      <WorkflowReport
        result={{
          summary: "# Compact report\n\n<img src=x onerror=alert(1)>",
          recommendations: rows,
        }}
        compact
      />,
      { router: false },
    );

    const markdown = screen.container.querySelector(".chat-markdown");
    expect(markdown?.querySelector("img, script")).toBeNull();
    expect(markdown?.textContent).toContain("<img src=x onerror=alert(1)>");
    await expect
      .element(screen.getByRole("heading", { name: "Compact report" }))
      .toHaveAttribute("aria-level", "3");
    expect(screen.getByRole("button", { name: "Show details for Item 1" }).query()).not.toBeNull();
    expect(screen.getByRole("button", { name: "Show details for Item 5" }).query()).not.toBeNull();
    expect(screen.getByRole("button", { name: "Show details for Item 6" }).query()).toBeNull();

    await screen.getByRole("button", { name: "Show all 8 rows" }).click();
    expect(screen.getByRole("button", { name: "Show details for Item 8" }).query()).not.toBeNull();
    expect(screen.getByRole("button", { name: "Show fewer" }).query()).not.toBeNull();

    await screen.getByRole("button", { name: "Show fewer" }).click();
    expect(screen.getByRole("button", { name: "Show details for Item 6" }).query()).toBeNull();
  });

  it("stacks table rows cleanly on a phone screen", async () => {
    await using _ = await viewport(390, 800);
    await using screen = await render(<WorkflowReport result={{ recommendations }} />, {
      router: false,
    });

    await expect.element(screen.getByRole("heading", { name: "Recommendations" })).toBeVisible();
    const row = screen.getByRole("button", { name: "Show details for Adopt caching" });
    await expect.element(row).toBeVisible();
    await row.click();
    await expect.element(screen.getByText("Row details")).toBeVisible();

    const recommendationGroup = screen.getByRole("group", {
      name: "Filter by Recommendation",
    });
    await recommendationGroup.getByRole("button", { name: /adopt/ }).click();
    await expect.element(screen.getByRole("status")).toHaveTextContent("Showing 2 of 3");
  });
});
