import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  SecretProviderId,
  SecretProviderKind,
  type ServerSettings,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vite-plus/test";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  DEV_REPLAY_INSTANCE_ID,
  deriveProviderInstanceConfigMap,
  layerSettingsWatcher,
  providerHostLayer,
  seedDevReplayInstance,
  materializeInstances,
} from "./ProviderInstanceRegistryHydration.ts";
import * as ProviderHostLive from "./ProviderHostLive.ts";
import { ProviderInstanceRegistryMutator } from "./ProviderInstanceRegistryMutator.ts";
import { ModelServiceGateway } from "../modelServices/ModelServiceGateway.ts";
import { HttpServerResponse } from "effect/http";

effectIt.effect("supplies port discovery even after the ACP host has been built", () =>
  Effect.gen(function* () {
    const dependencies = ServerConfig.layerTest(process.cwd(), {
      prefix: "provider-host-hydration-test",
    }).pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Layer.provideMerge(Layer.mock(ServerSecretStore.ServerSecretStore)({})),
      Layer.provideMerge(Layer.mock(BackgroundPolicy.BackgroundPolicy)({})),
      Layer.provideMerge(ServerSettingsService.layerTest()),
    );
    const memo = yield* Layer.makeMemoMap;
    const scope = yield* Effect.scope;
    const trackAgent = () => () => undefined;
    const early = yield* Layer.buildWithMemoMap(
      ProviderHostLive.layer.pipe(Layer.provide(dependencies)),
      memo,
      scope,
    );
    const hydrated = yield* Layer.buildWithMemoMap(
      providerHostLayer.pipe(
        Layer.provide(Layer.mock(PortScanner.PortDiscovery)({ trackAgent })),
        Layer.provide(dependencies),
      ),
      memo,
      scope,
    );
    expect(Context.get(early, ProviderHost.ProviderHost).trackAgent).toBeUndefined();
    expect(Context.get(hydrated, ProviderHost.ProviderHost).trackAgent).toBe(trackAgent);
  }),
);

const projectId = ProjectId.make("project-a");
const instanceId = ProviderInstanceId.make("codex_work");

effectIt.effect("reconciles the gateway even after the final model binding is removed", () =>
  Effect.gen(function* () {
    let reconciled = false;
    yield* materializeInstances(DEFAULT_SERVER_SETTINGS).pipe(
      Effect.provideService(ModelServiceGateway, {
        materialize: (_settings, instances) =>
          Effect.sync(() => {
            reconciled = true;
            return instances;
          }),
        handle: Effect.succeed(HttpServerResponse.empty()),
      }),
    );
    expect(reconciled).toBe(true);
  }),
);

function settingsWith(overrides: Partial<ServerSettings>): ServerSettings {
  return { ...DEFAULT_SERVER_SETTINGS, ...overrides };
}

