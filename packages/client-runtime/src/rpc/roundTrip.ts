import * as Duration from "effect/Duration";

import { PING_TIMEOUT } from "./protocol.ts";

const PING_TIMEOUT_MILLIS = Duration.toMillis(PING_TIMEOUT);
const MAX_LIVENESS_TIMEOUT_MILLIS = 45_000;
const MAX_PROBE_TIMEOUT_MILLIS = 15_000;

export interface RoundTripEstimator {
  readonly sample: (millis: number) => void;
  readonly retransmissionTimeoutMillis: () => number | undefined;
}

export function makeRoundTripEstimator(): RoundTripEstimator {
  let smoothed: number | undefined;
  let variation = 0;
  return {
    sample: (millis) => {
      if (!Number.isFinite(millis) || millis < 0) return;
      if (smoothed === undefined) {
        smoothed = millis;
        variation = millis / 2;
        return;
      }
      variation = 0.75 * variation + 0.25 * Math.abs(smoothed - millis);
      smoothed = 0.875 * smoothed + 0.125 * millis;
    },
    retransmissionTimeoutMillis: () =>
      smoothed === undefined ? undefined : Math.round(smoothed + 4 * variation),
  };
}

export function livenessTimeoutMillis(
  pingIntervalMillis: number,
  retransmissionTimeoutMillis: number | undefined,
): number {
  if (retransmissionTimeoutMillis === undefined) return PING_TIMEOUT_MILLIS;
  return Math.min(
    MAX_LIVENESS_TIMEOUT_MILLIS,
    Math.max(PING_TIMEOUT_MILLIS, pingIntervalMillis + 2 * retransmissionTimeoutMillis),
  );
}

export function probeTimeoutMillis(
  baseMillis: number,
  retransmissionTimeoutMillis: number | undefined,
): number {
  if (retransmissionTimeoutMillis === undefined) return baseMillis;
  return Math.min(
    Math.max(baseMillis, MAX_PROBE_TIMEOUT_MILLIS),
    Math.max(baseMillis, 2 * retransmissionTimeoutMillis),
  );
}
