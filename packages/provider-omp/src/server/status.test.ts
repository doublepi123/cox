import { describe, expect, it } from "vite-plus/test";
import * as Result from "effect/Result";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import {
  buildInitialOmpProviderSnapshot,
  enrichOmpSnapshot,
  ompPresentation,
  parseOmpDiscoveredModels,
} from "./status.ts";
import { OmpSettings } from "../settings.ts";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";

const decodeSettings = Schema.decodeSync(OmpSettings);
const settings = (patch: Partial<OmpSettings> = {}): OmpSettings => ({
  ...decodeSettings({}),
  ...patch,
});

describe("parseOmpDiscoveredModels", () => {
  it("maps the native inventory with live thinking levels for the active model", () => {
    const result = parseOmpDiscoveredModels(
      {
        models: [
          {
            provider: "anthropic",
            id: "claude-sonnet-4",
            name: "Claude Sonnet 4",
            reasoning: true,
            contextWindow: 200_000,
          },
          { provider: "openai", id: "gpt-5" },
        ],
      },
      {
        model: { provider: "anthropic", id: "claude-sonnet-4" },
        thinkingLevel: "high",
      },
      ["off", "low", "high"],
    );
    expect(Result.isSuccess(result)).toBe(true);
    const models = Result.isSuccess(result) ? result.success : [];
    expect(models.map((model) => model.slug)).toEqual([
      "anthropic/claude-sonnet-4",
      "openai/gpt-5",
    ]);
    expect(models.filter((model) => model.isDefault).map((model) => model.slug)).toEqual([
      "anthropic/claude-sonnet-4",
    ]);
    const thinking = models[0]?.capabilities?.optionDescriptors?.find(
      (descriptor) => descriptor.id === "thinking" && descriptor.type === "select",
    );
    expect(
      thinking?.type === "select" ? thinking.options.map((option) => option.id) : undefined,
    ).toEqual(["off", "low", "high"]);
    const defaulted =
      thinking?.type === "select" ? thinking.options.find((option) => option.isDefault) : undefined;
    expect(defaulted?.id).toBe("high");
    expect(models[1]?.capabilities?.optionDescriptors).toEqual([]);
  });

  it("falls back to model metadata inference without live levels", () => {
    const result = parseOmpDiscoveredModels(
      { models: [{ provider: "anthropic", id: "claude-sonnet-4", reasoning: true }] },
      {},
    );
    expect(Result.isSuccess(result)).toBe(true);
    const thinking = Result.isSuccess(result)
      ? result.success[0]?.capabilities?.optionDescriptors?.find(
          (descriptor) => descriptor.id === "thinking" && descriptor.type === "select",
        )
      : undefined;
    expect(
      thinking?.type === "select" ? thinking.options.map((option) => option.id) : undefined,
    ).toEqual(["off", "minimal", "low", "medium", "high"]);
  });

  it("rejects a malformed or incomplete inventory instead of fabricating models", () => {
    expect(Result.isFailure(parseOmpDiscoveredModels({ models: "nope" }, {}))).toBe(true);
    expect(
      Result.isFailure(parseOmpDiscoveredModels({ models: [{ provider: "", id: "broken" }] }, {})),
    ).toBe(true);
  });

  it("offers inherited session choices only where the native state can confirm them", () => {
    const models = { models: [{ provider: "fixture", id: "fixture" }] };
    const current = Result.getOrThrow(
      parseOmpDiscoveredModels(models, {
        advisorEnabled: true,
        extendedContextEnabled: false,
        autoCompactionEnabled: true,
      }),
    );
    expect(
      current[0]?.capabilities?.optionDescriptors?.map(({ id, currentValue }) => [
        id,
        currentValue,
      ]),
    ).toEqual([
      ["ompSessionAdvisor", "inherit"],
      ["ompSessionLongContext", "inherit"],
      ["ompSessionCompaction", "inherit"],
    ]);
    const legacy = Result.getOrThrow(
      parseOmpDiscoveredModels(models, { autoCompactionEnabled: false }),
    );
    expect(legacy[0]?.capabilities?.optionDescriptors?.map(({ id }) => id)).toEqual([
      "ompSessionCompaction",
    ]);
  });

  it("advertises Fast mode from the probe support flags", () => {
    const supported = parseOmpDiscoveredModels(
      { models: [{ provider: "openai", id: "gpt-5" }] },
      { fastModeSupported: true, fastModeEnabled: false },
    );
    expect(Result.isSuccess(supported)).toBe(true);
    const descriptor = Result.isSuccess(supported)
      ? supported.success[0]?.capabilities?.optionDescriptors?.find(
          (candidate) => candidate.id === "fastMode" && candidate.type === "boolean",
        )
      : undefined;
    expect(descriptor).toMatchObject({ id: "fastMode", label: "Fast mode", currentValue: false });

    const legacy = parseOmpDiscoveredModels(
      { models: [{ provider: "anthropic", id: "claude-sonnet-4" }] },
      { fastModeEnabled: true },
    );
    expect(Result.isSuccess(legacy)).toBe(true);
    const legacyDescriptor = Result.isSuccess(legacy)
      ? legacy.success[0]?.capabilities?.optionDescriptors?.find(
          (candidate) => candidate.id === "fastMode" && candidate.type === "boolean",
        )
      : undefined;
    expect(legacyDescriptor).toMatchObject({ id: "fastMode", currentValue: true });

    const unsupported = parseOmpDiscoveredModels(
      { models: [{ provider: "openai", id: "gpt-5" }] },
      { fastModeSupported: false, fastModeEnabled: false },
    );
    expect(Result.isSuccess(unsupported)).toBe(true);
    const ids = Result.isSuccess(unsupported)
      ? unsupported.success[0]?.capabilities?.optionDescriptors?.map((entry) => entry.id)
      : [];
    expect(ids).not.toContain("fastMode");
  });
});

