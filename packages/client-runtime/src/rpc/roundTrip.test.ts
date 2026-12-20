import { describe, expect, it } from "@effect/vitest";

import { livenessTimeoutMillis, makeRoundTripEstimator, probeTimeoutMillis } from "./roundTrip.ts";

describe("round trip estimator", () => {
  it("has no timeout before the first sample", () => {
    expect(makeRoundTripEstimator().retransmissionTimeoutMillis()).toBeUndefined();
  });

  it("follows RFC 6298 smoothing", () => {
    const estimator = makeRoundTripEstimator();
    estimator.sample(200);
    expect(estimator.retransmissionTimeoutMillis()).toBe(600);
    estimator.sample(600);
    expect(estimator.retransmissionTimeoutMillis()).toBe(950);
  });

  it("ignores negative and non-finite samples", () => {
    const estimator = makeRoundTripEstimator();
    estimator.sample(-1);
    estimator.sample(Number.NaN);
    expect(estimator.retransmissionTimeoutMillis()).toBeUndefined();
  });
});

describe("adaptive timeouts", () => {
  it("keeps the 15 second liveness floor until a route is measured slow", () => {
    expect(livenessTimeoutMillis(5_000, undefined)).toBe(15_000);
    expect(livenessTimeoutMillis(5_000, 2_000)).toBe(15_000);
    expect(livenessTimeoutMillis(5_000, 8_000)).toBe(21_000);
    expect(livenessTimeoutMillis(5_000, 60_000)).toBe(45_000);
  });

  it("stretches a probe budget to twice the timeout, up to 15 seconds", () => {
    expect(probeTimeoutMillis(3_000, undefined)).toBe(3_000);
    expect(probeTimeoutMillis(3_000, 1_000)).toBe(3_000);
    expect(probeTimeoutMillis(3_000, 4_000)).toBe(8_000);
    expect(probeTimeoutMillis(3_000, 30_000)).toBe(15_000);
  });
});
