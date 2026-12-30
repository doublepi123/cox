import { USAGE_CONTRACT_VERSION } from "@t3tools/contracts";
import { mergeUsage } from "@t3tools/shared/usageMerge";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { UsagePage } from "./UsagePage";
import "../../index.css";

const state = vi.hoisted(() => ({ tokens: 0, channels: true }));

vi.mock("../../state/usage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/usage")>()),
  useUsage: (window: unknown) => {
    const empty = mergeUsage([], USAGE_CONTRACT_VERSION);
    const merged =
      state.tokens === 0
        ? empty
        : {
            ...empty,
            totalTokens: state.tokens,
            costUsd: 2,
            cachedInputTokens: 1,
            cacheCreationTokens: 1,
            models: [
              {
                model: "cox/cox-ms-a4702fa57e1e4e8f99b753f940a8e7b1f030461967f78609",
                provider: "claude",
                totalTokens: state.tokens,
                records: 1,
                unpricedRecords: 1,
                unpricedTokens: state.tokens,
                costUsd: 0,
                tokenShare: 1,
                costShare: 0,
                tokens: {
                  uncachedInputTokens: 0,
                  cachedInputTokens: 1,
                  cacheCreationTokens: 1,
                  outputTokens: 0,
                  reasoningTokens: 0,
                },
              },
            ],
            providers: [
              {
                provider: "claude",
                costUsd: 2,
                totalTokens: state.tokens,
                records: 1,
                sessions: 1,
                costShare: 1,
                tokenShare: 1,
              },
            ],
          };
    const environments =
      state.tokens === 0
        ? []
        : [
            {
              environmentId: "local",
              label: "Local",
              accessRequests: [],
              canReadDiagnostics: true,
              error: null,
              summary: {
                contractVersion: USAGE_CONTRACT_VERSION,
                sources: [],
                buckets: [],
                modelChannels: !state.channels
                  ? []
                  : [
                      {
                        instanceId: "agent",
                        provider: "claude",
                        serviceId: "backup",
                        serviceName: "Backup",
                        channelId: "beta-pool",
                        channelName: "Beta pool",
                        model: "same-id",
                        attempts: 2,
                        successes: 1,
                        failovers: 1,
                        successfulFailovers: 1,
                        outputs: 1,
                        firstOutputMs: 32,
                        elapsedMs: 250,
                        totalTokens: 42,
                        reportedAttempts: 1,
                        pricedAttempts: 1,
                        costUsd: 0.25,
                      },
                    ],
              },
            },
          ];
    return {
      merged,
      environments,
      selectedEnvironments: environments,
      shown: state.tokens === 0 ? null : { merged, window, environments },
      isPartial: false,
      refresh: async () => {},
    };
  },
}));

function chineseLanguage() {
  setLanguagePreference("zh");
  return {
    [Symbol.dispose]() {
      setLanguagePreference("system");
    },
  };
}

async function mobileViewport() {
  await page.viewport(390, 844);
  return { [Symbol.asyncDispose]: () => page.viewport(414, 896) };
}

function usageSelection(saved: string | null) {
  const key = "cox:usage-page-preferences:v1";
  const previous = localStorage.getItem(key);
  if (saved === null) localStorage.removeItem(key);
  else localStorage.setItem(key, saved);
  return {
    [Symbol.dispose]() {
      state.tokens = 0;
      state.channels = true;
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    },
  };
}

it("opens channels first and keeps the session chart separate when changed and reopened", async () => {
  using _language = chineseLanguage();
  using _selection = usageSelection(null);
  state.tokens = 123;
  await page.viewport(1280, 850);
  try {
    const usage = (
      <AppAtomRegistryProvider>
        <UsagePage />
      </AppAtomRegistryProvider>
    );
    {
      await using _screen = await render(usage);
      const navigation = page.getByRole("group", { name: "用量视图" });
      expect(navigation.element().querySelectorAll("button")).toHaveLength(3);
      await expect.element(page.getByRole("heading", { name: "模型渠道" })).toBeVisible();
      await expect.element(page.getByRole("button", { name: /令牌.*42/ })).toBeVisible();
      await navigation.getByRole("button", { name: "总览" }).click();
      const cards = page.getByRole("group", { name: "用量指标" });
      await expect.element(cards.getByRole("button", { name: /令牌.*123/ })).toBeVisible();
      await cards.getByRole("button", { name: /费用.*2\.00/ }).click();
      await expect.element(page.getByRole("heading", { name: "每日费用" })).toBeVisible();
    }
    await using _reopened = await render(usage);
    await expect.element(page.getByRole("heading", { name: "每日费用" })).toBeVisible();
    await expect.element(page.getByRole("heading", { name: "模型渠道" })).not.toBeInTheDocument();
  } finally {
    await page.viewport(414, 896);
  }
});

