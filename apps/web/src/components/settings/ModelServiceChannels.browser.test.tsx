import { secondTick } from "@t3tools/client-runtime/clock";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, fakeTimers, render } from "../../../test/render";
import "~/index.css";
import {
  ModelServiceChannels,
  type ModelServiceChannelsProps,
  type ModelServiceChannelsValue,
  type ModelServicePluginChannel,
} from "./ModelServiceChannels";
import {
  createModelServiceChannelId,
  MODEL_SERVICE_CHANNEL_MASK,
} from "./ModelServiceChannels.logic";

const NOW = Date.parse("2026-12-26T12:00:00.000Z");
const model = (id: string, name = id) => ({ id, name, capabilities: null });
const pluginChannels: readonly ModelServicePluginChannel[] = [
  {
    id: "fast",
    name: "Fast account",
    group: "Production",
    models: [model("vendor/fast", "Fast model"), model("vendor/mini", "Mini model")],
    defaultPriority: 10,
    quota: {
      usedPercent: 42,
      resetsAt: "2026-12-26T14:00:00.000Z",
      updatedAt: "2026-12-26T11:55:00.000Z",
      detail: "42 requests used",
    },
  },
  {
    id: "cooling",
    name: "Cooling account",
    group: "Production",
    models: [model("vendor/cooling")],
    defaultPriority: 20,
    cooldownUntil: NOW + 90 * 60_000,
  },
  {
    id: "exhausted",
    name: "Exhausted account",
    group: "Backup",
    models: [model("vendor/backup")],
    defaultPriority: 30,
    quota: { usedPercent: 100, exhausted: true },
  },
  {
    id: "unknown",
    name: "Unknown account with an intentionally long channel name",
    models: [model("vendor/unknown")],
  },
];

function Fixture({
  initialValue,
  onChange,
  channels: initialChannels = [],
  refresh,
  liveClock = false,
  ...props
}: Omit<ModelServiceChannelsProps, "value" | "channels" | "now" | "onChange" | "onRefresh"> & {
  readonly initialValue: ModelServiceChannelsValue;
  readonly channels?: readonly ModelServicePluginChannel[];
  readonly onChange?: (value: ModelServiceChannelsValue) => void;
  readonly refresh?: () => Promise<readonly ModelServicePluginChannel[] | void>;
  readonly liveClock?: boolean;
}) {
  const [value, setValue] = useState(initialValue);
  const [channels, setChannels] = useState(initialChannels);
  return (
    <ModelServiceChannels
      {...props}
      {...(liveClock ? {} : { now: NOW })}
      value={value}
      channels={channels}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
      {...(refresh
        ? {
            onRefresh: async () => {
              const next = await refresh();
              if (next) setChannels(next);
            },
          }
        : {})}
    />
  );
}

const staticValue: ModelServiceChannelsValue = {
  schedulingPolicy: "ordered",
  staticChannels: [{ id: "work", name: "Work", apiKey: MODEL_SERVICE_CHANNEL_MASK, group: "Team" }],
  channelOverrides: { work: { priority: 7 } },
};

