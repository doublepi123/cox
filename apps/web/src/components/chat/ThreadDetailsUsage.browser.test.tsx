import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ModelServiceId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerSettings,
  UsageLimitSourceId,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ThreadDetailsUsage } from "./ThreadDetailsUsage";
import { setLanguagePreference } from "~/i18n";

vi.mock("../../hooks/useNowMinute", () => ({ useNowMinute: () => "2026-10-30T12:00" }));

const state = vi.hoisted(() => ({ providers: [] as ReadonlyArray<ServerProvider> }));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => Atom.make(state.providers)) as never,
      settingsValueAtom: () =>
        Atom.make<ServerSettings | null>({
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [ProviderInstanceId.make("gateway")]: {
              driver: ProviderDriverKind.make("codex"),
              modelService: {
                sources: [{ serviceId: ModelServiceId.make("team"), modelIds: [] }],
                modelIds: [],
              },
            },
          },
        }),
    },
  };
});

const environmentId = EnvironmentId.make("usage-description");
const checkedAt = "2026-10-30T12:00:00.000Z";

function renderUsage(
  usageLimits: ServerProviderUsageLimits,
  driver = "claudeAgent",
  sources: UsageLimitSourceSnapshots = [],
) {
  const instanceId = ProviderInstanceId.make(driver);
  const provider: ServerProvider = {
    instanceId,
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
  state.providers = [provider];
  return render(
    <ThreadDetailsUsage
      environmentId={environmentId}
      providerInstanceId={instanceId}
      model={null}
      cwd={null}
      sources={sources}
    />,
  );
}

it("names the reset time and pace in the row name for browse mode", async () => {
  await using screen = await renderUsage({
    checkedAt,
    windows: [
      {
        id: "session",
        kind: "session",
        label: "Session",
        usedPercent: 80,
        windowDurationMins: 300,
        resetsAt: "2026-10-30T14:00:00.000Z",
      },
    ],
  });
  const row = screen.getByLabelText(/^Session: 20% left\. .*Resets in .*Ahead of pace/);
  await expect.element(row).toBeVisible();
  await expect.element(row).not.toHaveAttribute("aria-describedby");
});

it("renders the selected OMO instance’s weekly subscription limit", async () => {
  await using screen = await renderUsage(
    {
      checkedAt,
      windows: [{ id: "codex:primary", kind: "weekly", label: "7d", usedPercent: 99 }],
    },
    "omo",
  );
  await expect.element(screen.getByLabelText("7d: 1% left", { exact: true })).toBeVisible();
});

it("localizes a rate-limited usage check in the row description", async () => {
  setLanguagePreference("zh");
  using _locale = { [Symbol.dispose]: () => setLanguagePreference("system") };
  await using screen = await renderUsage({
    checkedAt,
    windows: [],
    unavailable: {
      reason: "probeFailed",
      message:
        "The provider is rate-limiting usage checks for this account. Cox retries on the next refresh.",
    },
  });
  await expect
    .element(screen.getByLabelText(/提供商限制了此账号的用量查询。Cox 将在下次刷新时重试。/))
    .toBeVisible();
});

it("exposes the reason a usage snapshot is unavailable", async () => {
  await using screen = await renderUsage({
    checkedAt,
    windows: [],
    unavailable: { reason: "probeFailed" },
  });
  await expect
    .element(screen.getByLabelText(/^Limits: Unavailable\. .*(failed|could not)/i))
    .toBeVisible();
});

it("shows a bound plugin quota instead of the gateway's missing subscription", async () => {
  await using screen = await renderUsage(
    { checkedAt, windows: [], unavailable: { reason: "unsupported" } },
    "gateway",
    [
      {
        id: UsageLimitSourceId.make("model-service:team#1"),
        modelServiceId: ModelServiceId.make("team"),
        kind: "http",
        label: "Team service",
        checkedAt,
        accounts: [],
        quotaAccounts: [
          {
            id: "pool",
            label: "Shared",
            windows: [
              { id: "week", kind: "weekly", label: "Weekly", usedPercent: 80, detail: "60 QPM" },
            ],
          },
        ],
      },
    ],
  );
  await expect.element(screen.getByLabelText(/Weekly: 20% left.*Shared.*60 QPM/)).toBeVisible();
  await expect.element(screen.getByText("Unavailable")).not.toBeInTheDocument();
});