it("falls back to session usage without channels and allows inspecting the empty channel view", async () => {
  using _language = chineseLanguage();
  using _selection = usageSelection('{"metric":"channels","windowDays":1}');
  state.tokens = 123;
  state.channels = false;
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <UsagePage />
    </AppAtomRegistryProvider>,
  );
  await expect.element(page.getByRole("heading", { name: "每小时处理的令牌" })).toBeVisible();
  await page.getByRole("button", { name: "渠道", exact: true }).click();
  await expect.element(page.getByText(/当前范围没有渠道请求/)).toBeVisible();
});

it("keeps the active period and default filters readable beside all three views at 320px", async () => {
  using _selection = usageSelection('{"metric":"cost","windowDays":1}');
  setLanguagePreference("en");
  state.tokens = 123;
  await page.viewport(320, 700);
  try {
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <UsagePage />
      </AppAtomRegistryProvider>,
    );
    const period = page.getByRole("combobox", { name: "Usage period" });
    await expect.element(period).toBeVisible();
    const labels = [
      page.getByText("All environments", { exact: true }).element(),
      page.getByText("All providers", { exact: true }).element(),
      period.element().querySelector("[data-slot=select-value]"),
    ];
    for (const label of labels) {
      if (!label) throw new Error("Missing usage filter");
      expect(label.clientWidth).toBeGreaterThan(0);
      expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth + 1);
    }
    const tabs = page.getByRole("group", { name: "Usage view" }).element().getBoundingClientRect();
    expect(period.element().getBoundingClientRect().right).toBeLessThanOrEqual(tabs.left);
    expect(tabs.right).toBeLessThanOrEqual(window.innerWidth);
  } finally {
    setLanguagePreference("system");
    await page.viewport(414, 896);
  }
});

