import type { OpenCodeClient } from "@opencode/client/effect";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import { openCodePrice, type OpenCode2Model } from "./status.ts";

// Cold catalogs take seconds; model reads already retry empty catalogs.
const PROVIDER_NAME_TIMEOUT = "3 seconds";
const DEFAULT_MODEL_TIMEOUT = "1 second";

/** Provider names are optional decoration; bound their read so models cannot stall. */
export const loadOpenCode2Catalog = (
  client: OpenCodeClient,
  directory: string,
): Effect.Effect<ReadonlyArray<OpenCode2Model>, OpenCodeRuntime.OpenCodeRuntimeError> => {
  const location = { directory };
  const readDefaultModel = client.model.default({ location }).pipe(
    Effect.map((result) => result.data),
    Effect.timeout(DEFAULT_MODEL_TIMEOUT),
    Effect.orElseSucceed(() => undefined),
  );
  return Effect.all(
    {
      models: client.model.list({ location }),
      providers: client.provider
        .list({ location })
        .pipe(Effect.timeout(PROVIDER_NAME_TIMEOUT), Effect.option),
      defaultModel: readDefaultModel,
    },
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map(({ models, providers, defaultModel }) => {
      const providerNames = new Map(
        (Option.getOrUndefined(providers)?.data ?? []).map((provider) => [
          provider.id,
          provider.name,
        ]),
      );
      return models.data.map((model) => {
        const providerName = providerNames.get(model.providerID);
        const baseCost = model.cost.find((cost) => cost.tier === undefined);
        return {
          providerID: model.providerID,
          id: model.id,
          name: model.name,
          ...(providerName ? { providerName } : {}),
          variants: model.variants.map((variant) => ({ id: variant.id })),
          family: model.family,
          released: model.time.released,
          deprecated: model.status === "deprecated",
          ...(baseCost ? { price: openCodePrice(baseCost) } : {}),
          ...(model.providerID === defaultModel?.providerID && model.id === defaultModel.id
            ? { isDefault: true }
            : {}),
        };
      });
    }),
    Effect.mapError(
      (cause) =>
        new OpenCodeRuntime.OpenCodeRuntimeError({
          operation: "model.list",
          detail: "The OpenCode server could not list its models.",
          cause,
        }),
    ),
  );
};
