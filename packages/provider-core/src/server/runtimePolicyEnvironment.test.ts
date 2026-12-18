import { describe, expect, it } from "@effect/vitest";
import * as Redacted from "effect/Redacted";

import {
  ProviderAdapterV2RuntimePolicy,
  runtimePolicyEnvironment,
  runtimePolicyEnvironmentKey,
} from "./ProviderAdapter.ts";

const policy = (environment?: Record<string, Redacted.Redacted<string>>) =>
  ProviderAdapterV2RuntimePolicy.make({
    runtimeMode: "full-access",
    interactionMode: "default",
    cwd: "/repo",
    ...(environment === undefined ? {} : { environment }),
  });

describe("runtimePolicyEnvironment", () => {
  it("hands adapters the workspace variables as plain values without exposing them in serialized policy", () => {
    const value = policy({ GH_TOKEN: Redacted.make("work-token") });
    expect(runtimePolicyEnvironment(value)).toEqual({ GH_TOKEN: "work-token" });
    expect(JSON.stringify(value)).not.toContain("work-token");
    expect(runtimePolicyEnvironment(policy())).toEqual({});
  });

  it("keys processes by variable names and secret digests, independent of order", () => {
    const first = runtimePolicyEnvironmentKey(
      policy({
        GH_TOKEN: Redacted.make("work-token"),
        EXTRA: Redacted.make("one"),
      }),
    );
    const reordered = runtimePolicyEnvironmentKey(
      policy({
        EXTRA: Redacted.make("one"),
        GH_TOKEN: Redacted.make("work-token"),
      }),
    );
    const changed = runtimePolicyEnvironmentKey(
      policy({
        GH_TOKEN: Redacted.make("other-token"),
        EXTRA: Redacted.make("one"),
      }),
    );
    expect(reordered).toBe(first);
    expect(changed).not.toBe(first);
    expect(first).not.toContain("work-token");
  });
});
