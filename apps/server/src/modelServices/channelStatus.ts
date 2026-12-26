import type { ModelServiceTarget } from "@t3tools/shared/modelServices";

const windows = new Map<string, Map<string, number>>();

export function channelCooldown(serviceId: string, revision: number, channelId: string) {
  const entries = windows.get(`${serviceId}:${revision}:${channelId}`);
  if (!entries?.size) return undefined;
  let latest = 0;
  for (const end of entries.values()) latest = Math.max(latest, end);
  return latest || undefined;
}

export function reportChannelCooldown(target: ModelServiceTarget, model: string, until?: number) {
  if (!target.channel) return;
  const key = `${target.ref.serviceId}:${target.service.revision}:${target.channel.id}`;
  const entries = windows.get(key) ?? new Map<string, number>();
  if (until !== undefined) entries.set(model, until);
  else entries.delete(model);
  if (entries.size) windows.set(key, entries);
  else windows.delete(key);
  if (windows.size > 4096) {
    const oldest = windows.keys().next();
    if (!oldest.done) windows.delete(oldest.value);
  }
}