describe("ModelServiceChannels", () => {
  it("creates bounded safe ids without deriving them from secret material", () => {
    expect(createModelServiceChannelId(" Team / West ", [])).toBe("team-west");
    expect(createModelServiceChannelId("Team West", ["team-west"])).toBe("team-west-2");
    expect(createModelServiceChannelId("账户", [])).toBe("channel");
    expect(createModelServiceChannelId("x".repeat(100), []).length).toBeLessThanOrEqual(48);
  });

  it("edits masked keys without echoing secrets or disturbing other channel settings", async () => {
    const onChange = vi.fn();
    await using screen = await render(
      <Fixture serviceKind="static" initialValue={staticValue} onChange={onChange} />,
    );
    expect(screen.container.textContent).toContain(
      "Static keys replace the primary API key for inference.",
    );
    await screen.getByRole("button", { name: "Show details for Work", exact: true }).click();
    const secret = screen.getByLabelText("Replacement API key for Work", { exact: true });
    await expect.element(secret).toHaveAttribute("type", "password");
    await secret.fill("replacement-secret");
    expect(screen.container.textContent).not.toContain("replacement-secret");
    await userEvent.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange.mock.calls[0]![0]).toEqual({
      ...staticValue,
      staticChannels: [{ ...staticValue.staticChannels![0]!, apiKey: "replacement-secret" }],
    });
    await expect.element(secret).toHaveValue("");
    expect(screen.container.textContent).not.toContain("replacement-secret");
    await secret.fill("   ");
    await userEvent.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledOnce();
  });

  it("adds, groups, renames, and removes static keys while keeping ids stable", async () => {
    const onChange = vi.fn();
    await using screen = await render(
      <Fixture serviceKind="static" initialValue={staticValue} onChange={onChange} />,
    );
    await screen.getByRole("button", { name: "Add static key", exact: true }).click();
    const name = screen.getByLabelText("Name for Key 2", { exact: true });
    const group = screen.getByLabelText("Group for Key 2", { exact: true });
    await group.fill("Fallback");
    await group.fill("");
    let latest = onChange.mock.calls.at(-1)![0] as ModelServiceChannelsValue;
    expect(latest.staticChannels?.[1]?.group).toBeUndefined();
    await group.fill("Fallback");
    await name.fill("West / Backup");
    await expect
      .element(screen.getByLabelText("Priority for West / Backup", { exact: true }))
      .toHaveValue(100);
    latest = onChange.mock.calls.at(-1)![0] as ModelServiceChannelsValue;
    expect(latest.staticChannels?.[1]).toEqual({
      id: "key-2",
      name: "West / Backup",
      apiKey: "",
      group: "Fallback",
    });
    await screen.getByLabelText("Name for West / Backup", { exact: true }).fill("Renamed backup");
    latest = onChange.mock.calls.at(-1)![0] as ModelServiceChannelsValue;
    expect(latest.staticChannels?.[1]?.id).toBe("key-2");
    await screen
      .getByRole("button", { name: "Remove static key Renamed backup", exact: true })
      .click();
    latest = onChange.mock.calls.at(-1)![0] as ModelServiceChannelsValue;
    expect(latest.staticChannels).toEqual(staticValue.staticChannels);
    expect(screen.container.textContent).toContain(
      "Static keys replace the primary API key for inference.",
    );
    await screen.getByRole("button", { name: "Show details for Work", exact: true }).click();
    await screen.getByRole("button", { name: "Remove static key Work", exact: true }).click();
    latest = onChange.mock.calls.at(-1)![0] as ModelServiceChannelsValue;
    expect(latest.staticChannels).toBeUndefined();
    expect(latest.channelOverrides).toEqual({});
    expect(screen.container.textContent).toContain("The primary API key remains separate.");
  });

  it("updates scheduling policy, sticky TTL, and quota threshold independently", async () => {
    const onChange = vi.fn();
    await using screen = await render(
      <Fixture serviceKind="static" initialValue={{}} onChange={onChange} />,
    );
    await screen
      .getByRole("combobox", { name: "Scheduling policy", exact: true })
      .selectOptions("sticky");
    const ttl = screen.getByLabelText("Sticky TTL (minutes)", { exact: true });
    await expect.element(ttl).toHaveValue(30);
    await ttl.fill("45");
    if (window.matchMedia("(max-width: 639px)").matches) {
      await screen.getByText("Advanced scheduling", { exact: true }).click();
    }
    await screen.getByLabelText("Quota switch threshold (%)", { exact: true }).fill("80");
    let latest = onChange.mock.calls.at(-1)![0] as ModelServiceChannelsValue;
    expect(latest).toMatchObject({
      schedulingPolicy: "sticky",
      stickyTtlMs: 2_700_000,
      quotaThreshold: 80,
    });
    await screen
      .getByRole("combobox", { name: "Scheduling policy", exact: true })
      .selectOptions("round-robin");
    latest = onChange.mock.calls.at(-1)![0] as ModelServiceChannelsValue;
    expect(latest.stickyTtlMs).toBe(2_700_000);
    await expect
      .element(screen.getByLabelText("Sticky TTL (minutes)", { exact: true }))
      .not.toBeInTheDocument();
  });

  it("shows live availability, cooling, quota reset and unknown states with grouped models", async () => {
    await using screen = await render(
      <Fixture
        serviceKind="plugin"
        initialValue={{}}
        channels={pluginChannels}
        summary={{ account: "Team account", availableChannels: 1, totalChannels: 4 }}
      />,
    );
    await expect
      .element(screen.getByText("2 of 4 channels available", { exact: true }))
      .toBeVisible();
    await expect.element(screen.getByText(/Cooling down for 1h 30m/)).toBeVisible();
    await expect.element(screen.getByText(/Quota exhausted/)).toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "Production", exact: true }))
      .toBeVisible();
    await screen
      .getByRole("button", { name: "Show details for Fast account", exact: true })
      .click();
    const quota = screen.getByRole("progressbar", { name: "Quota for Fast account", exact: true });
    await expect.element(quota).toHaveAttribute("aria-valuenow", "42");
    await expect.element(screen.getByText("Resets in 2h 0m", { exact: true })).toBeVisible();
    await screen.getByText("Models for Fast account (2)", { exact: true }).click();
    await expect.element(screen.getByText("Fast model", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("(vendor/fast)", { exact: true })).toBeVisible();
    await screen
      .getByRole("button", {
        name: "Show details for Unknown account with an intentionally long channel name",
        exact: true,
      })
      .click();
    const unknown = screen.getByRole("progressbar", {
      name: "Quota for Unknown account with an intentionally long channel name",
      exact: true,
    });
    await expect.element(unknown).toHaveAttribute("aria-valuetext", "Quota unknown");
    await expect.element(unknown).not.toHaveAttribute("aria-valuenow");
  });

  it("stops counting a channel at the configured quota threshold", async () => {
    await using screen = await render(
      <Fixture
        serviceKind="plugin"
        initialValue={{ quotaThreshold: 42 }}
        channels={pluginChannels}
      />,
    );
    await expect
      .element(screen.getByText("1 of 4 channels available", { exact: true }))
      .toBeVisible();
  });

  it("counts only enabled available rows when summary counts are stale", async () => {
    await using screen = await render(
      <Fixture
        serviceKind="plugin"
        initialValue={{
          channelOverrides: {
            fast: { enabled: false },
            cooling: { enabled: false },
            exhausted: { enabled: false },
            unknown: { enabled: false },
          },
        }}
        channels={pluginChannels}
        summary={{ availableChannels: 4, totalChannels: 4 }}
      />,
    );
    await expect
      .element(screen.getByText("0 of 4 channels available", { exact: true }))
      .toBeVisible();
    await screen.getByRole("switch", { name: "Enable Fast account", exact: true }).click();
    await expect
      .element(screen.getByText("1 of 4 channels available", { exact: true }))
      .toBeVisible();
    await screen.getByRole("switch", { name: "Enable Cooling account", exact: true }).click();
    await screen.getByRole("switch", { name: "Enable Exhausted account", exact: true }).click();
    await expect
      .element(screen.getByText("1 of 4 channels available", { exact: true }))
      .toBeVisible();
    await screen
      .getByRole("switch", {
        name: "Enable Unknown account with an intentionally long channel name",
        exact: true,
      })
      .click();
    await expect
      .element(screen.getByText("2 of 4 channels available", { exact: true }))
      .toBeVisible();
  });

  it("uses seconds only for the final cooldown minute and stops at expiry", async () => {
    using _timers = fakeTimers({ now: NOW });
    const subscribe = secondTick.subscribe;
    const unsubscribe = vi.fn<() => void>();
    using subscriptions = vi.spyOn(secondTick, "subscribe").mockImplementation((listener) => {
      const dispose = subscribe(listener);
      return () => {
        dispose();
        unsubscribe();
      };
    });
    await using screen = await render(
      <Fixture
        liveClock
        serviceKind="plugin"
        initialValue={{}}
        channels={[
          {
            ...pluginChannels[1]!,
            id: "short",
            name: "Short cooldown",
            cooldownUntil: NOW + 62_000,
          },
        ]}
      />,
    );
    expect(screen.container.textContent).toContain("Cooling down for 1m");
    expect(subscriptions).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTime(1_000));
    expect(subscriptions).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTime(1_000));
    await expect.element(screen.getByText(/Cooling down for 60s/)).toBeVisible();
    expect(subscriptions).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTime(59_000));
    await expect.element(screen.getByText(/Cooling down for 1s/)).toBeVisible();
    await act(() => vi.advanceTimersByTime(1_000));
    await expect
      .element(screen.getByText("1 of 1 channels available", { exact: true }))
      .toBeVisible();
    expect(screen.container.textContent).not.toContain("Cooling down for");
    await act(async () => {});
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTime(5_000));
    expect(subscriptions).toHaveBeenCalledTimes(1);
    expect(screen.container.textContent).toContain("1 of 1 channels available");
  });

  it("supports enable, numeric priority, reorder buttons, and bulk tiers", async () => {
    const onChange = vi.fn();
    await using screen = await render(
      <Fixture
        serviceKind="plugin"
        initialValue={{}}
        channels={pluginChannels.slice(0, 3)}
        onChange={onChange}
      />,
    );
    await screen.getByRole("switch", { name: "Enable Cooling account", exact: true }).click();
    await screen.getByLabelText("Priority for Cooling account", { exact: true }).fill("5");
    await screen
      .getByRole("button", { name: "Show details for Cooling account", exact: true })
      .click();
    await screen.getByRole("button", { name: "Move Cooling account down", exact: true }).click();
    let latest = onChange.mock.calls.at(-1)![0] as ModelServiceChannelsValue;
    expect(latest.channelOverrides).toEqual({
      fast: { priority: 5 },
      cooling: { enabled: false, priority: 10 },
    });
    await screen.getByRole("button", { name: "Bulk priority tiers", exact: true }).click();
    await screen.getByRole("checkbox", { name: /Fast account/ }).click();
    await screen.getByRole("checkbox", { name: /Exhausted account/ }).click();
    await screen.getByLabelText("Bulk priority tier", { exact: true }).fill("100");
    await screen.getByRole("button", { name: "Apply tier", exact: true }).click();
    latest = onChange.mock.calls.at(-1)![0] as ModelServiceChannelsValue;
    expect(latest.channelOverrides).toEqual({
      fast: { priority: 100 },
      exhausted: { priority: 100 },
      cooling: { enabled: false, priority: 10 },
    });
  });

  it("preserves unrelated shared tiers and disabled state across move buttons", async () => {
    const onChange = vi.fn();
    const channels: readonly ModelServicePluginChannel[] = [
      { ...pluginChannels[0]!, id: "first", name: "First", defaultPriority: 10 },
      { ...pluginChannels[1]!, id: "second", name: "Second", defaultPriority: 10 },
      { ...pluginChannels[2]!, id: "third", name: "Third", defaultPriority: 20 },
      pluginChannels[3]!,
    ];
    await using screen = await render(
      <Fixture
        serviceKind="plugin"
        initialValue={{ channelOverrides: { second: { enabled: false, priority: 10 } } }}
        channels={channels}
        onChange={onChange}
      />,
    );
    await expect
      .element(
        screen.getByLabelText(
          "Priority for Unknown account with an intentionally long channel name",
          { exact: true },
        ),
      )
      .toHaveValue(100);
    await screen.getByRole("button", { name: "Show details for First", exact: true }).click();
    await expect
      .element(screen.getByRole("button", { name: "Move First down", exact: true }))
      .toBeDisabled();
    await screen.getByRole("button", { name: "Show details for Second", exact: true }).click();
    await screen.getByRole("button", { name: "Move Second down", exact: true }).click();
    const latest = onChange.mock.calls.at(-1)![0] as ModelServiceChannelsValue;
    expect(latest.channelOverrides).toEqual({
      second: { enabled: false, priority: 20 },
      third: { priority: 10 },
    });
    expect(latest.channelOverrides).not.toHaveProperty("first");
    expect(latest.channelOverrides).not.toHaveProperty("unknown");
    expect(
      [...screen.container.querySelectorAll("article")].map((row) =>
        row.getAttribute("data-channel-row"),
      ),
    ).toEqual(["first", "third", "second", "unknown"]);
    await expect
      .element(screen.getByRole("switch", { name: "Enable Second", exact: true }))
      .not.toBeChecked();
  });

  it("drops a dragged channel onto another channel's priority tier", async () => {
    const onChange = vi.fn();
    await using screen = await render(
      <Fixture
        serviceKind="plugin"
        initialValue={{}}
        channels={pluginChannels.slice(0, 3)}
        onChange={onChange}
      />,
    );
    const previous = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1280, 900);
    await using _restore = {
      [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
    };
    await screen.rerender(
      <Fixture
        serviceKind="plugin"
        initialValue={{}}
        channels={pluginChannels.slice(0, 3)}
        onChange={onChange}
      />,
    );
    const source = screen.getByRole("button", {
      name: "Drag Exhausted account to a priority tier",
      exact: true,
    });
    const target = screen.container.querySelector('[data-channel-row="fast"]')!;
    await act(() => {
      const transfer = new DataTransfer();
      source
        .element()
        .dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
      target.dispatchEvent(
        new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }),
      );
      target.dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }),
      );
    });
    const latest = onChange.mock.calls.at(-1)![0] as ModelServiceChannelsValue;
    expect(latest.channelOverrides?.exhausted?.priority).toBe(10);
  });

  it("refreshes discovered rows without resetting routing drafts", async () => {
    const onChange = vi.fn();
    const refresh = vi.fn(async () => [
      { ...pluginChannels[0]!, quota: { usedPercent: 55 } },
      pluginChannels[1]!,
    ]);
    await using screen = await render(
      <Fixture
        serviceKind="plugin"
        initialValue={{ schedulingPolicy: "sticky", stickyTtlMs: 2_700_000 }}
        channels={pluginChannels.slice(0, 1)}
        savedAndEnabled
        onChange={onChange}
        refresh={refresh}
      />,
    );
    await screen.getByLabelText("Priority for Fast account", { exact: true }).fill("7");
    const callsBeforeRefresh = onChange.mock.calls.length;
    await screen.getByRole("button", { name: "Refresh channels", exact: true }).click();
    await expect.element(screen.getByText("Channels refreshed.", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByRole("article", { name: "Cooling account", exact: true }))
      .toBeVisible();
    expect(refresh).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledTimes(callsBeforeRefresh);
    const latest = onChange.mock.calls.at(-1)![0] as ModelServiceChannelsValue;
    expect(latest).toMatchObject({
      schedulingPolicy: "sticky",
      stickyTtlMs: 2_700_000,
      channelOverrides: { fast: { priority: 7 } },
    });
    await expect
      .element(screen.getByLabelText("Priority for Fast account", { exact: true }))
      .toHaveValue(7);
  });

  it("keeps refresh failures generic and disables edits in read-only mode", async () => {
    const refresh = vi.fn(async () => {
      throw new Error("upstream returned a sensitive detail");
    });
    await using screen = await render(
      <Fixture serviceKind="plugin" initialValue={{}} savedAndEnabled refresh={refresh} />,
    );
    await screen.getByRole("button", { name: "Refresh channels", exact: true }).click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Could not refresh channels.");
    expect(screen.container.textContent).not.toContain("sensitive detail");
    await screen.rerender(
      <Fixture
        key="readonly"
        serviceKind="static"
        initialValue={staticValue}
        readOnly
        savedAndEnabled
      />,
    );
    await expect
      .element(screen.getByRole("button", { name: "Add static key", exact: true }))
      .toBeDisabled();
    await expect
      .element(screen.getByRole("switch", { name: "Enable Work", exact: true }))
      .toBeDisabled();
    await expect
      .element(screen.getByLabelText("Priority for Work", { exact: true }))
      .toBeDisabled();
    await expect
      .element(screen.getByRole("button", { name: "Bulk priority tiers", exact: true }))
      .toBeDisabled();
  });

  it("uses single-line rows at a medium desktop panel width", async () => {
    const previous = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1280, 900);
    await using _restore = {
      [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
    };
    await using screen = await render(
      <div className="w-[800px]">
        <Fixture
          serviceKind="plugin"
          initialValue={{}}
          channels={[pluginChannels[0]!]}
          savedAndEnabled
        />
      </div>,
    );
    const row = screen.container.querySelector("article")!;
    const title = row.querySelector('[data-channel-line="title"]')!.getBoundingClientRect();
    const summary = row.querySelector('[data-channel-line="summary"]')!.getBoundingClientRect();
    expect(
      Math.abs(title.top + title.height / 2 - summary.top - summary.height / 2),
    ).toBeLessThanOrEqual(1);
    expect(row.getBoundingClientRect().height).toBeLessThan(70);
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    expect(row.textContent).toContain("Fast account");
    expect(row.textContent).toContain("Available");
    expect(row.textContent).toContain("2 models");
    expect(row.textContent).toContain("42%");
    expect(row.querySelector("span.h-1.w-10")!.getBoundingClientRect().width).toBe(40);
    await expect
      .element(screen.getByRole("button", { name: "Show details for Fast account", exact: true }))
      .toBeVisible();
  });

  it.each([320, 1280])("keeps collapsed rows compact and overflow-free at %ipx", async (width) => {
    const previous = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(width, 900);
    await using _restore = {
      [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
    };
    await using screen = await render(
      <Fixture
        serviceKind="plugin"
        initialValue={{}}
        channels={[pluginChannels[3]!]}
        savedAndEnabled
      />,
    );
    expect(screen.container.scrollWidth).toBeLessThanOrEqual(width);
    const row = screen.container.querySelector("article")!;
    expect(row.querySelectorAll("[data-channel-line]")).toHaveLength(2);
    const title = row.querySelector('[data-channel-line="title"]')!.getBoundingClientRect();
    const summary = row.querySelector('[data-channel-line="summary"]')!.getBoundingClientRect();
    if (width === 320) expect(summary.top).toBeGreaterThanOrEqual(title.bottom);
    else
      expect(
        Math.abs(title.top + title.height / 2 - summary.top - summary.height / 2),
      ).toBeLessThanOrEqual(1);
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    await expect
      .element(
        screen.getByLabelText(
          "Priority for Unknown account with an intentionally long channel name",
          { exact: true },
        ),
      )
      .toHaveValue(100);
    await screen.getByRole("button", { name: "Bulk priority tiers", exact: true }).click();
    expect(row.querySelectorAll("[data-channel-line]")).toHaveLength(2);
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    expect(
      row.querySelectorAll(
        '[aria-label="Select Unknown account with an intentionally long channel name for bulk editing"]',
      ),
    ).toHaveLength(1);
    await screen
      .getByRole("button", {
        name: "Show details for Unknown account with an intentionally long channel name",
        exact: true,
      })
      .click();
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
  });
});
