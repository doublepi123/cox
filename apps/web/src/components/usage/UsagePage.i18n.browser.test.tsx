import { USAGE_CONTRACT_VERSION } from "@t3tools/contracts";
import { mergeUsage } from "@t3tools/shared/usageMerge";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { UsagePage } from "./UsagePage";
import "../../index.css";

const state = vi.hoisted(() => ({ tokens: 0 }));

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
              summary: null,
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

it("localizes the mobile limits header, filters and empty state", async () => {
  using _language = chineseLanguage();
  await using _viewport = await mobileViewport();
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <UsagePage />
    </AppAtomRegistryProvider>,
  );
  await expect.element(page.getByRole("combobox", { name: "用量指标" })).toHaveTextContent("额度");
  await expect.element(page.getByText("所有环境", { exact: true })).toBeVisible();
  await expect.element(page.getByText("所有提供商", { exact: true })).toBeVisible();
  await expect.element(page.getByText("连接环境后即可查看额度。", { exact: true })).toBeVisible();
  await act(() => {
    setLanguagePreference("en");
  });
  await expect
    .element(page.getByRole("combobox", { name: "Usage metric" }))
    .toHaveTextContent("Limits");
  await expect.element(page.getByText("All environments", { exact: true })).toBeVisible();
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
