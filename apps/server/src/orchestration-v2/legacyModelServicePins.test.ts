import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ModelServiceConfig,
  ModelServiceId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelServiceBinding,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  modelServiceQualifiedId,
  modelServiceRouteCandidates,
  resolveModelServiceSelectionTarget,
} from "@t3tools/shared/modelServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import {
  makeProviderCredentialFingerprint,
  sameProviderCredentialFingerprint,
} from "../provider/providerCredentialGeneration.ts";
import { pinLegacyThreadModels, preserveLegacyPin } from "./legacyModelServicePins.ts";

const instanceId = ProviderInstanceId.make("test-omp");
const a = { serviceId: ModelServiceId.make("primary"), modelIds: [] };
const b = { serviceId: ModelServiceId.make("backup"), modelIds: [] };
const ref = { serviceId: a.serviceId, modelId: "gpt-5" };
const service = Schema.decodeSync(ModelServiceConfig)({
  name: "Test",
  baseUrl: "https://test.invalid/v1",
  protocol: "openai-chat",
  models: [{ id: ref.modelId }, { id: "other" }],
});
const settings = (modelService: ModelServiceBinding): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  modelServices: { [a.serviceId]: service, [b.serviceId]: service },
  providerInstances: {
    [instanceId]: { driver: ProviderDriverKind.make("omp"), modelService, config: {} },
  },
});
const legacy: ModelServiceBinding = {
  modelIds: [],
  sources: [a, b],
  legacyAliases: [{ id: ref.modelId, model: ref }],
};
const logical: ModelServiceBinding = { modelIds: [], sources: [b, a], routingMode: "model" };
const raw = { instanceId, model: "cox/gpt-5:high" };
const pin = { instanceId, model: `cox/${modelServiceQualifiedId(ref)}:high` };

describe("legacy model service selection upgrades", () => {
  for (const previous of [a, legacy]) {
    const kind = "sources" in previous ? "aliased" : "single-source";
    it.effect(`pins ${kind} raw IDs in projections and replay`, () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const payload = JSON.stringify({ modelSelection: raw, title: "old thread" });
        const tables = ["orchestration_v2_projection_threads", "orchestration_v2_projection_runs"];
        for (const table of tables) {
          yield* sql`CREATE TABLE ${sql(table)} (payload_json TEXT)`;
          yield* sql`INSERT INTO ${sql(table)} VALUES (${payload})`;
        }
        yield* sql`CREATE TABLE orchestration_events (
          application_event_version INTEGER, aggregate_kind TEXT, event_type TEXT, payload_json TEXT
        )`;
        yield* sql`INSERT INTO orchestration_events VALUES
          (2, 'thread', 'thread.created', ${payload}), (2, 'thread', 'run.updated', ${payload}),
          (1, 'thread', 'thread.created', ${payload})`;
        const before = settings(previous);
        const after = settings(logical);
        const failed = yield* pinLegacyThreadModels(sql, before, after, Effect.fail("write")).pipe(
          Effect.flip,
        );
        assert.equal(failed, "write");
        const original = yield* sql<{ payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_projection_threads
        `;
        assert.equal(original[0]?.payload_json, payload);
        yield* pinLegacyThreadModels(sql, before, after, Effect.void);
        const expected = JSON.stringify({ modelSelection: pin, title: "old thread" });
        for (const table of tables) {
          const rows = yield* sql<{ payload_json: string }>`SELECT * FROM ${sql(table)}`;
          assert.equal(rows[0]?.payload_json, expected);
        }
        const events = yield* sql<{ payload_json: string }>`
          SELECT payload_json FROM orchestration_events ORDER BY rowid
        `;
        assert.deepEqual(
          events.map((row) => row.payload_json),
          [expected, expected, payload],
        );
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
    );
  }

  it("does not unpin stale sends or switch a revoked selection to the next service", () => {
    const upgraded = settings(logical);
    const revoked = settings({ ...logical, sources: [b] });
    assert.deepEqual(preserveLegacyPin(upgraded, pin, raw), pin);
    assert.deepEqual(preserveLegacyPin(revoked, pin, raw), pin);
    assert.isUndefined(resolveModelServiceSelectionTarget(revoked, pin));
    assert.deepEqual(resolveModelServiceSelectionTarget(upgraded, pin)?.ref, ref);
    assert.deepEqual(
      modelServiceRouteCandidates(
        upgraded.modelServices,
        logical,
        modelServiceQualifiedId(ref),
      ).map((target) => target.ref),
      [ref],
    );
    assert.deepEqual(preserveLegacyPin(upgraded, raw, raw), raw);
    assert.equal(resolveModelServiceSelectionTarget(upgraded, raw)?.ref.serviceId, b.serviceId);
  });

  it("invalidates the live provider credential on upgrade even with the same sources", () => {
    const fingerprint = (binding: ModelServiceBinding) =>
      makeProviderCredentialFingerprint(settings(binding).providerInstances[instanceId]!, true, {
        environment: [],
        config: [],
      });
    assert.isFalse(sameProviderCredentialFingerprint(fingerprint(legacy), fingerprint(logical)));
    assert.isTrue(
      sameProviderCredentialFingerprint(
        fingerprint(legacy),
        fingerprint({ ...legacy, routingMode: "legacy" }),
      ),
    );
  });
});