describe("ompPresentation", () => {
  it("shows the interaction mode toggle only for native plan mode versions", () => {
    expect(ompPresentation("19.8.6").showInteractionModeToggle).toBe(true);
    expect(ompPresentation("21.0.0").showInteractionModeToggle).toBe(true);
    expect(ompPresentation("18.20.2").showInteractionModeToggle).toBe(false);
    expect(ompPresentation(null).showInteractionModeToggle).toBe(false);
  });
});

describe("buildInitialOmpProviderSnapshot", () => {
  it("reports a disabled provider without probing", async () => {
    const snapshot = await Effect.runPromise(buildInitialOmpProviderSnapshot(settings()));
    if (snapshot === null) throw new Error("disabled snapshot must not be null");
    expect(snapshot).toMatchObject({
      displayName: "Oh My Pi",
      enabled: false,
      installed: false,
      status: "disabled",
      message: "Oh My Pi is disabled in Cox settings.",
    });
    expect(snapshot.models).toEqual([]);
  });

  it("announces a pending check for enabled providers", async () => {
    const snapshot = await Effect.runPromise(
      buildInitialOmpProviderSnapshot(settings({ enabled: true })),
    );
    if (snapshot === null) throw new Error("enabled snapshot must not be null");
    expect(snapshot).toMatchObject({
      displayName: "Oh My Pi",
      enabled: true,
      installed: true,
      status: "warning",
      models: [],
    });
  });
});

describe("enrichOmpSnapshot", () => {
  it("prompts an existing managed 19.8.1 install to update to 19.8.2", async () => {
    const installPath = "/tmp/cox-tools/omp/omp/node_modules/.bin/omp";
    const snapshot: ServerProvider = {
      instanceId: ProviderInstanceId.make("omp"),
      driver: ProviderDriverKind.make("omp"),
      enabled: true,
      installed: true,
      version: "19.8.1",
      installedVersion: "19.8.1",
      status: "ready",
      auth: { status: "authenticated", type: "omp" },
      checkedAt: "2026-12-18T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
      setup: { canInstall: true, canAuthenticate: false },
    };
    const published: ServerProvider[] = [];
    await Effect.runPromise(
      enrichOmpSnapshot({
        snapshot,
        maintenanceCapabilities: makeManualOnlyProviderMaintenanceCapabilities({
          provider: ProviderDriverKind.make("omp"),
          packageName: "@oh-my-pi/pi-coding-agent",
          installPath,
        }),
        publishSnapshot: (next) =>
          Effect.sync(() => {
            published.push(next);
          }),
      }).pipe(
        Effect.provide(ProviderLatestVersions.layer),
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(request, Response.json({ version: "19.8.2" })),
            ),
          ),
        ),
      ),
    );
    expect(published[0]?.versionAdvisory).toMatchObject({
      status: "behind_latest",
      currentVersion: "19.8.1",
      latestVersion: "19.8.2",
      canUpdate: false,
      updateCommand: null,
      message: `Version 19.8.2 is out. Cox runs ${installPath}; update it with the app or tool that installed it.`,
    });
  });
});
