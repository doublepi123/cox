import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  UsageLimitSourceId,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts";
import { CHATGPT_USAGE_URL, CURSOR_USAGE_URL } from "@t3tools/shared/usageLimits";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import {
  deriveProviderInstanceEntries,
  resolveProviderInstanceInitials,
  sortProviderInstanceEntries,
} from "~/providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { UsageLimitsPooled, uniqueLimitAccountNames } from "./UsageLimitsPooled";

const checkedAt = "2026-10-25T16:00:00.000Z";

it("keeps plugin quota warnings tied to remaining capacity when switching to used", async () => {
  const source: UsageLimitSourceSnapshot = {
    id: UsageLimitSourceId.make("model-service:team"),
    kind: "http",
    label: "Team service",
    checkedAt,
    accounts: [],
    quotaAccounts: [
      {
        id: "team",
        label: "Team",
        windows: [
          {
            id: "a",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 80,
            resetsAt: "2026-10-26T12:31:00.000Z",
            status: "Active",
            badge: "Priority",
            detail: "60 QPM",
          },
          { id: "b", kind: "monthly", label: "Monthly", usedPercent: 90 },
        ],
      },
    ],
  };
  const presentations = new Map([
    [
      EnvironmentId.make("desk"),
      {
        entry: { target: { label: "Desk" } },
        serverConfig: { providers: [], usageLimitSources: [source] },
      },
    ],
  ]);
  const view = () => (
    <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />
  );
  await using screen = await render(view());
  const weekly = screen.getByRole("progressbar", { name: "Weekly" });
  const monthly = screen.getByRole("progressbar", { name: "Monthly" });
  await expect.element(weekly).toHaveAttribute("aria-valuenow", "20");
  await expect.element(monthly).toHaveAttribute("aria-valuenow", "10");
  expect(weekly.element().firstElementChild).toHaveClass("bg-warning");
  expect(monthly.element().firstElementChild).toHaveClass("bg-error");
  for (const text of ["Active", "Priority", "60 QPM", "resets in 20h 31m"]) {
    await expect.element(screen.getByText(text)).toBeVisible();
  }
  using _settings = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, usageLimitsShowUsed: true });
  await screen.rerender(view());
  await expect.element(weekly).toHaveAttribute("aria-valuetext", "80% used");
  await expect.element(monthly).toHaveAttribute("aria-valuenow", "90");
  expect(weekly.element().firstElementChild).toHaveClass("bg-warning");
  expect(monthly.element().firstElementChild).toHaveClass("bg-error");
});

function managedChatGpt(instanceId: string, displayName: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("codex"),
    displayName,
    enabled: true,
    installed: true,
    version: "0.164.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [],
      unavailable: { reason: "unsupported", message: "Track usage in ChatGPT." },
      externalUsage: { label: "ChatGPT usage", url: CHATGPT_USAGE_URL },
    },
  };
}

describe("pooled usage account names", () => {
  it("keeps duplicate names distinct without colliding with an existing numbered name", () => {
    const driver = ProviderDriverKind.make("codex");
    expect(
      uniqueLimitAccountNames([
        { key: "one", displayName: "Work", email: undefined, driver },
        { key: "two", displayName: "Work", email: undefined, driver },
        { key: "three", displayName: "Work2", email: undefined, driver },
      ]),
    ).toEqual(
      new Map([
        ["one", "Work"],
        ["two", "Work3"],
        ["three", "Work2"],
      ]),
    );
  });
});

describe("UsageLimitsPooled ChatGPT usage card", () => {
  it("names the managed connections it covers", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              managedChatGpt("chatgpt_work", "ChatGPT Work"),
              managedChatGpt("chatgpt_personal", "ChatGPT Personal"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect
      .element(screen.getByText("ChatGPT Work on Desk, ChatGPT Personal on Desk"))
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          "Cox cannot show limits for ChatGPT connections. View your usage in ChatGPT, or use a Codex CLI subscription login to see limits here.",
        ),
      )
      .toBeVisible();
    await expect.element(screen.getByText("Track usage in ChatGPT.")).toBeVisible();
    await expect.element(screen.getByText("Remaining allowance unavailable")).toBeVisible();
  });

  it("shows why Cursor remaining allowance is unavailable instead of inventing a percentage", async () => {
    const cursor: ServerProvider = {
      ...managedChatGpt("cursor", "Cursor Personal"),
      driver: ProviderDriverKind.make("cursor"),
      usageLimits: {
        checkedAt,
        windows: [],
        unavailable: {
          reason: "unsupported",
          message:
            "This Cursor connection does not provide a dashboard token. Open Cursor usage with the account connected to this instance.",
        },
        externalUsage: { label: "Cursor usage", url: CURSOR_USAGE_URL },
      },
    };
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: { providers: [cursor] },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect.element(screen.getByText("Cursor usage")).toBeVisible();
    await expect.element(screen.getByText("Cursor Personal on Desk")).toBeVisible();
    await expect.element(screen.getByText("Remaining allowance unavailable")).toBeVisible();
    await expect.element(screen.getByText(cursor.usageLimits!.unavailable!.message!)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Manage usage" })).toBeVisible();
    await expect.element(screen.getByText("100%", { exact: true })).not.toBeInTheDocument();
  });

  it("displays reported Cursor allowance as remaining percentage", async () => {
    const cursor: ServerProvider = {
      ...managedChatGpt("cursor", "Cursor Personal"),
      driver: ProviderDriverKind.make("cursor"),
      auth: { status: "authenticated", email: "cursor@example.test" },
      usageLimits: {
        checkedAt,
        windows: [{ id: "totalPercentUsed", kind: "monthly", label: "Overall", usedPercent: 42 }],
      },
    };
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: { providers: [cursor] },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect.element(screen.getByText("58%", { exact: true }).first()).toBeVisible();
    using _settings = {
      [Symbol.dispose]() {
        __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
      },
    };
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, usageLimitsShowUsed: true });
    await screen.rerender(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );
    await expect.element(screen.getByText("42%", { exact: true }).first()).toBeVisible();
    await expect
      .element(screen.getByText("Remaining allowance unavailable"))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Manage usage" }))
      .not.toBeInTheDocument();
  });
});

