import type {
  ModelServiceChannelOverride,
  ModelServiceConfig,
  ModelServicePluginAuthSummary,
  ModelServicePluginChannel,
  ModelServicePluginChannelQuota,
} from "@t3tools/contracts";

export type {
  ModelServiceChannelOverride,
  ModelServicePluginChannel,
  ModelServiceSchedulingPolicy,
  ModelServiceStaticChannel,
} from "@t3tools/contracts";

export const MODEL_SERVICE_CHANNEL_MASK = "\u2022".repeat(6);
export const DEFAULT_MODEL_SERVICE_STICKY_TTL_MS = 1_800_000;
export const DEFAULT_MODEL_SERVICE_CHANNEL_PRIORITY = 100;

export type ModelServiceChannelQuota = ModelServicePluginChannelQuota;
export type ModelServiceChannelHealth = Pick<ModelServicePluginChannel, "quota" | "cooldownUntil">;
export type ModelServiceChannelSummary = ModelServicePluginAuthSummary;

export type ModelServiceChannelsValue = Pick<
  ModelServiceConfig,
  "schedulingPolicy" | "stickyTtlMs" | "quotaThreshold" | "channelOverrides" | "staticChannels"
>;

export function createModelServiceChannelId(
  name: string,
  existingIds: ReadonlySet<string> | readonly string[],
): string {
  const existing = existingIds instanceof Set ? existingIds : new Set(existingIds);
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  const base = slug || "channel";
  if (!existing.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const ending = `-${suffix}`;
    const candidate = `${base.slice(0, 48 - ending.length)}${ending}`;
    if (!existing.has(candidate)) return candidate;
  }
}

function updatedOverride(
  overrides: Readonly<Record<string, ModelServiceChannelOverride>>,
  id: string,
  patch: ModelServiceChannelOverride,
): Record<string, ModelServiceChannelOverride> {
  const next = { ...overrides };
  const override = { ...next[id] };
  if (patch.enabled !== undefined) override.enabled = patch.enabled;
  if (patch.priority !== undefined) override.priority = patch.priority;
  next[id] = override;
  return next;
}

export function updateModelServiceChannelOverride(
  value: ModelServiceChannelsValue,
  id: string,
  patch: ModelServiceChannelOverride,
): ModelServiceChannelsValue {
  return {
    ...value,
    channelOverrides: updatedOverride(value.channelOverrides ?? {}, id, patch),
  };
}

export function applyModelServiceChannelTier(
  value: ModelServiceChannelsValue,
  ids: readonly string[],
  priority: number,
): ModelServiceChannelsValue {
  let overrides = { ...value.channelOverrides };
  for (const id of ids) overrides = updatedOverride(overrides, id, { priority });
  return { ...value, channelOverrides: overrides };
}

export function adjacentModelServiceChannelTier(
  ordered: readonly { readonly id: string; readonly priority: number }[],
  from: number,
  direction: -1 | 1,
): number | undefined {
  const current = ordered[from];
  if (!current) return undefined;
  const candidate = ordered[from + direction];
  return candidate && candidate.priority !== current.priority ? candidate.priority : undefined;
}

export function reorderModelServiceChannels(
  value: ModelServiceChannelsValue,
  ordered: readonly { readonly id: string; readonly priority: number }[],
  from: number,
  direction: -1 | 1,
): ModelServiceChannelsValue {
  const current = ordered[from];
  const priority = adjacentModelServiceChannelTier(ordered, from, direction);
  if (!current || priority === undefined) return value;
  const target = ordered[from + direction];
  if (!target) return value;
  const currentPriority = current.priority;
  let overrides = updatedOverride(value.channelOverrides ?? {}, current.id, {
    priority: target.priority,
  });
  overrides = updatedOverride(overrides, target.id, { priority: currentPriority });
  return { ...value, channelOverrides: overrides };
}

export function removeModelServiceChannelOverride(
  value: ModelServiceChannelsValue,
  id: string,
): ModelServiceChannelsValue {
  if (!value.channelOverrides || !Object.hasOwn(value.channelOverrides, id)) return value;
  const channelOverrides = { ...value.channelOverrides };
  delete channelOverrides[id];
  return { ...value, channelOverrides };
}
