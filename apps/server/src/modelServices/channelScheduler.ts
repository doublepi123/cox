import type { ModelServiceBinding, ModelServicePluginChannel } from "@t3tools/contracts";
import { modelServiceSources } from "@t3tools/shared/modelServices";
import type { ModelServiceTarget } from "@t3tools/shared/modelServices";

export interface ChannelSchedulerOrderInput {
  readonly candidates: readonly ModelServiceTarget[];
  readonly binding: ModelServiceBinding;
  readonly instanceId: string;
  readonly sessionId?: string | undefined;
  readonly modelId: string;
  readonly now: number;
}

export interface ChannelSchedulerPinInput {
  readonly instanceId: string;
  readonly sessionId?: string | undefined;
  readonly modelId: string;
  readonly target: ModelServiceTarget;
  readonly now: number;
}

export interface ChannelScheduler {
  order(input: ChannelSchedulerOrderInput): readonly ModelServiceTarget[];
  pin(input: ChannelSchedulerPinInput): void;
  forget(target: ModelServiceTarget): void;
}

export const CHANNEL_SCHEDULER_STICKY_TTL_MS = 1_800_000;

const DEFAULT_PRIORITY = 100;
const DEFAULT_QUOTA_THRESHOLD = 100;
const QUOTA_STALE_MS = 600_000;
const STATE_LIMIT = 4096;

type SchedulerLane = "fresh" | "overage";
type QuotaGrade = "ok" | "overage" | "spent";
type TargetLane = SchedulerLane | "drop";

interface StickyPin {
  readonly serviceId: string;
  readonly channelId?: string | undefined;
  readonly revision: number;
  readonly at: number;
}

interface RankedService {
  readonly serviceId: string;
  readonly targets: ModelServiceTarget[];
  readonly priority: number;
  readonly index: number;
  readonly revision: number;
}

interface RankedTarget {
  readonly target: ModelServiceTarget;
  readonly position: number;
  readonly priority: number;
}

const scopeKey = (instanceId: string, sessionId: string | undefined, modelId: string) =>
  JSON.stringify([instanceId, sessionId ?? "", modelId]);

const isoTime = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
};

function quotaGrade(
  channel: ModelServicePluginChannel,
  service: ModelServiceTarget["service"],
  binding: ModelServiceBinding,
  now: number,
): QuotaGrade {
  const quota = channel.quota;
  if (quota === undefined) return "ok";
  const updatedAt = isoTime(quota.updatedAt);
  if (updatedAt !== undefined && now - updatedAt > QUOTA_STALE_MS) return "ok";
  const threshold = service.quotaThreshold ?? DEFAULT_QUOTA_THRESHOLD;
  const spent =
    quota.exhausted === true || (quota.usedPercent !== undefined && quota.usedPercent >= threshold);
  if (!spent) return "ok";
  const resetsAt = isoTime(quota.resetsAt);
  if (resetsAt !== undefined && resetsAt <= now) return "ok";
  return quota.overageAllowed === true && binding.allowPaidFallback === true ? "overage" : "spent";
}

function channelGrade(
  target: ModelServiceTarget,
  peers: readonly ModelServiceTarget[],
  binding: ModelServiceBinding,
  now: number,
): QuotaGrade {
  const channel = target.channel;
  if (channel === undefined) return "ok";
  const grade = quotaGrade(channel, target.service, binding, now);
  if (grade !== "ok") return grade;
  const poolId = channel.quota?.poolId;
  if (poolId !== undefined)
    for (const peer of peers) {
      if (peer === target || peer.channel === undefined) continue;
      if (peer.channel.quota?.poolId !== poolId) continue;
      const peerGrade = quotaGrade(peer.channel, peer.service, binding, now);
      if (peerGrade !== "ok")
        return channel.quota?.overageAllowed === true && binding.allowPaidFallback === true
          ? "overage"
          : "spent";
    }
  return grade;
}

function targetLane(
  target: ModelServiceTarget,
  peers: readonly ModelServiceTarget[],
  binding: ModelServiceBinding,
  now: number,
): TargetLane {
  const channel = target.channel;
  if (channel !== undefined) {
    const enabled = target.service.channelOverrides?.[channel.id]?.enabled;
    if (enabled !== undefined ? !enabled : channel.defaultEnabled === false) return "drop";
    if (channel.cooldownUntil !== undefined && now < channel.cooldownUntil) return "drop";
  }
  const grade = channelGrade(target, peers, binding, now);
  if (grade === "spent") return "drop";
  return grade === "overage" ? "overage" : "fresh";
}

