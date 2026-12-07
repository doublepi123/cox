import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ThreadDetailsUsage } from "./ThreadDetailsUsage";

vi.mock("../../hooks/useNowMinute", () => ({ useNowMinute: () => "2026-10-30T12:00" }));

const environmentId = EnvironmentId.make("usage-description");
const checkedAt = "2026-10-30T12:00:00.000Z";

function renderUsage(usageLimits: ServerProviderUsageLimits, driver = "claudeAgent") {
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
  return render(
    <ThreadDetailsUsage
      environmentId={environmentId}
      providerInstanceId={instanceId}
      model={null}
      providers={[provider]}
      sources={[]}
    />,
  );
}

it("names the reset time and pace before the usage tooltip opens", async () => {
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
  const row = screen.getByLabelText("Session: 20% left", { exact: true });
  await expect.element(row).toHaveAccessibleDescription(/Resets in .*Ahead of pace/);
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

it("exposes the reason a usage snapshot is unavailable", async () => {
  await using screen = await renderUsage({
    checkedAt,
    windows: [],
    unavailable: { reason: "probeFailed" },
  });
  await expect
    .element(screen.getByLabelText("Limits: Unavailable"))
    .toHaveAccessibleDescription(/failed|could not/i);
});
