import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import type { ThreadListProvider } from "./threadListEnvironments.ts";
import { resolveThreadProviderInstance } from "./threadProviderInstance.ts";

const acpAgent = (instanceId: string, acpRegistryAgentId?: string): ThreadListProvider => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make("acpRegistry"),
  enabled: true,
  displayName: instanceId,
  ...(acpRegistryAgentId === undefined ? {} : { acpRegistryAgentId }),
});
const threadOn = (instanceId: string) =>
  ({
    runtime: null,
    modelSelection: { instanceId: ProviderInstanceId.make(instanceId) },
  }) as unknown as EnvironmentThreadShell;

describe("resolveThreadProviderInstance", () => {
  it("skips the badge for registry agents with distinct logos and keeps it for local agents", () => {
    const distinct = [acpAgent("gemini", "gemini"), acpAgent("goose", "goose")];
    expect(resolveThreadProviderInstance(distinct, threadOn("gemini"))?.showBadge).toBe(false);
    const local = [acpAgent("local-a"), acpAgent("local-b")];
    expect(resolveThreadProviderInstance(local, threadOn("local-a"))?.showBadge).toBe(true);
  });
});