function rotateTiers<T>(
  items: readonly T[],
  cursor: number,
  tier: (item: T) => number,
): readonly T[] {
  const output: T[] = [];
  let start = 0;
  while (start < items.length) {
    let end = start;
    const priority = tier(items[start]!);
    while (end < items.length && tier(items[end]!) === priority) end += 1;
    const offset = cursor % (end - start);
    for (let position = 0; position < end - start; position += 1)
      output.push(items[start + ((offset + position) % (end - start))]!);
    start = end;
  }
  return output;
}

function promotePinned<T>(
  items: readonly T[],
  pinned: (item: T) => boolean,
  tier: (item: T) => number,
): readonly T[] {
  const index = items.findIndex(pinned);
  if (index < 0) return items;
  const priority = tier(items[index]!);
  let start = index;
  while (start > 0 && tier(items[start - 1]!) === priority) start -= 1;
  if (start === index) return items;
  return [
    ...items.slice(0, start),
    items[index]!,
    ...items.slice(start, index),
    ...items.slice(index + 1),
  ];
}

function channelPriority(
  target: ModelServiceTarget,
  service: ModelServiceTarget["service"],
): number {
  const channel = target.channel;
  if (channel === undefined) return DEFAULT_PRIORITY;
  return (
    service.channelOverrides?.[channel.id]?.priority ?? channel.defaultPriority ?? DEFAULT_PRIORITY
  );
}

const stableHash = (value: string): number => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
};

const spreadHash = (seed: string, value: string): number => {
  let hash = stableHash(seed);
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x2545f491);
  hash ^= hash >>> 13;
  return hash >>> 0;
};