describe("UsageLimitsPooled account popover badges", () => {
  const now = Date.parse("2026-01-01T00:00:00.000Z");
  function claude(instanceId: string, usedPercent: number, resetsAt: string): ServerProvider {
    return {
      instanceId: ProviderInstanceId.make(instanceId),
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", email: `${instanceId}@example.com` },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt: "2026-01-01T00:00:00.000Z",
        windows: [
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent,
            resetsAt,
            windowDurationMins: 7 * 24 * 60,
          },
        ],
      },
    };
  }

  it.each([
    ["default account resets first", "2026-01-03T00:00:00.000Z", "2026-01-07T00:00:00.000Z"],
    ["second account resets first", "2026-01-07T00:00:00.000Z", "2026-01-03T00:00:00.000Z"],
  ])("popover badges match the model picker when the %s", async (_, defaultReset, secondReset) => {
    const providers = [
      claude("claudeAgent", 88, defaultReset),
      claude("claudeAgent_2", 0, secondReset),
    ];
    const entries = sortProviderInstanceEntries(deriveProviderInstanceEntries(providers));
    const [defaultBadge, secondBadge] = entries.map((entry) =>
      resolveProviderInstanceInitials(entry, entries),
    );
    expect(defaultBadge).not.toBe(secondBadge);

    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsageLimitsPooled
          now={now}
          presentations={
            new Map([
              [
                EnvironmentId.make("primary"),
                { entry: { target: { label: "Local" } }, serverConfig: { providers } },
              ],
            ])
          }
        />
      </RegistryContext.Provider>,
    );

    const popoverBadge = async (segment: RegExp, left: string) => {
      await screen.getByRole("button", { name: segment }).first().hover();
      // The outgoing segment's panel stays mounted while the shared popover moves.
      const panel = () => page.getByRole("dialog").query()?.querySelector("[data-current]");
      await expect.poll(() => panel()?.textContent).toContain(left);
      return panel()?.querySelector("[aria-hidden]:not(svg)")?.textContent;
    };
    expect({
      default: await popoverBadge(/12% left/, "12%"),
      second: await popoverBadge(/100% left/, "100%"),
    }).toEqual({ default: defaultBadge, second: secondBadge });
  });
});

describe("UsageLimitsPooled account popover", () => {
  it("reads each detail as its own term and value", async () => {
    const provider: ServerProvider = {
      ...managedChatGpt("codex_work", "Codex Work"),
      driver: ProviderDriverKind.make("codex"),
      usageLimits: {
        checkedAt,
        windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 42 }],
      },
    };
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: { providers: [provider] },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await screen
      .getByRole("button", { name: /58% left/ })
      .first()
      .click();
    await expect.element(page.getByRole("term").filter({ hasText: "Left" })).toBeVisible();
    await expect.element(page.getByRole("definition").filter({ hasText: "58%" })).toBeVisible();
  });
});

describe("UsageLimitsPooled next refill", () => {
  it("skips elapsed resets while waiting for refreshed account data", async () => {
    function account(instanceId: string, usedPercent: number, resetsAt: string): ServerProvider {
      return {
        ...managedChatGpt(instanceId, instanceId),
        usageLimits: {
          checkedAt,
          windows: [{ id: "weekly", label: "Weekly", kind: "weekly", usedPercent, resetsAt }],
        },
      };
    }
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              account("Work", 20, "2026-10-25T17:00:00.000Z"),
              account("Personal", 60, "2026-10-25T18:00:00.000Z"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse("2026-10-25T17:30:00Z")} />,
    );
    await expect.element(screen.getByText("↻ +30% in 30m")).toBeVisible();

    await screen.rerender(
      <UsageLimitsPooled presentations={presentations} now={Date.parse("2026-10-25T18:00:00Z")} />,
    );
    await expect.element(screen.getByText(/^↻ \+\d+%$/)).not.toBeInTheDocument();
  });
});
