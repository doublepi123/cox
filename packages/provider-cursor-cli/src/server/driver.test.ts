import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import {
  createProviderVersionAdvisory,
  resolveLatestProviderVersion,
} from "@t3tools/provider-core/server/maintenanceResolver";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { CURSOR_CLI_DRIVER_KIND } from "./acpSupport.ts";
import { CursorCliDriver, migrateDefaultGrokBinaryPath } from "./driver.ts";
import { withoutAmbientGrokSettings } from "./grokEnvironment.ts";
import { GROK_BUILD_STABLE_FEEDS } from "./grokBuildArtifacts.ts";

const LATEST = "2.10.1";
const INSTALLED = "2.9.10";

const layerTest = TestProviderHost.layer({ runBackgroundWork: false }).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(ProviderLatestVersions.layer),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        GROK_BUILD_STABLE_FEEDS.some(
          (feed) => request.url === `${feed}/latest` || request.url === `${feed}/latest-windows`,
        )
          ? Effect.succeed(HttpClientResponse.fromWeb(request, new Response(LATEST + "\n")))
          : Effect.die(`Unexpected request to ${request.url}`),
      ),
    ),
  ),
);

const noSpawner = ChildProcessSpawner.make(() =>
  Effect.die("Resolving Cursor CLI maintenance must not spawn a process"),
);

it.layer(layerTest)("Grok Build driver maintenance", (it) => {
  it.effect("never schedules the generic updater on a system-wide binary", () =>
    Effect.gen(function* () {
      const instance = yield* CursorCliDriver.create({
        instanceId: ProviderInstanceId.make("custom-grok-build"),
        displayName: "My Grok Build",
        enabled: false,
        environment: [],
        config: { ...CursorCliDriver.defaultConfig(), binaryPath: "/some/custom/grok" },
      });
      const capabilities = yield* instance.snapshot.resolveMaintenance();
      expect(capabilities.update).toBeNull();
      const latestVersion = yield* resolveLatestProviderVersion(capabilities);
      expect(latestVersion).toBe(LATEST);
      expect(
        createProviderVersionAdvisory({
          driver: CURSOR_CLI_DRIVER_KIND,
          currentVersion: INSTALLED,
          latestVersion,
          maintenanceCapabilities: capabilities,
        }),
      ).toMatchObject({ status: "behind_latest", canUpdate: false });
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, noSpawner),
      Effect.scoped,
    ),
  );

  it.effect("keeps the driver identity and normalizes only the old default", () =>
    Effect.sync(() => {
      expect(CursorCliDriver.driverKind).toBe("cursorCli");
      expect(CursorCliDriver.metadata.displayName).toBe("Grok Build");
      expect(CursorCliDriver.defaultConfig()).toMatchObject({
        binaryPath: "grok",
        autoUpdate: false,
      });
      expect(migrateDefaultGrokBinaryPath("cursor-agent")).toBe("grok");
      expect(migrateDefaultGrokBinaryPath("/some/custom/cursor-agent")).toBe(
        "/some/custom/cursor-agent",
      );
    }),
  );
});

it.effect("does not pick up the retired Grok account or endpoints from host defaults", () =>
  Effect.sync(() => {
    expect(
      withoutAmbientGrokSettings({
        xai_api_key: "synthetic-host-key",
        GROK_HOME: "old-grok-home",
        grok_auth_path: "old-grok-auth",
        GROK_MODELS_BASE_URL: "https://example.invalid/old-models",
        GROK_XAI_API_BASE_URL: "https://example.invalid/old-api",
        PATH: "/bin",
      }),
    ).toEqual({ PATH: "/bin" });
  }),
);
