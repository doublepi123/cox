import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import { forkParked } from "../serverActivation.ts";
import * as Settings from "../serverSettings.ts";
import * as ProviderInstallationGate from "./ProviderInstallationGate.ts";
import { machineHasWork, workLease } from "./providerMaintenanceCommandCoordinator.ts";
import * as ProviderMaintenanceRunner from "./providerMaintenanceRunner.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const DAY_MS = 86_400_000;

const hasProviderWork = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly active: number }>`
    SELECT (
      EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs
        WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
          AND NOT (status = 'queued' AND json_valid(payload_json)
            AND json_extract(payload_json, '$.queueHeld') IS 1)
      )
      OR EXISTS (
        SELECT 1 FROM orchestration_v2_projection_provider_threads AS provider_thread
        WHERE (CASE WHEN json_valid(provider_thread.payload_json)
               THEN json_array_length(provider_thread.payload_json, '$.pendingBackgroundTasks') > 0
               ELSE 0 END)
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_threads AS owner
            WHERE owner.thread_id = provider_thread.thread_id AND owner.deleted_at IS NOT NULL
          )
          AND EXISTS (
            SELECT 1 FROM json_each(
              CASE WHEN json_valid(provider_thread.payload_json)
              THEN provider_thread.payload_json ELSE '{}' END,
              '$.pendingBackgroundTasks'
            ) AS task
            WHERE json_extract(task.value, '$.awaited') = 1
              OR json_extract(task.value, '$.kind') IN ('subagent', 'background_task')
          )
      )
    ) AS active
  `.pipe(NodeSqliteClient.readOnly);
  return rows[0]?.active === 1;
});

export const sweep = Effect.fn("ProviderAutoUpdate.sweep")(function* (
  machineBusy: Effect.Effect<boolean>,
) {
  const settings = yield* Settings.ServerSettingsService;
  const sql = yield* SqlClient.SqlClient;
  const isEligible = Effect.gen(function* () {
    const current = yield* settings.getSettings;
    return (
      current.autoUpdateProviders &&
      current.enableProviderUpdateChecks &&
      !(yield* hasProviderWork.pipe(Effect.provideService(SqlClient.SqlClient, sql))) &&
      !(yield* machineBusy)
    );
  }).pipe(Effect.orElseSucceed(() => false));
  if (!(yield* isEligible)) return;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const runner = yield* ProviderMaintenanceRunner.ProviderMaintenanceRunner;
  const now = yield* Clock.currentTimeMillis;
  const skippedInstallations = new Set<string>();
  for (const { instanceId } of yield* registry.refresh()) {
    const next = (yield* registry.getProviders).find(
      (provider) => provider.instanceId === instanceId,
    );
    const latest = next?.versionAdvisory?.latestVersion;
    const compatibility = next?.compatibilityAdvisory?.latestVersionStatus;
    if (
      !next?.enabled ||
      next.versionAdvisory?.status !== "behind_latest" ||
      !next.versionAdvisory.canUpdate ||
      !latest
    )
      continue;
    const installation =
      ProviderMaintenanceRunner.installationTargetKey(
        next.driver,
        yield* registry.getProviderMaintenanceCapabilitiesForInstance(instanceId, next.driver),
      ) ?? instanceId;
    if (compatibility === "broken" || compatibility === "unsupported") {
      yield* sql`DELETE FROM provider_auto_update_releases WHERE installation = ${installation}`;
      continue;
    }
    if (skippedInstallations.has(installation)) continue;
    // Compatibility ranges are open-ended, so a release must stay the latest for a day before it
    // is installed: one pulled or marked broken in that time never is. Whenever the latest release
    // changes, or comes back, its day starts again. A failed install is retried once, a day later.
    // Stored, because a server that is closed every day never runs for a whole day.
    let [release] = yield* sql<{ version: string; installAt: number; attempts: number }>`
      SELECT version, install_at AS "installAt", attempts
      FROM provider_auto_update_releases WHERE installation = ${installation}`;
    if (release?.version !== latest) {
      release = { version: latest, installAt: now + DAY_MS, attempts: 0 };
      yield* sql`
        INSERT OR REPLACE INTO provider_auto_update_releases
          (installation, version, install_at, attempts)
        VALUES (${installation}, ${latest}, ${release.installAt}, 0)`;
    }
    if (now < release.installAt || release.attempts >= 2) continue;
    if (!(yield* isEligible)) return;
    const finishedAt = next.updateState?.finishedAt;
    yield* runner
      .updateProvider({
        provider: next.driver,
        instanceId,
        dropIfBusy: true,
        canStart: (version) =>
          version === null || version.replace(/^v/, "") === latest.replace(/^v/, "")
            ? isEligible
            : Effect.succeed(false),
      })
      .pipe(Effect.ignore);
    const after = (yield* registry.getProviders).find(
      (provider) => provider.instanceId === instanceId,
    );
    if (after?.updateState?.finishedAt !== finishedAt) {
      yield* sql`
        UPDATE provider_auto_update_releases
        SET attempts = attempts + 1, install_at = ${now + DAY_MS}
        WHERE installation = ${installation}`;
    } else {
      skippedInstallations.add(installation);
    }
  }
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const publishWork = Effect.forever(
      hasProviderWork.pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.flatMap((busy) =>
          busy
            ? Effect.scoped(
                Effect.gen(function* () {
                  yield* workLease(undefined);
                  while (
                    yield* hasProviderWork.pipe(Effect.provideService(SqlClient.SqlClient, sql))
                  ) {
                    yield* Effect.sleep("5 seconds");
                  }
                }),
              )
            : Effect.sleep("5 seconds"),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not publish provider work lease", { cause }).pipe(
            Effect.andThen(Effect.sleep("1 minute")),
          ),
        ),
      ),
    ).pipe(forkParked);
    yield* publishWork;
    // The first pass waits out startup's provider probes; later ones run every 30 minutes.
    const sweepPeriodically = Effect.sleep("5 minutes").pipe(
      Effect.andThen(
        Effect.forever(
          sweep(machineHasWork(undefined)).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Provider auto-update failed", { cause }),
            ),
            Effect.andThen(Effect.sleep("30 minutes")),
          ),
        ),
      ),
      forkParked,
    );
    yield* sweepPeriodically;
  }),
);
