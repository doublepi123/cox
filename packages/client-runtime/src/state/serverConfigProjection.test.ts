import type { ServerConfig, ServerConfigStreamEvent } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { CALM_HOST_PRESSURE } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  applyServerConfigProjection,
  expandServerConfigStreamEvent,
  reuseUnchanged,
} from "./serverConfigProjection.ts";

describe("reuseUnchanged", () => {
  const provider = (checkedAt: string, skills: ReadonlyArray<string>) => ({
    instanceId: "claude",
    checkedAt,
    models: [{ slug: "opus", name: "Opus" }],
    skills: skills.map((name) => ({ name })),
  });

  it("takes the new value when keys or lengths change", () => {
    const previous = [provider("a", ["x"])];
    const next = reuseUnchanged(previous, [provider("a", ["x", "z"])]);
    expect(next[0]!.skills).toHaveLength(2);
    expect(next[0]!.models).toBe(previous[0]!.models);
    const dropped = reuseUnchanged({ a: 1, b: 2 }, { a: 1 });
    expect(dropped).toEqual({ a: 1 });
  });
});

describe("applyServerConfigProjection settingsUpdated", () => {
  it("keeps unchanged settings sections when one field changes", () => {
    const settings = {
      favorites: [{ provider: "claude", model: "opus" }],
      providerInstances: {
        claude: { driver: "claudeAgent", config: { launchArgs: "" } },
        codex: { driver: "codex" },
      },
    };
    const current = Option.some({
      config: { settings } as unknown as ServerConfig,
      latestEvent: {} as ServerConfigStreamEvent,
      source: "live" as const,
    });
    const next = applyServerConfigProjection(current, {
      type: "settingsUpdated",
      payload: {
        settings: {
          favorites: [{ provider: "claude", model: "opus" }],
          providerInstances: {
            claude: { driver: "claudeAgent", config: { launchArgs: "--verbose" } },
            codex: { driver: "codex" },
          },
        },
      },
    } as unknown as ServerConfigStreamEvent);
    const nextSettings = Option.getOrThrow(next).config.settings as unknown as typeof settings;
    expect(nextSettings.favorites).toBe(settings.favorites);
    expect(nextSettings.providerInstances.codex).toBe(settings.providerInstances.codex);
    expect(nextSettings.providerInstances.claude.config.launchArgs).toBe("--verbose");
  });
});

describe("applyServerConfigProjection hostPressureUpdated", () => {
  it("keeps pressure across a reconnect snapshot from a server that sends it, and drops it once pressure ends", () => {
    const pressure = (level: "none" | "severe") =>
      ({
        type: "hostPressureUpdated",
        version: 1,
        payload: { ...CALM_HOST_PRESSURE, memory: level },
      }) as ServerConfigStreamEvent;
    const snapshotFrom = (hostPressure: boolean) =>
      ({
        type: "snapshot",
        version: 1,
        config: { environment: { capabilities: { hostPressure } } },
      }) as ServerConfigStreamEvent;
    const snapshot = snapshotFrom(true);
    // Kept, not dropped: a session that drops it cannot replay the calm to a client still holding severe.
    const fresh = applyServerConfigProjection(Option.none(), snapshot);
    expect(Option.getOrThrow(applyServerConfigProjection(fresh, pressure("none")))).toBe(
      Option.getOrThrow(fresh),
    );
    const severe = applyServerConfigProjection(
      applyServerConfigProjection(Option.none(), snapshot),
      pressure("severe"),
    );
    const reconnected = applyServerConfigProjection(severe, snapshot);
    expect(Option.getOrThrow(reconnected).config.hostPressure?.memory).toBe("severe");
    const olderServer = applyServerConfigProjection(severe, snapshotFrom(false));
    expect(Option.getOrThrow(olderServer).config.hostPressure).toBeUndefined();
    const ended = applyServerConfigProjection(reconnected, pressure("none"));
    expect(Option.getOrThrow(ended).config.hostPressure).toBeUndefined();
  });
});

describe("expandServerConfigStreamEvent", () => {
  it("puts profiled option descriptors back on a compact snapshot and a provider delta", () => {
    const effort = [{ id: "effort", label: "Effort", type: "boolean" }];
    const providers = [
      {
        instanceId: "claude",
        models: ["opus", "sonnet"].map((slug) => ({
          slug,
          capabilities: { optionProfileId: "p0" },
        })),
      },
    ];
    const modelCapabilityProfiles = { p0: effort };
    const expected = [
      {
        instanceId: "claude",
        models: ["opus", "sonnet"].map((slug) => ({
          slug,
          capabilities: { optionDescriptors: effort },
        })),
      },
    ];

    const snapshot = expandServerConfigStreamEvent({
      version: 1,
      type: "compactSnapshot",
      config: { providers, modelCapabilityProfiles },
    } as unknown as ServerConfigStreamEvent);
    expect(snapshot).toEqual({ version: 1, type: "snapshot", config: { providers: expected } });

    const delta = expandServerConfigStreamEvent({
      version: 1,
      type: "providerStatusDeltas",
      payload: { providers, modelCapabilityProfiles },
    } as unknown as ServerConfigStreamEvent);
    expect(delta).toEqual({
      version: 1,
      type: "providerStatusDeltas",
      payload: { providers: expected },
    });
  });
});
