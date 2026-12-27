import type { ModelServiceTarget } from "@t3tools/shared/modelServices";
import type { ModelServiceRequestFailure } from "./recovery.ts";
import { reportChannelCooldown } from "./channelStatus.ts";

export type RouteFailure =
  | "transport"
  | "overload"
  | "limited"
  | "missing"
  | "quota"
  | "credential";

export function routeFailure(error: ModelServiceRequestFailure): RouteFailure | undefined {
  if (error.status === 499) return;
  if (
    error.source === "upstream" &&
    (["invalid_api_key", "authentication_error", "permission_error"].includes(error.code ?? "") ||
      ((error.status === 401 || error.status === 403) &&
        (!error.code ||
          error.code === "upstream_http_error" ||
          error.code === "upstream_stream_error")))
  )
    return "credential";
  if (error.status === 401 || error.status === 403) return;
  if (
    error.code === "upstream_transport_error" ||
    error.code === "upstream_response_headers_timeout"
  )
    return "transport";
  if (error.source !== "upstream") return;
  if (error.code === "model_not_found") return "missing";
  if (
    ["insufficient_quota", "insufficient_user_quota", "billing_hard_limit_reached"].includes(
      error.code ?? "",
    )
  )
    return "quota";
  if (!error.retryable) return;
  return error.status === 429 || error.code === "rate_limit_error" ? "limited" : "overload";
}

interface Circuit {
  readonly until: number;
  readonly failures: number;
  probing: boolean;
}

export function makeRouteHealth() {
  const circuits = new Map<string, Circuit>();
  return (target: ModelServiceTarget, now: number) => {
    const service = [target.ref.serviceId, target.service.revision, target.channel?.id ?? ""];
    const serviceKey = JSON.stringify(service);
    const modelKey = JSON.stringify([...service, target.ref.modelId]);
    const pool = target.channel?.quota?.poolId;
    const quotaKey = JSON.stringify([
      "quota",
      target.ref.serviceId,
      target.service.revision,
      pool ? "pool" : "channel",
      pool ?? target.channel?.id,
    ]);
    const entries = [serviceKey, modelKey, quotaKey].map((key) => ({
      key,
      state: circuits.get(key),
    }));
    if (entries.some(({ state }) => state && (state.probing || now < state.until))) return;
    for (const { state } of entries) if (state) state.probing = true;
    return {
      release() {
        for (const { state } of entries) if (state) state.probing = false;
      },
      success() {
        for (const { key, state } of entries)
          if (state && circuits.get(key) === state) {
            circuits.delete(key);
            reportChannelCooldown(target, key);
          }
      },
      fail(kind: RouteFailure, at: number, retryAfterMs = 0) {
        const key = kind === "transport" ? serviceKey : kind === "quota" ? quotaKey : modelKey;
        const previous = circuits.get(key);
        const failures = (previous?.failures ?? 0) + 1;
        const backoff =
          kind === "transport"
            ? Math.min(120_000, 15_000 * 2 ** (failures - 1))
            : kind === "missing" || kind === "quota"
              ? 300_000
              : failures === 1
                ? 10_000
                : failures === 2
                  ? 30_000
                  : 60_000;
        const until = Math.max(
          previous?.until ?? 0,
          at + (retryAfterMs > 0 ? retryAfterMs : backoff),
        );
        circuits.set(key, { failures, until, probing: false });
        reportChannelCooldown(target, key, until);
        if (circuits.size > 4096) {
          for (const [id, entry] of circuits) {
            if (!entry.probing && id !== key) {
              circuits.delete(id);
              break;
            }
          }
        }
      },
    };
  };
}
