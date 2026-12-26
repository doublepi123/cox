import {
  HttpQuotaResponse,
  ModelServiceChannelId,
  ModelServiceError,
  ModelServicePluginChannel,
  ModelServicePluginChannelQuota,
  type ModelServiceModel,
  type ModelServicePluginManifest,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { assertPluginUrl } from "./pluginRouting.ts";

const CHANNEL_TTL_MS = 60_000;
const QUOTA_TTL_MS = 5 * 60_000;
const decodeChannels = Schema.decodeUnknownEffect(
  Schema.Struct({ channels: Schema.Array(ModelServicePluginChannel) }),
);
const decodeAccounts = Schema.decodeUnknownEffect(HttpQuotaResponse);
const decodeUsage = Schema.decodeUnknownEffect(
  Schema.Struct({
    ...HttpQuotaResponse.fields,
    channels: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          id: ModelServiceChannelId,
          quota: Schema.optionalKey(ModelServicePluginChannelQuota),
          ...ModelServicePluginChannelQuota.fields,
        }),
      ),
    ),
  }),
);

const invalid = (what: string) =>
  Effect.fail(
    new ModelServiceError({ detail: `The plugin returned invalid ${what}.`, status: 502 }),
  );

type Quota = ModelServicePluginChannelQuota;
type Reading = { quota: Quota; at: number };

function validQuota(quota: Quota) {
  const { usedPercent, updatedAt, resetsAt, poolId } = quota;
  return (
    (usedPercent === undefined || (usedPercent >= 0 && usedPercent <= 100)) &&
    (updatedAt === undefined || Number.isFinite(Date.parse(updatedAt))) &&
    (resetsAt === undefined || Number.isFinite(Date.parse(resetsAt))) &&
    (poolId === undefined || !!poolId.trim())
  );
}

function fresh(quota: Quota, received: number, now: number): Reading | undefined {
  const at = quota.updatedAt === undefined ? received : Date.parse(quota.updatedAt);
  if (
    at > now + CHANNEL_TTL_MS ||
    now - at >= QUOTA_TTL_MS ||
    (quota.resetsAt !== undefined && Date.parse(quota.resetsAt) <= now)
  )
    return undefined;
  return { quota, at };
}

function withQuotas(
  channels: readonly ModelServicePluginChannel[],
  received: number,
  usage: ReadonlyMap<string, Reading>,
  now: number,
): readonly ModelServicePluginChannel[] {
  const pools = new Map<string, Reading>();
  const readings = channels.map(({ id, quota }) => {
    const base = quota && fresh(quota, received, now);
    const snapshot = usage.get(id);
    const update = snapshot && fresh(snapshot.quota, snapshot.at, now);
    const latest = update && (!base?.quota.updatedAt || update.at >= base.at) ? update : base;
    const poolId = latest?.quota.poolId ?? quota?.poolId;
    if (poolId && latest) {
      const current = pools.get(poolId);
      const at = latest === base && !quota?.updatedAt ? -Infinity : latest.at;
      if (!current || at > current.at || (latest === update && at === current.at))
        pools.set(poolId, { quota: latest.quota, at });
    }
    return { latest, poolId };
  });
  return channels.map((raw, index) => {
    const { quota: _, cooldownUntil: _cooldown, ...channel } = raw;
    const { latest, poolId } = readings[index]!;
    const reading = poolId ? pools.get(poolId) : latest;
    if (!reading) return channel;
    const { overageAllowed: _sharedPermission, ...shared } = reading.quota;
    const overageAllowed = latest?.quota.overageAllowed;
    return {
      ...channel,
      quota: {
        ...shared,
        ...(poolId ? { poolId } : {}),
        ...(overageAllowed !== undefined ? { overageAllowed } : {}),
      },
    };
  });
}

export function makePluginChannels(
  manifest: ModelServicePluginManifest,
  discover: () => Effect.Effect<unknown, ModelServiceError>,
) {
  const lock = Semaphore.makeUnsafe(1);
  let cached: { channels: readonly ModelServicePluginChannel[]; received: number } | undefined;
  let usage = new Map<string, Reading>();
  const load = (refresh: boolean) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        if (!refresh && cached && now - cached.received < CHANNEL_TTL_MS)
          return withQuotas(cached.channels, cached.received, usage, now);
        cached = undefined;
        const { channels } = yield* decodeChannels(yield* discover()).pipe(
          Effect.catch(() => invalid("channels")),
        );
        const ids = new Set<string>();
        for (const channel of channels) {
          const { id, name, models, baseUrl, defaultPriority, quota } = channel;
          if (
            ids.has(id) ||
            !name.trim() ||
            (defaultPriority !== undefined &&
              (!Number.isInteger(defaultPriority) ||
                defaultPriority < 0 ||
                defaultPriority > 9999)) ||
            (quota && !validQuota(quota)) ||
            new Set(models.map((model) => model.id)).size !== models.length
          )
            return yield* invalid("channel metadata");
          ids.add(id);
          if (baseUrl !== undefined) yield* assertPluginUrl(manifest, baseUrl);
          for (const model of models)
            if (model.baseUrl !== undefined) yield* assertPluginUrl(manifest, model.baseUrl);
        }
        const received = yield* Clock.currentTimeMillis;
        cached = { channels, received };
        return withQuotas(channels, received, usage, received);
      }),
    );

  const recordUsage = Effect.fn("recordChannelUsage")(function* (raw: unknown) {
    if (!manifest.capabilities.includes("channels.discover"))
      return yield* decodeAccounts(raw).pipe(Effect.catch(() => invalid("usage result")));
    const { channels, ...response } = yield* decodeUsage(raw).pipe(
      Effect.catch(() => invalid("usage result")),
    );
    if (channels) {
      const now = yield* Clock.currentTimeMillis;
      const next = new Map<string, Reading>();
      const ids = new Set<string>();
      for (const { id, quota, ...flat } of channels) {
        const value = quota ?? flat;
        if (ids.has(id) || !validQuota(value) || !Object.keys(value).length)
          return yield* invalid("channel usage");
        ids.add(id);
        const reading = fresh(value, now, now);
        const previous = usage.get(id);
        if (previous && (!reading || previous.at > reading.at)) next.set(id, previous);
        else if (reading) next.set(id, reading);
      }
      usage = next;
    }
    return response;
  });
  return { load, recordUsage };
}

export function channelModels(channels: readonly ModelServicePluginChannel[]) {
  const catalog = new Map<string, ModelServiceModel>();
  for (const channel of channels) {
    for (const { baseUrl: _, ...model } of channel.models) {
      const prior = catalog.get(model.id);
      if (!prior) catalog.set(model.id, model);
      else {
        const { protocols, ...merged } = prior;
        catalog.set(model.id, {
          ...merged,
          available: prior.available !== false || model.available !== false,
          supportsTools: prior.supportsTools !== false || model.supportsTools !== false,
          ...(protocols && model.protocols
            ? { protocols: [...new Set([...protocols, ...model.protocols])] }
            : {}),
        });
      }
    }
  }
  return [...catalog.values()];
}
