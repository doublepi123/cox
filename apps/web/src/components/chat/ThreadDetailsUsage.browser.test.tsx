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
const instanceId = ProviderInstanceId.make("claudeAgent");
const checkedAt = "2026-10-30T12:00:00.000Z";

function renderUsage(usageLimits: ServerProviderUsageLimits) {
  const provider: ServerProvider = {
    instanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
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
