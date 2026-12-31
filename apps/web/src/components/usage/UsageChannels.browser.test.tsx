import { expect, it } from "vite-plus/test";
import { EMPTY_CHANNEL_FAILURES as noFailures, UsageDay } from "@t3tools/contracts";
import { channelSeries } from "./channelSeries";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { LANGUAGE_STORAGE_KEY, setLanguagePreference } from "../../i18n";
import { parseLanguagePreference } from "../../i18n/language";
import { UsageChannels } from "./UsageChannels";
import type { ChannelRow } from "./usageChannelMetrics";
import "../../index.css";

function englishLanguage() {
  const previous = localStorage.getItem(LANGUAGE_STORAGE_KEY);
  setLanguagePreference("en");
  return {
    [Symbol.dispose]() {
      setLanguagePreference(parseLanguagePreference(previous));
      if (previous === null) localStorage.removeItem(LANGUAGE_STORAGE_KEY);
    },
  };
}

function channel(index: number, overrides: Partial<ChannelRow["channel"]> = {}): ChannelRow {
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
      ...overrides,
    },
  };
}

async function viewport(width: number) {
  await page.viewport(width, 844);
  return { [Symbol.asyncDispose]: () => page.viewport(414, 896) };
}

function reasonCounts(scope: Element) {
  const labels = scope.querySelector("dl")!.querySelectorAll("dt");
  return Object.fromEntries(
    Array.from(labels, (label) => [
      label.textContent,
      Number(label.nextElementSibling?.textContent),
    ]),
  );
}

it.each([390, 1200])(
  "filters by instance while showing its configured name at %i px",
  async (width) => {
    using _language = englishLanguage();
    await using _viewport = await viewport(width);
    const local = { ...channel(2), instanceName: "Codex" };
    await using _screen = await render(
      <UsageChannels rows={[channel(1), local]} metric="tokens" multipleEnvironments={false} />,
    );
    expect(document.body.textContent).not.toContain("codex_2");
    await page.getByRole("button", { name: "Codex", exact: true }).click();
    expect(document.querySelectorAll("tbody")).toHaveLength(1);
    await page.getByRole("button", { name: /Pool 2 · Codex/ }).click();
    expect(document.querySelector("tbody")?.textContent).toContain("Codex / shared / id-2");
    await page.getByRole("searchbox").fill("codex_2");
    expect(document.querySelectorAll("tbody")).toHaveLength(1);
  },
);

it("keeps post-completion interruptions out of strict successes without implying upstream errors", async () => {
  using _language = englishLanguage();
  await using _viewport = await viewport(390);
  const row = channel(1, {
    attempts: 24,
    successes: 5,
    failures: { ...noFailures, incomplete: 7, interrupted: 6, interruptedAfterCompletion: 6 },
  });
  await using _screen = await render(
    <UsageChannels rows={[row]} metric="tokens" multipleEnvironments={false} />,
  );
  await page.getByRole("button", { name: "Success below 95%" }).click();
  const body = document.querySelector("tbody")!;
  expect(body.textContent).toContain("20.8%");
  expect(body.textContent).toContain("5 / 24");
  expect(body.textContent).toContain("Upstream errors: 0");
  await page.getByRole("button", { name: /Pool 1/ }).click();
  expect(reasonCounts(body)).toEqual({
    "Incomplete responses": 7,
    "Downstream interruptions": 6,
    "Interrupted after response completed": 6,
  });
});

it("shows the entire gap in legacy counts as unknown, not as upstream errors", async () => {
  using _language = englishLanguage();
  await using _screen = await render(
    <UsageChannels rows={[channel(1)]} metric="tokens" multipleEnvironments={false} />,
  );
  await page.getByRole("button", { name: /Pool 1/ }).click();
  const body = document.querySelector("tbody")!;
  expect(body.textContent).not.toContain("Upstream errors");
  expect(reasonCounts(body)).toEqual({ "Unknown reason": 2 });
});

