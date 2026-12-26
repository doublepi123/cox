import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Settings from "../serverSettings.ts";
import * as ProviderAutoUpdate from "./ProviderAutoUpdate.ts";
import * as ProviderMaintenanceRunner from "./providerMaintenanceRunner.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const driver = ProviderDriverKind.make("nativeCli");
const instanceId = ProviderInstanceId.make("nativeCli");

const providerBehindLatest = (finishedAt: string | null): ServerProvider =>
  ({
    instanceId,
    driver,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-22T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    versionAdvisory: {
      status: "behind_latest",
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      updateCommand: null,
      canUpdate: true,
      checkedAt: "2026-12-22T00:00:00.000Z",
      message: null,
    },
    ...(finishedAt === null
      ? {}
      : {
          updateState: {
            status: "succeeded",
            startedAt: "2026-12-22T00:00:00.000Z",
            finishedAt,
            message: "updated",
            output: null,
          },
        }),
  }) as never;

describe("ProviderAutoUpdate", () => {
  it.effect("a release's one-day wait survives a server restart", () => {
    const installed: string[] = [];
    return Effect.gen(function* () {
      const state = yield* Ref.make({ provider: providerBehindLatest(null) });
      let updates = 0;
      const registry = {
        refresh: () => Effect.succeed([{ instanceId }]),
        getProviders: Ref.get(state).pipe(Effect.map(({ provider }) => [provider])),
        getProviderMaintenanceCapabilitiesForInstance: () =>
          Effect.succeed({
            update: { lockKey: "native-agent", executable: "native-agent", args: ["update"] },
          }),
      };
      const runner = {
        updateProvider: () =>
          Effect.gen(function* () {
            updates += 1;
            installed.push("native-agent");
            yield* Ref.set(state, {
              provider: providerBehindLatest(`2026-12-22T00:00:00.000Z#${updates}`),
            });
            return { providers: [providerBehindLatest("ok")] } as never;
          }),
      };
      const layer = Layer.mergeAll(
        SqlitePersistence.layerMemory,
        Settings.ServerSettingsService.layerTest({
          autoUpdateProviders: true,
          enableProviderUpdateChecks: true,
        }),
        Layer.succeed(ProviderRegistry.ProviderRegistry, registry as never),
        Layer.succeed(ProviderMaintenanceRunner.ProviderMaintenanceRunner, runner as never),
      );
      yield* Effect.gen(function* () {
        yield* ProviderAutoUpdate.sweep(Effect.succeed(false));
        assert.deepStrictEqual(installed, []);
        yield* TestClock.adjust("1 day");
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO orchestration_v2_projection_runs (
            run_id, thread_id, ordinal, provider, status, requested_at, payload_json
          ) VALUES (
            'queued', 'thread', 1, 'codex', 'queued', '2026-12-22T00:00:00.000Z', '{}'
          )
        `;
        yield* ProviderAutoUpdate.sweep(Effect.succeed(false));
        assert.deepStrictEqual(installed, []);
        yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json = '{"queueHeld":true}' WHERE run_id = 'queued'`;
        yield* ProviderAutoUpdate.sweep(Effect.succeed(false));
        assert.deepStrictEqual(installed, ["native-agent"]);
      }).pipe(Effect.provide(layer));
    });
  });
});