export function makeChannelScheduler(): ChannelScheduler {
  const pins = new Map<string, StickyPin>();
  const cursors = new Map<string, number>();
  const advanceCursor = (key: string): number => {
    const current = cursors.get(key) ?? 0;
    cursors.set(key, current + 1);
    if (cursors.size > STATE_LIMIT) {
      const oldest = cursors.keys().next();
      if (!oldest.done) cursors.delete(oldest.value);
    }
    return current;
  };
  const readCursor = (key: string, advance: boolean): number =>
    advance ? advanceCursor(key) : (cursors.get(key) ?? 0);
  const orderLane = (
    lane: Map<string, ModelServiceTarget[]>,
    context: {
      readonly scope: string;
      readonly binding: ModelServiceBinding;
      readonly instanceId: string;
      readonly modelId: string;
      readonly now: number;
      readonly advance: boolean;
    },
  ): readonly ModelServiceTarget[] => {
    const { scope, binding, instanceId, modelId, now, advance } = context;
    const sources = modelServiceSources(binding);
    const ranks = new Map<string, { priority: number; index: number }>();
    sources.forEach((source, index) => {
      if (!ranks.has(source.serviceId))
        ranks.set(source.serviceId, { priority: source.priority ?? DEFAULT_PRIORITY, index });
    });
    const services: RankedService[] = [...lane.entries()].map(
      ([serviceId, targets], appearance) => ({
        serviceId,
        targets,
        priority: ranks.get(serviceId)?.priority ?? DEFAULT_PRIORITY,
        index: ranks.get(serviceId)?.index ?? sources.length + appearance,
        revision: targets[0]!.service.revision,
      }),
    );
    services.sort((a, b) => a.priority - b.priority || a.index - b.index);
    const sticky = pins.get(scope);
    const policy = binding.schedulingPolicy ?? "ordered";
    let ordered: readonly RankedService[];
    if (policy === "round-robin")
      ordered = rotateTiers(
        services,
        readCursor(`service|${instanceId}|${modelId}`, advance),
        (service) => service.priority,
      );
    else if (policy === "sticky") {
      const pinned =
        sticky !== undefined &&
        now - sticky.at <= (binding.stickyTtlMs ?? CHANNEL_SCHEDULER_STICKY_TTL_MS)
          ? services.find(
              (service) =>
                service.serviceId === sticky.serviceId && service.revision === sticky.revision,
            )
          : undefined;
      ordered = pinned
        ? promotePinned(
            services,
            (service) => service === pinned,
            (service) => service.priority,
          )
        : rotateTiers(services, stableHash(scope), (service) => service.priority);
    } else ordered = services;
    const output: ModelServiceTarget[] = [];
    for (const [position, entry] of ordered.entries()) {
      const service = entry.targets[0]!.service;
      const ranked: RankedTarget[] = entry.targets.map((item, slot) => ({
        target: item,
        position: slot,
        priority: channelPriority(item, service),
      }));
      ranked.sort((a, b) => a.priority - b.priority || a.position - b.position);
      const channelPolicy = service.schedulingPolicy ?? "ordered";
      let channels: readonly RankedTarget[];
      if (channelPolicy === "round-robin") {
        const key = `channel|${instanceId}|${modelId}|${entry.serviceId}`;
        channels = rotateTiers(
          ranked,
          readCursor(key, advance && position === 0),
          (item) => item.priority,
        );
      } else if (channelPolicy === "sticky") {
        const pinned =
          sticky !== undefined &&
          sticky.channelId !== undefined &&
          now - sticky.at <=
            (service.stickyTtlMs ?? binding.stickyTtlMs ?? CHANNEL_SCHEDULER_STICKY_TTL_MS) &&
          sticky.serviceId === entry.serviceId &&
          sticky.revision === entry.revision
            ? ranked.find((item) => item.target.channel?.id === sticky.channelId)
            : undefined;
        channels = pinned
          ? promotePinned(
              ranked,
              (item) => item === pinned,
              (item) => item.priority,
            )
          : rotateTiers(ranked, spreadHash(entry.serviceId, scope), (item) => item.priority);
      } else channels = ranked;
      for (const item of channels) output.push(item.target);
    }
    return output;
  };
  const order = ({
    candidates,
    binding,
    instanceId,
    sessionId,
    modelId,
    now,
  }: ChannelSchedulerOrderInput): readonly ModelServiceTarget[] => {
    const scope = scopeKey(instanceId, sessionId, modelId);
    const groups = new Map<string, ModelServiceTarget[]>();
    for (const candidate of candidates) {
      if (candidate.service.enabled === false) continue;
      const targets = groups.get(candidate.ref.serviceId) ?? [];
      targets.push(candidate);
      groups.set(candidate.ref.serviceId, targets);
    }
    const lanes: Record<SchedulerLane, Map<string, ModelServiceTarget[]>> = {
      fresh: new Map(),
      overage: new Map(),
    };
    for (const [serviceId, targets] of groups)
      for (const target of targets) {
        const lane = targetLane(target, targets, binding, now);
        if (lane === "drop") continue;
        const list = lanes[lane].get(serviceId) ?? [];
        list.push(target);
        lanes[lane].set(serviceId, list);
      }
    const output: ModelServiceTarget[] = [];
    if (lanes.fresh.size > 0)
      return orderLane(lanes.fresh, { scope, binding, instanceId, modelId, now, advance: true });
    if (lanes.overage.size > 0)
      return orderLane(lanes.overage, {
        scope,
        binding,
        instanceId,
        modelId,
        now,
        advance: true,
      });
    return output;
  };
  const pin = ({ instanceId, sessionId, modelId, target, now }: ChannelSchedulerPinInput): void => {
    const channel = target.channel;
    if (channel !== undefined && channel.cooldownUntil !== undefined && now < channel.cooldownUntil)
      return;
    const key = scopeKey(instanceId, sessionId, modelId);
    pins.set(key, {
      serviceId: target.ref.serviceId,
      ...(channel !== undefined ? { channelId: channel.id } : {}),
      revision: target.service.revision,
      at: now,
    });
    if (pins.size > STATE_LIMIT) {
      const oldest = pins.keys().next();
      if (!oldest.done) pins.delete(oldest.value);
    }
  };
  const forget = (target: ModelServiceTarget): void => {
    const channelId = target.channel?.id;
    for (const [key, entry] of pins) {
      if (entry.serviceId !== target.ref.serviceId) continue;
      if (channelId !== undefined && entry.channelId !== undefined && entry.channelId !== channelId)
        continue;
      pins.delete(key);
    }
  };
  return { order, pin, forget };
}