it("sums disjoint reasons by channel and by model while keeping route details separate", async () => {
  using _language = englishLanguage();
  await using _viewport = await viewport(1200);
  const rows = [
    channel(1, {
      model: "budget",
      attempts: 6,
      successes: 1,
      failures: { ...noFailures, outputLimit: 3, incomplete: 2 },
    }),
    channel(1, {
      model: "fallback",
      attempts: 5,
      successes: 1,
      failures: { ...noFailures, outputLimit: 1, cancelled: 3 },
    }),
    channel(1),
    channel(2, {
      attempts: 5,
      successes: 1,
      failures: { ...noFailures, upstreamError: 1, gatewayError: 2, incomplete: 1 },
    }),
  ];
  await using _screen = await render(
    <UsageChannels rows={rows} metric="tokens" multipleEnvironments={false} />,
  );
  await page.getByRole("button", { name: /Pool 1/ }).click();
  const grouped = {
    "Output limit reached": 4,
    "Incomplete responses": 2,
    Cancelled: 3,
    "Unknown reason": 2,
  };
  expect(reasonCounts(document.querySelector("tbody")!)).toEqual(grouped);
  await page.getByText("alias → budget", { exact: true }).click();
  expect(reasonCounts(document.querySelector("details[open]")!)).toEqual({
    "Output limit reached": 3,
    "Incomplete responses": 2,
  });
  await page.getByRole("button", { name: "By model" }).click();
  await page.getByRole("button", { name: /alias · 4 routes/ }).click();
  const body = document.querySelector("tbody")!;
  expect(body.textContent).toContain("Upstream errors: 1");
  expect(reasonCounts(body)).toEqual({
    ...grouped,
    "Upstream errors": 1,
    "Incomplete responses": 3,
    "Gateway errors": 2,
  });
});

it("compares the top five channels and keeps filtered group totals independent of the chart", async () => {
  using _language = englishLanguage();
  await using _viewport = await viewport(1200);
  const day = UsageDay.make("2026-12-26");
  const rows = Array.from({ length: 7 }, (_, i) => {
    const row = channel(i);
    const timeline = [{ ...row.channel, period: day, firstOutputMs: i * 100, outputs: 1 }];
    return { ...row, channel: { ...row.channel, timeline } };
  });
  expect(channelSeries(rows, [day, "2026-12-27"], "success")).toEqual([13 / 15, null]);
  expect(channelSeries(rows, [day], "first")).toEqual([300]);
  await using _screen = await render(
    <UsageChannels
      rows={rows}
      metric="tokens"
      multipleEnvironments={false}
      window={{ sinceDay: day, untilDay: UsageDay.make("2026-12-27"), timeZone: "UTC" }}
    />,
  );
  const legend = () =>
    Array.from(document.querySelectorAll("figcaption li"), (li) => li.textContent);
  expect(legend()).toHaveLength(6);
  expect(legend().at(-1)).toBe("Other2");
  await page.getByText("Top 5 by tokens + other").click();
  await page.getByRole("checkbox", { name: /Pool 6/ }).click();
  expect(legend()).toHaveLength(1);
  expect(legend()[0]).toContain("Pool 6");
  await page.getByRole("button", { name: "By model" }).click();
  expect(document.querySelectorAll("tbody")).toHaveLength(1);
  expect(document.querySelector("tfoot")?.textContent).toContain("13 / 15");
  await page.getByRole("button", { name: /alias · 7 routes/ }).click();
  expect(document.querySelectorAll("tbody details")).toHaveLength(7);
  await page.getByRole("button", { name: "Success below 95%" }).click();
  expect(document.querySelector("tfoot")?.textContent).toContain("7 / 9");
  expect(legend()[0]).toContain("Pool 1");
});

it("sorts all matches before paging, scopes totals to the filter and recovers from empty search", async () => {
  using _language = englishLanguage();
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
  using _language = englishLanguage();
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