describe("deriveProviderInstanceConfigMap", () => {
  it("gives every agent the global proxy, bypassing loopback, before its own variables", () => {
    const own = { name: "HTTPS_PROXY", value: "http://instance:9000", sensitive: false };
    const settings = settingsWith({
      agentProxyUrl: "http://proxy.lan:7890",
      agentNoProxy: "example.internal, .corp",
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), environment: [own] },
      },
    });

    const environment = deriveProviderInstanceConfigMap(settings)[instanceId]?.environment ?? [];
    const values = new Map(
      environment.slice(0, -1).map((variable) => [variable.name, variable.value]),
    );

    expect(environment.at(-1)).toEqual(own);
    for (const name of ["HTTP_PROXY", "https_proxy", "ALL_PROXY"]) {
      expect(values.get(name)).toBe("http://proxy.lan:7890");
    }
    expect(values.get("NO_PROXY")).toBe("localhost,127.0.0.1,::1,example.internal,.corp");
    expect(values.get("no_proxy")).toBe(values.get("NO_PROXY"));
    expect(
      deriveProviderInstanceConfigMap(
        settingsWith({ providerInstances: settings.providerInstances }),
      )[instanceId]?.environment,
    ).toEqual([own]);
  });

  it("turns a machine-disabled instance on when a project enables it", () => {
    const settings = settingsWith({
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: false },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: true } } },
      },
    });

    const merged = deriveProviderInstanceConfigMap(settings);

    expect(merged[instanceId]).toEqual({ driver: ProviderDriverKind.make("codex"), enabled: true });
  });

  it("clears a nested config.enabled:false flag when a project enables the instance", () => {
    const settings = settingsWith({
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("codex"),
          config: { enabled: false },
        },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: true } } },
      },
    });

    const merged = deriveProviderInstanceConfigMap(settings);

    expect(merged[instanceId]).toEqual({
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      config: { enabled: true },
    });
  });

  it("does not revive an instance a project override references but settings no longer configure", () => {
    const settings = settingsWith({
      providerInstances: {},
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: true } } },
      },
    });

    const merged = deriveProviderInstanceConfigMap(settings);

    expect(merged[instanceId]).toBeUndefined();
  });

  it("ignores a project override that disables an instance, leaving the machine's config in charge", () => {
    const settings = settingsWith({
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    });

    const merged = deriveProviderInstanceConfigMap(settings);

    expect(merged[instanceId]).toBe(settings.providerInstances[instanceId]);
  });

  it("does not hydrate a deleted default or revive it from a project override", () => {
    const codex = ProviderInstanceId.make("codex");
    const settings = settingsWith({
      providerInstances: {
        [codex]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      deletedDefaultProviderInstances: [codex],
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [codex]: { enabled: true } } },
      },
    });

    const merged = deriveProviderInstanceConfigMap(settings);

    expect(merged[codex]).toBeUndefined();
    expect(merged[ProviderInstanceId.make("claudeAgent")]).toBeUndefined();
  });

  it("creates no built-in instance the user did not configure", () => {
    expect(deriveProviderInstanceConfigMap(settingsWith({ providerInstances: {} }))).toEqual({});
  });

  it.each(["cursor", "cursorCli"])(
    "hydrates the %s default when a project enables it",
    (driver) => {
      const instance = ProviderInstanceId.make(driver);
      const settings = settingsWith({
        providerInstances: {},
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instance]: { enabled: true } } },
        },
      });

      expect(deriveProviderInstanceConfigMap(settings)).toEqual({
        [instance]: { driver: ProviderDriverKind.make(driver), enabled: true },
      });
    },
  );

  it("retains configured retired instances as disabled and never revives retired defaults", () => {
    const savedGrok = ProviderInstanceId.make("grok_work");
    const defaultGrok = ProviderInstanceId.make("grok");
    const existing = {
      driver: ProviderDriverKind.make("grok"),
      enabled: true,
      config: { binaryPath: "/configured" },
    };
    const settings = settingsWith({
      providerInstances: { [savedGrok]: existing },
      projectSettingsOverrides: {
        [projectId]: {
          providerInstances: { [savedGrok]: { enabled: true }, [defaultGrok]: { enabled: true } },
        },
      },
    });
    expect(deriveProviderInstanceConfigMap(settings)).toEqual({
      [savedGrok]: { ...existing, enabled: false },
    });
    expect(settings.providerInstances[savedGrok]).toBe(existing);
  });
});

