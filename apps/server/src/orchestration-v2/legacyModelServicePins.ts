import { ProviderInstanceId, type ModelSelection, type ServerSettings } from "@t3tools/contracts";
import {
  isModelServiceSelection,
  modelServiceLogicalId,
  modelServiceModelSlug,
  modelServiceQualifiedId,
  resolveModelServiceSelectionTarget,
} from "@t3tools/shared/modelServices";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

const encodePins = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export function preserveLegacyPin(
  settings: ServerSettings,
  saved: ModelSelection,
  requested: ModelSelection,
): ModelSelection {
  if (saved.instanceId !== requested.instanceId || saved.model === requested.model)
    return requested;
  const instance = settings.providerInstances[saved.instanceId];
  if (
    instance?.modelService?.routingMode !== "model" ||
    !isModelServiceSelection(undefined, instance.driver, saved.model) ||
    isModelServiceSelection(undefined, instance.driver, requested.model)
  )
    return requested;
  const pinned = resolveModelServiceSelectionTarget(settings, saved);
  if (pinned) {
    const logical = modelServiceModelSlug(
      instance.driver,
      modelServiceLogicalId(instance.modelService, pinned.ref),
    );
    if (
      requested.model !== logical &&
      !(instance.driver === "omp" && requested.model.startsWith(`${logical}:`))
    )
      return requested;
  }
  return { ...requested, model: saved.model };
}

export const pinLegacyThreadModels = Effect.fn("pinLegacyThreadModels")(function* <E>(
  sql: SqlClient.SqlClient,
  previous: ServerSettings,
  next: ServerSettings,
  write: Effect.Effect<void, E>,
) {
  const upgrades = Object.keys(previous.providerInstances).filter((key) => {
    const id = ProviderInstanceId.make(key);
    const binding = previous.providerInstances[id]?.modelService;
    return (
      binding &&
      binding.routingMode !== "model" &&
      next.providerInstances[id]?.modelService?.routingMode === "model"
    );
  });
  if (!upgrades.length) return yield* write;
  const migrate = Effect.gen(function* () {
    const tables = [
      "orchestration_v2_projection_threads",
      "orchestration_v2_projection_runs",
      "orchestration_events",
    ];
    for (const table of tables) {
      const scope =
        table === "orchestration_events"
          ? sql`application_event_version = 2 AND aggregate_kind = 'thread'
              AND (event_type LIKE 'thread.%' OR event_type IN ('run.created', 'run.updated'))`
          : sql`1`;
      const instanceId = sql`coalesce(json_extract(payload_json, '$.modelSelection.instanceId'),
                                     json_extract(payload_json, '$.modelSelection.provider'))`;
      const models = yield* sql<{ instanceId: ProviderInstanceId; model: string }>`
        SELECT DISTINCT ${instanceId} AS instanceId,
                        json_extract(payload_json, '$.modelSelection.model') AS model
        FROM ${sql(table)}
        WHERE ${scope}
          AND ${instanceId} IN ${sql.in(upgrades)}
          AND json_type(payload_json, '$.modelSelection.model') = 'text'
      `;
      const pins = models.flatMap((selection) => {
        const instance = previous.providerInstances[selection.instanceId]!;
        if (isModelServiceSelection(undefined, instance.driver, selection.model)) return [];
        const prefix = modelServiceModelSlug(instance.driver, "");
        if (!selection.model.startsWith(prefix)) return [];
        const target = resolveModelServiceSelectionTarget(previous, selection);
        const raw = selection.model.slice(prefix.length);
        const binding = instance.modelService!;
        const ref =
          target?.ref ??
          binding.legacyAliases?.find((alias) => alias.id === raw)?.model ??
          (binding.serviceId && { serviceId: binding.serviceId, modelId: raw });
        if (!ref) return [];
        const suffix =
          target && instance.driver === "omp" && raw.startsWith(`${target.id}:`)
            ? raw.slice(target.id.length)
            : "";
        const qualified = prefix + modelServiceQualifiedId(ref) + suffix;
        return qualified === selection.model ? [] : [{ ...selection, qualified }];
      });
      if (!pins.length) continue;
      yield* sql`
        UPDATE ${sql(table)}
        SET payload_json = json_set(payload_json, '$.modelSelection.model',
                                    json_extract(pin.value, '$.qualified'))
        FROM json_each(${encodePins(pins)}) AS pin
        WHERE ${scope}
          AND ${instanceId} = json_extract(pin.value, '$.instanceId')
          AND json_extract(payload_json, '$.modelSelection.model') = json_extract(pin.value, '$.model')
      `;
    }
  });
  yield* sql.withTransaction(migrate.pipe(Effect.andThen(write)));
});