it("localizes the mobile limits header, filters and empty state", async () => {
  using _language = chineseLanguage();
  using _selection = usageSelection('{"metric":"limits","windowDays":30}');
  await using _viewport = await mobileViewport();
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <UsagePage />
    </AppAtomRegistryProvider>,
  );
  await expect
    .element(page.getByRole("button", { name: "额度" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(page.getByText("所有环境", { exact: true })).toBeVisible();
  await expect.element(page.getByText("所有提供商", { exact: true })).toBeVisible();
  await expect.element(page.getByText("连接环境后即可查看额度。", { exact: true })).toBeVisible();
  await act(() => {
    setLanguagePreference("en");
  });
  await expect
    .element(page.getByRole("button", { name: "Limits" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(page.getByText("All environments", { exact: true })).toBeVisible();
});

it("keeps historical model figures and filters on screen on mobile", async () => {
  using _language = chineseLanguage();
  await using _viewport = await mobileViewport();
  const preferenceKey = "cox:usage-page-preferences:v1";
  const previous = localStorage.getItem(preferenceKey);
  state.tokens = 123;
  localStorage.setItem(preferenceKey, '{"metric":"tokens","windowDays":1}');
  try {
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <UsagePage />
      </AppAtomRegistryProvider>,
    );
    const button = page.getByRole("button", { name: /历史模型 · a4702fa5/ });
    await expect.element(button).toBeVisible();
    const row = button.element().closest("tr")!;
    expect(row.textContent).toContain("123");
    expect(row.textContent).toContain("未定价");
    expect(row.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
    const provider = page.getByText("所有提供商", { exact: true }).element();
    expect(provider.scrollWidth).toBeLessThanOrEqual(provider.clientWidth);
    expect(provider.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    await page.getByText("用量构成", { exact: true }).click();
    await expect.element(page.getByText("缓存读取", { exact: true })).toBeVisible();
    await expect.element(page.getByText("缓存写入", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("heading", { name: "模型渠道" })).not.toBeInTheDocument();
    await page.getByRole("button", { name: "渠道", exact: true }).click();
    await expect
      .element(page.getByRole("button", { name: "渠道", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    expect(JSON.parse(localStorage.getItem(preferenceKey) ?? "{}")).toMatchObject({
      metric: "channels",
      windowDays: 1,
    });
    await expect
      .element(page.getByText("当前数据缺少分时记录，暂时无法显示渠道趋势。"))
      .toBeVisible();
    await expect.element(page.getByRole("heading", { name: "模型渠道" })).toBeVisible();
    const channelSection = page
      .getByRole("heading", { name: "模型渠道" })
      .element()
      .closest("section")!;
    const details = page.getByRole("button", { name: /Beta pool/ });
    await expect.element(details).toHaveAttribute("aria-expanded", "false");
    expect(channelSection.textContent).not.toContain("agent / backup / beta-pool");
    expect(channelSection.textContent).not.toContain("次未定价");
    await details.click();
    await expect.element(details).toHaveAttribute("aria-expanded", "true");
    expect(channelSection.textContent).toContain("Backup · Beta pool · same-id");
    expect(channelSection.textContent).toContain("agent / backup / beta-pool");
    await expect.element(page.getByText("125 ms", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("definition").filter({ hasText: "32 ms" })).toBeVisible();
    await expect.element(page.getByText("1 (100.0%)", { exact: true })).toBeVisible();
    await expect.element(page.getByText("1 (50.0%)", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "总览", exact: true }).click();
    await button.click();
    await expect
      .element(
        page.getByText("cox/cox-ms-a4702fa57e1e4e8f99b753f940a8e7b1f030461967f78609", {
          exact: true,
        }),
      )
      .toBeVisible();
  } finally {
    state.tokens = 0;
    if (previous === null) localStorage.removeItem(preferenceKey);
    else localStorage.setItem(preferenceKey, previous);
  }
});

it("localizes chart summaries live while historical model rows remain on screen", async () => {
  using _language = chineseLanguage();
  const preferenceKey = "cox:usage-page-preferences:v1";
  const previous = localStorage.getItem(preferenceKey);
  state.tokens = 123;
  localStorage.setItem(preferenceKey, '{"metric":"tokens","windowDays":1}');
  try {
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <UsagePage />
      </AppAtomRegistryProvider>,
    );
    await expect
      .element(page.getByText("每小时处理的令牌（按提供商）", { exact: true }))
      .toHaveTextContent("每小时处理的令牌（按提供商）");
    await expect
      .element(page.getByRole("columnheader", { name: "小时", exact: true }))
      .toHaveTextContent("小时");
    const modelButton = page.getByRole("button", { name: /历史模型 · a4702fa5/ });
    await expect.element(modelButton).toBeVisible();
    const modelRow = modelButton.element().closest("tr")!;
    expect(modelRow.textContent).toContain("123");
    expect(modelRow.textContent).toContain("未定价");
    await act(() => setLanguagePreference("en"));
    await expect
      .element(page.getByText("Hourly processed tokens by provider", { exact: true }))
      .toHaveTextContent("Hourly processed tokens by provider");
    await expect
      .element(page.getByRole("columnheader", { name: "Hour", exact: true }))
      .toHaveTextContent("Hour");
    await expect
      .element(page.getByRole("button", { name: /Historical model · a4702fa5/ }))
      .toBeVisible();
    expect(modelRow.isConnected).toBe(true);
    expect(modelRow.textContent).toContain("123");
    expect(modelRow.textContent).toContain("Unpriced");
  } finally {
    state.tokens = 0;
    if (previous === null) localStorage.removeItem(preferenceKey);
    else localStorage.setItem(preferenceKey, previous);
  }
});

it.each([1, 2])("describes the provider cost share with %i tokens", async (tokens) => {
  state.tokens = tokens;
  setLanguagePreference("en");
  const preferenceKey = "cox:usage-page-preferences:v1";
  const previous = localStorage.getItem(preferenceKey);
  localStorage.setItem(preferenceKey, '{"metric":"cost","windowDays":30}');
  try {
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <UsagePage />
      </AppAtomRegistryProvider>,
    );
    await expect
      .element(
        page.getByText(tokens === 1 ? "100.0% of cost · 1 token" : "100.0% of cost · 2 tokens", {
          exact: true,
        }),
      )
      .toBeVisible();
  } finally {
    state.tokens = 0;
    setLanguagePreference("system");
    if (previous === null) localStorage.removeItem(preferenceKey);
    else localStorage.setItem(preferenceKey, previous);
  }
});
