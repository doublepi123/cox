import type { OrchestrationV2TurnItem, ProviderInstanceId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const backoffMs = 2_000;
const pressureCodes = new Set([
  "serverOverloaded",
  "429",
  "api_error_429",
  "api_error_529",
  "overloaded",
  "rate_limit",
  "provider.rate-limit",
]);

type FailureItem = Pick<
  Extract<OrchestrationV2TurnItem, { type: "error" }>,
  "id" | "providerThreadId" | "startedAt" | "status" | "retry" | "failure" | "updatedAt"
>;

interface Pressure {
  readonly instance: ProviderInstanceId;
  readonly model: string | null;
  readonly upstream: string | null;
  readonly timedRetries: Map<string, number>;
  readonly starting: Set<string>;
  nextAt: number;
  limit: number;
  lastParent: string | null;
}

function make() {
  const pools = new Map<string, Pressure>();
  const observe = (
    instance: ProviderInstanceId,
    item: FailureItem,
    rateLimited: boolean,
    model: string | null,
    upstream: string | null = null,
  ) => {
    if (item.status !== "failed" && !(item.status === "running" && item.retry)) return;
    const { failure } = item;
    if (
      !rateLimited &&
      failure.class !== "usage_limit" &&
      !pressureCodes.has(failure.code ?? "") &&
      !/\b(?:HTTP(?: status)?[: ]+429|429 Too Many Requests|rate limit exceeded)\b/i.test(
        failure.message,
      )
    )
      return;
    const key = JSON.stringify([instance, model, upstream]);
    const pool = pools.get(key) ?? {
      instance,
      model,
      upstream,
      timedRetries: new Map<string, number>(),
      starting: new Set<string>(),
      nextAt: 0,
      limit: 1,
      lastParent: null,
    };
    const at = DateTime.toEpochMillis(item.updatedAt);
    const retryKey =
      item.providerThreadId && item.startedAt
        ? `${item.providerThreadId}\0${DateTime.toEpochMillis(item.startedAt)}`
        : item.id;
    const reset = Date.parse(failure.resetAt ?? "") || 0;
    let delay = reset > at ? 0 : backoffMs;
    if (item.retry?.retryDelayMs != null) {
      if (item.status === "running") {
        pool.timedRetries.set(retryKey, item.retry.attempt);
        delay = item.retry.retryDelayMs;
      } else if (pool.timedRetries.get(retryKey) === item.retry.attempt) {
        delay = 0;
      }
    }
    pool.nextAt = Math.max(pool.nextAt, reset, at + delay);
    pool.limit = 1;
    pool.starting.clear();
    pools.set(key, pool);
  };

  const delegateFilter = (now: number) => {
    const rows = [];
    for (const [key, pool] of pools) {
      if (!pool.starting.size && pool.nextAt + 300_000 <= now) {
        pools.delete(key);
        continue;
      }
      rows.push({
        key,
        instance: pool.instance,
        model: pool.model,
        upstream: pool.upstream,
        nextAt: DateTime.formatIso(
          DateTime.makeUnsafe(
            pool.starting.size >= pool.limit ? Math.max(pool.nextAt, now + 30_000) : pool.nextAt,
          ),
        ),
        lastParent: pool.lastParent,
      });
    }
    return rows;
  };

  const launched = (key: string, parent: string, effectId: string, now: number) => {
    const pool = pools.get(key);
    if (!pool) return;
    pool.lastParent = parent;
    pool.starting.add(effectId);
    pool.nextAt = Math.max(pool.nextAt, now + Math.ceil(backoffMs / pool.limit));
  };
  const settled = (effectId: string, succeeded: boolean) => {
    for (const [key, pool] of pools) {
      if (pool.starting.delete(effectId) && succeeded && ++pool.limit >= 24) pools.delete(key);
    }
  };
  return { observe, delegateFilter, launched, settled, active: () => pools.size > 0 };
}

export class DelegateLaunches extends Context.Service<DelegateLaunches, ReturnType<typeof make>>()(
  "cox/orchestration-v2/DelegateLaunches",
) {}

export const layer = Layer.effect(DelegateLaunches, Effect.sync(make));
