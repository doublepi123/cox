import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { UsageChannels } from "./UsageChannels";
import type { ChannelRow } from "./usageChannelMetrics";
import "../../index.css";

function channel(index: number): ChannelRow {
  return {
    environment: { environmentId: "local", label: "Local" },
    channel: {
      serviceId: "shared",
      serviceName: "Shared",
      channelName: `Pool ${index}`,
      channelId: `id-${index}`,
      instanceId: index % 2 ? "omo" : "codex_2",
      model: `model-${index}`,
      logicalModelId: "alias",
      attempts: index === 1 ? 9 : 1,
      successes: index === 1 ? 7 : 1,
      failovers: 0,
      elapsedMs: 1000,
      reportedAttempts: 1,
      pricedAttempts: 1,
      totalTokens: 100 - index,
      costUsd: index,
    },
  };
}

async function viewport(width: number) {
  await page.viewport(width, 844);
  return { [Symbol.asyncDispose]: () => page.viewport(414, 896) };
}

it("sorts all matches before paging, scopes totals to the filter and recovers from empty search", async () => {
  await using _viewport = await viewport(1200);
  await using _screen = await render(
    <UsageChannels
      rows={Array.from({ length: 53 }, (_, i) => channel(i))}
      metric="cost"
      multipleEnvironments={false}
    />,
  );
  const names = () => Array.from(document.querySelectorAll("tbody th"), (cell) => cell.textContent);
  const total = () => document.querySelector("tfoot")?.textContent;
  expect(names()).toHaveLength(12);
  expect(names()[0]).toContain("Pool 52");
  expect(total()).toContain("59 / 61");
  const next = page.getByRole("button", { name: "Next page" });
  await next.last().click();
  expect(names()[0]).toContain("Pool 40");
  expect(total()).toContain("59 / 61");
  await next.first().click();
  expect(names()[0]).toContain("Pool 28");
  await page.getByRole("button", { name: "Success rate" }).click();
  expect(names()[0]).toContain("Pool 1");
  await page.getByRole("button", { name: "omo", exact: true }).click();
  expect(total()).toContain("32 / 34");
  const search = page.getByRole("searchbox");
  await search.fill("ALIAS model-51");
  expect(names()).toHaveLength(1);
  expect(names()[0]).toContain("Pool 51");
  await search.fill("model-52");
  await expect.element(page.getByText("No matching channels")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  expect(total()).toContain("59 / 61");
  await page.getByRole("button", { name: "Success rate" }).click();
  expect(names()[0]).toContain("Pool 0");
});

it("keeps unknown values last even in ascending order and distinguishes zero from missing", async () => {
  await using _viewport = await viewport(390);
  const base = channel(1);
  const missing = {
    ...base,
    channel: {
      ...base.channel,
      attempts: 0,
      successes: 0,
      reportedAttempts: 0,
      pricedAttempts: 0,
      costUsd: 0,
      totalTokens: 0,
    },
  };
  await using _screen = await render(
    <UsageChannels
      rows={[missing, channel(0), channel(2)]}
      metric="cost"
      multipleEnvironments={false}
    />,
  );
  await page.getByRole("combobox", { name: "Sort channels" }).selectOptions("Cost ↑");
  const rows = document.querySelectorAll("tbody");
  expect(rows[0]?.textContent).toContain("$0.00");
  expect(rows[2]?.textContent).toContain("Pool 1");
  expect(rows[2]?.textContent).not.toMatch(/NaN|Infinity|0%|\$0.00/);
});
