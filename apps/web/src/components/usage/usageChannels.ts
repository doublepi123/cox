import type { UsageModelChannel } from "@t3tools/contracts";

export interface ChannelRow {
  readonly environment: { readonly environmentId: string; readonly label: string };
  readonly channel: UsageModelChannel;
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

export function firstOutput(channel: UsageModelChannel) {
  return channel.outputs && channel.firstOutputMs !== undefined
    ? channel.firstOutputMs / channel.outputs
    : null;
}

export function meanLatency(channel: UsageModelChannel) {
  return channel.attempts ? channel.elapsedMs / channel.attempts : null;
}

export function channelTotals(rows: readonly ChannelRow[]) {
  const totals = {
    attempts: 0,
    successes: 0,
    totalTokens: 0,
    costUsd: 0,
    reportedAttempts: 0,
    pricedAttempts: 0,
  };
  for (const { channel } of rows) {
    totals.attempts += channel.attempts;
    totals.successes += channel.successes;
    totals.totalTokens += channel.totalTokens;
    totals.costUsd += channel.costUsd;
    totals.reportedAttempts += channel.reportedAttempts;
    totals.pricedAttempts += channel.pricedAttempts;
  }
  return totals;
}

function sortValue(channel: UsageModelChannel, column: ChannelColumn) {
  switch (column) {
    case "name":
      return channelName(channel);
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

export function channelView(
  rows: readonly ChannelRow[],
  filter: {
    readonly source: string;
    readonly query: string;
    readonly sort: ChannelSort;
  },
) {
  const { source, query, sort } = filter;
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = rows.filter(({ environment, channel: c }) => {
    if (source && c.instanceId !== source) return false;
    if (!terms.length) return true;
    const text = [
      environment.label,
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
  return matches.sort((a, b) => {
    const left = sortValue(a.channel, sort.column);
    const right = sortValue(b.channel, sort.column);
    if (left === null || right === null) return Number(left === null) - Number(right === null);
    const difference =
      typeof left === "number" && typeof right === "number"
        ? left - right
        : String(left).localeCompare(String(right));
    return sort.ascending ? difference : -difference;
  });
}
