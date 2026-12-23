import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import type { ProjectGroup } from "./projectGrouping.ts";
import {
  filterSharedServerPatch,
  isSettingsConfigPending,
  isSettingsScopeConfigPending,
  splitSharedServerPatch,
} from "./sharedSettings.ts";

const ready = { connection: { phase: "connected" as const }, serverConfig: {} };
const awaitingConfig = { connection: { phase: "connected" as const }, serverConfig: null };
const connecting = { connection: { phase: "connecting" as const }, serverConfig: null };
const offline = { connection: { phase: "offline" as const }, serverConfig: null };

describe("isSettingsConfigPending", () => {
  it("waits while an environment is connecting or its config is arriving, unless one is ready", () => {
    expect(isSettingsConfigPending([offline, connecting])).toBe(true);
    expect(isSettingsConfigPending([awaitingConfig])).toBe(true);
    expect(isSettingsConfigPending([connecting, ready])).toBe(false);
    expect(isSettingsConfigPending([offline])).toBe(false);
  });
});

describe("isSettingsScopeConfigPending", () => {
  const local = EnvironmentId.make("local");
  const remote = EnvironmentId.make("remote");
  const environments = [
    [local, connecting],
    [remote, ready],
  ] as const;
  const projectGroups = [
    { key: "app", members: [{ project: { environmentId: local } }] },
  ] as unknown as ProjectGroup[];

  it("a selected project waits for its own environments even when another is ready", () => {
    expect(
      isSettingsScopeConfigPending(environments, {
        selectedIds: null,
        selectedProjectKey: null,
        projectGroups,
      }),
    ).toBe(false);
    expect(
      isSettingsScopeConfigPending(environments, {
        selectedIds: null,
        selectedProjectKey: "app",
        projectGroups,
      }),
    ).toBe(true);
    expect(
      isSettingsScopeConfigPending(environments, {
        selectedIds: new Set([remote]),
        selectedProjectKey: "app",
        projectGroups,
      }),
    ).toBe(false);
  });
});

describe("filterSharedServerPatch", () => {
  it("keeps the text model on the selected environment", () => {
    const textGenerationModelSelection = DEFAULT_SERVER_SETTINGS.textGenerationModelSelection;
    expect(
      splitSharedServerPatch({ textGenerationModelSelection, sidebarAutoSettleAfterDays: 7 }),
    ).toEqual({
      localPatch: { textGenerationModelSelection },
      sharedPatch: { sidebarAutoSettleAfterDays: 7 },
    });
  });
  it("holds the restart preference until the target's config loads", () => {
    const patch = { continueThreadsAfterServerUpdate: true, sidebarAutoSettleAfterDays: 7 };
    expect(filterSharedServerPatch(patch, undefined)).toEqual({ sidebarAutoSettleAfterDays: 7 });
    expect(filterSharedServerPatch(patch, DEFAULT_SERVER_SETTINGS)).toEqual(patch);
  });

  it.each([true, false])(
    "resets a disabled default provider only on the originating environment (%s)",
    (targetIsSource) => {
      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          codex: { driver: ProviderDriverKind.make("codex"), enabled: false, config: {} },
          claudeAgent: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            config: {},
          },
        },
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-4-6",
        },
      };
      const patch = {
        textGenerationModelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
        continueThreadsAfterServerUpdate: true,
        sidebarAutoSettleAfterDays: 7,
      };
      expect(filterSharedServerPatch(patch, settings, settings, targetIsSource)).toEqual({
        ...(targetIsSource
          ? { textGenerationModelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection }
          : {}),
        continueThreadsAfterServerUpdate: true,
        sidebarAutoSettleAfterDays: 7,
      });
    },
  );

  it.each(["missing", "disabled", "different-driver", "enabled"] as const)(
    "shares a custom model only when its target provider is enabled (%s)",
    (availability) => {
      const instanceId = ProviderInstanceId.make("codex_personal");
      const selection = {
        instanceId,
        model: "gpt-5.6-luna",
        options: [{ id: "reasoningEffort", value: "low" }],
      };
      const instance = {
        driver: ProviderDriverKind.make(
          availability === "different-driver" ? "claudeAgent" : "codex",
        ),
        enabled: availability !== "disabled",
        config: {},
      };
      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: availability === "missing" ? {} : { [instanceId]: instance },
      };
      const patch = { sidebarAutoSettleAfterDays: 7, textGenerationModelSelection: selection };
      const sourceSettings = {
        ...settings,
        providerInstances: {
          [instanceId]: { ...instance, driver: ProviderDriverKind.make("codex"), enabled: true },
        },
      };
      expect(filterSharedServerPatch(patch, settings, sourceSettings)).toEqual(
        availability === "enabled" ? patch : { sidebarAutoSettleAfterDays: 7 },
      );
    },
  );
});
