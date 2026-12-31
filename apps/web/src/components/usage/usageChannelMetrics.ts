import {
  EMPTY_CHANNEL_FAILURES,
  UsageChannelFailure,
  type UsageModelChannel,
} from "@t3tools/contracts";

export interface ChannelRow {
  readonly instanceName?: string | undefined;
  readonly environment: { readonly environmentId: string; readonly label: string };
  readonly channel: UsageModelChannel;
}

export type ChannelGrouping = "channel" | "model";
export interface ChannelGroup extends ChannelRow {
  readonly key: string;
  readonly title: string;
  readonly by: ChannelGrouping;
  readonly members: readonly ChannelRow[];
}

export function channelKey({ environment, channel: c }: ChannelRow) {
  return JSON.stringify([
    environment.environmentId,
    c.provider,
    c.instanceId,
    c.serviceId,
    c.channelId,
  ]);
}

export function groupedChannels(rows: readonly ChannelRow[], by: ChannelGrouping) {
  const groups = new Map<string, ChannelRow[]>();
  for (const row of rows) {
    const key =
      by === "channel" ? channelKey(row) : (row.channel.logicalModelId ?? row.channel.model);
    const members = groups.get(key);
    if (members) members.push(row);
    else groups.set(key, [row]);
  }
  const result: ChannelGroup[] = [];
  for (const [key, members] of groups) {
    const first = members[0];
    if (!first) continue;
    result.push({
      ...first,
      by,
      key,
      members,
      title: by === "channel" ? channelName(first.channel) : key,
      channel:
        members.length === 1 ? first.channel : { ...first.channel, ...channelTotals(members) },
    });
  }
  return result;
}

export const channelColumns = {
  name: "Channel / model",
  tokens: "Tokens",
  cost: "Cost",
  success: "Success rate",
  latency: "First output / mean",
} as const;

export type ChannelColumn = keyof typeof channelColumns;
export type ChannelSort = { readonly column: ChannelColumn; readonly ascending: boolean };

export function channelName(channel: UsageModelChannel) {
  return channel.channelName ?? channel.channelId ?? channel.serviceName;
}

export function firstOutput(channel: Pick<UsageModelChannel, "outputs" | "firstOutputMs">) {
  return channel.outputs && channel.firstOutputMs !== undefined
    ? channel.firstOutputMs / channel.outputs
    : null;
}

export function meanLatency(channel: UsageModelChannel) {
  return channel.attempts ? channel.elapsedMs / channel.attempts : null;
}

export function channelFailures(channel: UsageModelChannel) {
  return (
    channel.failures ?? { ...EMPTY_CHANNEL_FAILURES, unknown: channel.attempts - channel.successes }
  );
}

export function channelTotals(rows: readonly ChannelRow[]) {
  const totals = {
    attempts: 0,
    successes: 0,
    failures: { ...EMPTY_CHANNEL_FAILURES },
    totalTokens: 0,
    costUsd: 0,
    reportedAttempts: 0,
    pricedAttempts: 0,
    firstOutputMs: 0,
    outputs: 0,
    elapsedMs: 0,
    failovers: 0,
  };
  for (const { channel } of rows) {
    totals.attempts += channel.attempts;
    totals.successes += channel.successes;
    const failures = channelFailures(channel);
    for (const key of UsageChannelFailure.literals) totals.failures[key] += failures[key];
    totals.totalTokens += channel.totalTokens;
    totals.costUsd += channel.costUsd;
    totals.reportedAttempts += channel.reportedAttempts;
    totals.pricedAttempts += channel.pricedAttempts;
    totals.firstOutputMs += channel.firstOutputMs ?? 0;
    totals.outputs += channel.firstOutputMs === undefined ? 0 : (channel.outputs ?? 0);
    totals.elapsedMs += channel.elapsedMs;
    totals.failovers += channel.failovers;
  }
  return totals;
}

function sortValue({ channel, title }: ChannelGroup, column: ChannelColumn) {
  switch (column) {
    case "name":
      return title;
    case "tokens":
      return channel.reportedAttempts ? channel.totalTokens : null;
    case "cost":
      return channel.pricedAttempts ? channel.costUsd : null;
    case "success":
      return channel.attempts ? channel.successes / channel.attempts : null;
    case "latency":
      return meanLatency(channel);
  }
}

export function matchingChannels(
  rows: readonly ChannelRow[],
  filter: {
    readonly source: string;
    readonly query: string;
  },
) {
  const { source, query } = filter;
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter(({ environment, channel: c, instanceName }) => {
    if (source && c.instanceId !== source) return false;
    if (!terms.length) return true;
    const text = [
      environment.label,
      instanceName,
      c.instanceId,
      c.serviceName,
      c.channelName,
      c.channelId,
      c.model,
      c.logicalModelId,
      c.serviceId,
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => text.includes(term));
  });
}

export function sortChannels(groups: readonly ChannelGroup[], sort: ChannelSort) {
  return groups.toSorted((a, b) => {
    const left = sortValue(a, sort.column);
    const right = sortValue(b, sort.column);
    if (left === null || right === null) return Number(left === null) - Number(right === null);
    const difference =
      typeof left === "number" && typeof right === "number"
        ? left - right
        : String(left).localeCompare(String(right));
    return sort.ascending ? difference : -difference;
  });
}