describe("seedDevReplayInstance", () => {
  const seed = (devUrl: URL | undefined) =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      yield* seedDevReplayInstance().pipe(
        Effect.provideService(ServerConfig.ServerConfig, { ...config, devUrl }),
      );
      const settings = yield* ServerSettingsService;
      return (yield* settings.getSettings).providerInstances[DEV_REPLAY_INSTANCE_ID];
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-dev-replay-seed-" }),
          ServerSettingsService.layerTest({
            providerInstances: {
              [DEV_REPLAY_INSTANCE_ID]: {
                driver: ProviderDriverKind.make("acpRegistry"),
                displayName: "My replay",
                enabled: false,
                config: { source: "local", commandPath: "/old/node" },
              },
            },
          }),
        ).pipe(Layer.provideMerge(NodeServices.layer)),
      ),
    );

  effectIt.effect("leaves settings alone outside dev", () =>
    seed(undefined).pipe(
      Effect.map((instance) =>
        expect(instance?.config).toEqual({ source: "local", commandPath: "/old/node" }),
      ),
    ),
  );

  effectIt.effect("points a dev server at the replay agent and keeps user edits", () =>
    seed(new URL("http://localhost:5733")).pipe(
      Effect.map((instance) => {
        expect(instance?.displayName).toBe("My replay");
        expect(instance?.enabled).toBe(false);
        expect(instance?.config).toMatchObject({
          source: "local",
          commandArgs: [expect.stringMatching(/scripts[/\\]dev-replay-agent\.ts$/)],
        });
      }),
    ),
  );
});

describe("layerSettingsWatcher", () => {
  const provider = (label: string) => ({
    [SecretProviderId.make("personal")]: {
      kind: SecretProviderKind.make("one_password"),
      label,
      config: { account: "my" },
    },
  });

  const watch = (initial: ServerSettings | undefined) =>
    Effect.gen(function* () {
      const changes = yield* Queue.unbounded<ServerSettings>();
      const reconciled = yield* Queue.unbounded<void>();
      let reloads = 0;
      let materializations = 0;
      const mutator = Layer.succeed(ProviderInstanceRegistryMutator, {
        rebuild: () => Effect.void,
        reconcile: () => Queue.offer(reconciled, undefined),
        reloadSecrets: () => Effect.sync(() => void reloads++),
      });
      yield* Layer.build(
        layerSettingsWatcher(Stream.fromQueue(changes), initial).pipe(
          Layer.provide(mutator),
          Layer.provide(
            Layer.succeed(ModelServiceGateway, {
              materialize: (_settings, instances) =>
                Effect.sync(() => {
                  materializations++;
                  return instances;
                }),
              handle: Effect.succeed(HttpServerResponse.empty()),
            }),
          ),
        ),
      );
      return {
        reloads: () => reloads,
        materializations: () => materializations,
        change: (settings: ServerSettings) =>
          Queue.offerAll(changes, [settings, settings]).pipe(
            Effect.andThen(Queue.take(reconciled)),
            Effect.andThen(Queue.take(reconciled)),
          ),
      };
    });

  effectIt.effect(
    "retries unreadable secrets when a secret provider changes, not when it is renamed",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const { reloads, change, materializations } = yield* watch(yield* settings.getSettings);

        yield* change(yield* settings.updateSettings({ secretProviders: provider("Personal") }));
        expect(reloads()).toBe(1);

        yield* change(yield* settings.updateSettings({ secretProviders: provider("Renamed") }));
        expect(reloads()).toBe(1);

        yield* change(
          yield* settings.updateSettings({
            secretProviders: {
              [SecretProviderId.make("personal")]: {
                ...provider("Renamed")[SecretProviderId.make("personal")]!,
                config: { account: "corrected" },
              },
            },
          }),
        );
        expect(reloads()).toBe(2);
        expect(materializations()).toBe(6);
      }).pipe(Effect.scoped, Effect.provide(ServerSettingsService.layerTest())),
  );

  effectIt.effect(
    "compares a change queued during startup with the settings the registry started from",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const started = yield* settings.getSettings;
        const saved = yield* settings.updateSettings({ secretProviders: provider("Personal") });
        const { reloads, change } = yield* watch(started);

        yield* change(saved);

        expect(reloads()).toBe(1);
      }).pipe(Effect.scoped, Effect.provide(ServerSettingsService.layerTest())),
  );
});
