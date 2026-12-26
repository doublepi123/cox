import type { ModelServicePluginChannel } from "@t3tools/contracts";
import type { ModelServiceTarget } from "@t3tools/shared/modelServices";
import * as Effect from "effect/Effect";
import type { PluginHost } from "./plugins.ts";

export function channelRouteId(target: ModelServiceTarget) {
  const service = `${target.ref.serviceId}:${target.service.revision}`;
  return target.channel ? `${service}:${target.channel.id}` : service;
}

export function channelLabel(target: ModelServiceTarget) {
  return target.channel ? `${target.service.name} · ${target.channel.name}` : target.service.name;
}

export function channelCredentials(target: ModelServiceTarget) {
  const channel = target.channel;
  if (!channel) return {};
  const key = target.service.staticChannels?.find((item) => item.id === channel.id)?.apiKey;
  return {
    channelId: channel.id,
    ...(key ? { channelApiKey: key } : {}),
    ...(channel.baseUrl ? { channelBaseUrl: channel.baseUrl } : {}),
  };
}

function channelTarget(target: ModelServiceTarget, channel: ModelServicePluginChannel) {
  const model = channel.models.find((item) => item.id === target.ref.modelId);
  if (!model || model.available === false || model.supportsTools === false) return [];
  const allowed = target.model.protocols;
  const protocols = model.protocols?.filter((p) => !allowed || allowed.includes(p)) ?? allowed;
  const budgets = [model.maxOutputTokens, target.model.maxOutputTokens].filter(
    (v) => v !== undefined,
  );
  return [
    {
      ...target,
      channel,
      model: {
        ...target.model,
        ...model,
        ...(protocols ? { protocols } : {}),
        capabilities: model.capabilities ?? target.model.capabilities,
        ...(budgets.length ? { maxOutputTokens: Math.min(...budgets) } : {}),
        ...(target.model.price ? { price: target.model.price } : {}),
        ...(target.model.encryptedReasoningReplay
          ? { encryptedReasoningReplay: target.model.encryptedReasoningReplay }
          : {}),
      },
    },
  ];
}

export const expandChannels = Effect.fn("ModelServiceGateway.expandChannels")(function* (
  targets: ReadonlyArray<ModelServiceTarget>,
  host: PluginHost | undefined,
) {
  const result: ModelServiceTarget[] = [];
  for (const target of targets) {
    const { service, ref } = target;
    if (
      !service.enabled ||
      target.model.available === false ||
      target.model.supportsTools === false
    ) {
      result.push(target);
      continue;
    }
    if (service.staticChannels?.length) {
      for (const { id, name, group } of service.staticChannels) {
        result.push({
          ...target,
          channel: { id, name, ...(group ? { group } : {}), models: service.models },
        });
      }
      continue;
    }
    const channels =
      service.driver && host?.channels
        ? yield* host.channels(ref.serviceId, service).pipe(
            Effect.catch((error) => {
              if (targets.length === 1) return Effect.fail(error);
              return Effect.logWarning("Model channel discovery failed", {
                serviceId: ref.serviceId,
                status: error.status,
              }).pipe(Effect.as([]));
            }),
          )
        : undefined;
    if (channels === undefined) result.push(target);
    else for (const channel of channels) result.push(...channelTarget(target, channel));
  }
  return result;
});
