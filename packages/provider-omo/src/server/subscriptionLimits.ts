import {
  IsoDateTime,
  NonNegativeInt,
  TrimmedNonEmptyString,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type * as Effect from "effect/Effect";

export type OmoSubscriptionLimitsHandler = (
  limits: ServerProviderUsageLimits,
) => Effect.Effect<void>;

const isAccount = Schema.is(
  Schema.Struct({
    provider: TrimmedNonEmptyString,
    account: TrimmedNonEmptyString,
    reportedAt: IsoDateTime,
    windows: Schema.Array(Schema.Unknown),
  }),
);
const isWindow = Schema.is(
  Schema.Struct({
    id: TrimmedNonEmptyString,
    label: TrimmedNonEmptyString,
    usedPercent: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
  }),
);
const isDuration = Schema.is(NonNegativeInt);
const isTimestamp = Schema.is(IsoDateTime);

function windowKind(minutes: number | undefined): ServerProviderUsageWindow["kind"] {
  if (minutes === 7 * 24 * 60) return "weekly";
  if (minutes !== undefined && minutes >= 28 * 24 * 60 && minutes <= 31 * 24 * 60) return "monthly";
  return minutes !== undefined && minutes > 0 && minutes <= 24 * 60 ? "session" : "other";
}

const providerNames: Readonly<Record<string, string>> = {
  "chatgpt-subscription": "ChatGPT",
  "anthropic-subscription": "Claude",
};

function windowLabel(provider: string, account: string, label: string): string {
  const name = providerNames[provider] ?? provider;
  return account === "default" ? `${name} ${label}` : `${name} (${account}) ${label}`;
}

export function omoSubscriptionLimits(payload: unknown): ServerProviderUsageLimits | undefined {
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("accounts" in payload) ||
    !Array.isArray(payload.accounts)
  )
    return undefined;
  const windows: ServerProviderUsageWindow[] = [];
  let latest: string | undefined;
  for (const account of payload.accounts.filter(isAccount)) {
    for (const window of account.windows) {
      if (!isWindow(window)) continue;
      const minutes =
        "windowMinutes" in window && isDuration(window.windowMinutes)
          ? window.windowMinutes
          : undefined;
      const resetsAt =
        "resetsAt" in window && isTimestamp(window.resetsAt) ? window.resetsAt : undefined;
      windows.push({
        id: JSON.stringify([account.provider, account.account, window.id]),
        label: windowLabel(account.provider, account.account, window.label),
        kind: windowKind(minutes),
        usedPercent: window.usedPercent,
        ...(minutes === undefined ? {} : { windowDurationMins: minutes }),
        ...(resetsAt === undefined ? {} : { resetsAt }),
      });
      if (latest === undefined || Date.parse(account.reportedAt) > Date.parse(latest))
        latest = account.reportedAt;
    }
  }
  return latest === undefined ? undefined : { checkedAt: latest, windows };
}
