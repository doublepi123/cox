import { EnvironmentAuthInvalidError, EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { environmentMismatchError, mapRemoteEnvironmentError } from "./errors.ts";

describe("connection errors", () => {
  it("reports mismatched Cox install id clearly", () => {
    const error = environmentMismatchError({
      expected: EnvironmentId.make("env-a"),
      actual: EnvironmentId.make("env-b"),
    });
    expect(error).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "configuration",
    });
    expect(error.detail).toContain("env-b");
    expect(error.detail).toContain("env-a");
  });

  it("maps expired and revoked sessions without adding a clock-skew hint", () => {
    const expired = mapRemoteEnvironmentError(
      new EnvironmentAuthInvalidError({
        code: "auth_invalid",
        reason: "invalid_credential",
        credentialFailureReason: "session_expired",
        traceId: "trace-expired",
      }),
    );
    expect(expired).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "session_expired",
      detail: "The environment session has expired.",
      hop: "server",
      via: "direct",
    });

    const revoked = mapRemoteEnvironmentError(
      new EnvironmentAuthInvalidError({
        code: "auth_invalid",
        reason: "invalid_credential",
        credentialFailureReason: "session_revoked",
        traceId: "trace-revoked",
      }),
    );
    expect(revoked).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "session_revoked",
      detail: "The environment session was revoked.",
      hop: "server",
      via: "direct",
    });
  });

  it("maps missing credentials and DPoP failure reasons to distinct causes", () => {
    expect(
      mapRemoteEnvironmentError(
        new EnvironmentAuthInvalidError({
          code: "auth_invalid",
          reason: "missing_credential",
          traceId: "trace-missing",
        }),
      ),
    ).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "missing_credential",
      detail: "The environment did not receive credentials for this request.",
    });

    expect(
      mapRemoteEnvironmentError(
        new EnvironmentAuthInvalidError({
          code: "auth_invalid",
          reason: "invalid_credential",
          dpopFailureReason: "request_mismatch",
          traceId: "trace-dpop",
        }),
      ),
    ).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "dpop_proof_rejected",
    });
  });
});
