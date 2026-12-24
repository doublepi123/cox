import type { EnvironmentAuthInvalidError, EnvironmentId } from "@t3tools/contracts";
import type { RemoteEnvironmentRequestError } from "../rpc/http.ts";
import {
  ConnectionBlockedError,
  ConnectionTransientError,
  type ConnectionAttemptError,
} from "./model.ts";

export function environmentMismatchError(input: {
  readonly expected: EnvironmentId;
  readonly actual: EnvironmentId;
}): ConnectionBlockedError {
  return new ConnectionBlockedError({
    reason: "configuration",
    detail: `This address now runs a different Cox install (${input.actual}, not ${input.expected}). Remove this connection and add it again.`,
  });
}

function mapEnvironmentAuthInvalidError(
  error: EnvironmentAuthInvalidError,
): ConnectionBlockedError {
  const via = "direct" as const;
  if (error.reason === "missing_credential") {
    return new ConnectionBlockedError({
      reason: "authentication",
      detail: "The environment did not receive credentials for this request.",
      traceId: error.traceId,
      hop: "server",
      via,
      failureCause: "missing_credential",
    });
  }
  if (error.credentialFailureReason === "session_expired") {
    return new ConnectionBlockedError({
      reason: "authentication",
      detail: "The environment session has expired.",
      traceId: error.traceId,
      hop: "server",
      via,
      failureCause: "session_expired",
    });
  }
  if (error.credentialFailureReason === "session_revoked") {
    return new ConnectionBlockedError({
      reason: "authentication",
      detail: "The environment session was revoked.",
      traceId: error.traceId,
      hop: "server",
      via,
      failureCause: "session_revoked",
    });
  }
  const failureCause =
    error.dpopFailureReason === "time_window"
      ? ("clock_skew" as const)
      : error.dpopFailureReason !== undefined
        ? ("dpop_proof_rejected" as const)
        : undefined;
  return new ConnectionBlockedError({
    reason: "authentication",
    detail: "The environment credential is invalid.",
    traceId: error.traceId,
    hop: "server",
    via,
    ...(failureCause === undefined ? {} : { failureCause }),
  });
}

export function mapRemoteEnvironmentError(
  error: RemoteEnvironmentRequestError,
): ConnectionAttemptError {
  const unreachableHop = "server";
  const via = "direct";
  switch (error._tag) {
    case "EnvironmentAuthInvalidError":
      return mapEnvironmentAuthInvalidError(error);
    case "EnvironmentScopeRequiredError":
    case "EnvironmentOperationForbiddenError":
      return new ConnectionBlockedError({
        reason: "permission",
        detail: "The environment credential does not grant the required access.",
        traceId: error.traceId,
        hop: "server",
        via,
      });
    case "EnvironmentRequestInvalidError":
      return new ConnectionBlockedError({
        reason: "configuration",
        detail: "The environment rejected the authentication request.",
        traceId: error.traceId,
        hop: "server",
        via,
      });
    case "EnvironmentResourceNotFoundError":
      return new ConnectionBlockedError({
        reason: "configuration",
        detail: "The environment endpoint could not be found.",
        traceId: error.traceId,
        hop: "server",
        via,
      });
    case "RemoteEnvironmentAuthTimeoutError":
      return new ConnectionTransientError({
        reason: "timeout",
        detail: error.message,
        hop: unreachableHop,
        via,
      });
    case "RemoteEnvironmentAuthFetchError":
      return new ConnectionTransientError({
        reason: "network",
        detail: error.message,
        hop: unreachableHop,
        via,
      });
    case "EnvironmentInternalError":
      return new ConnectionTransientError({
        reason: "remote-unavailable",
        detail: "The environment could not authorize the connection.",
        traceId: error.traceId,
        hop: "server",
        via,
        failureCause: "server_error",
        httpStatus: 500,
      });
    case "RemoteEnvironmentAuthInvalidJsonError":
    case "RemoteEnvironmentAuthUndeclaredStatusError":
      return new ConnectionTransientError({
        reason: "remote-unavailable",
        detail: error.message,
        hop: "server",
        via,
      });
  }
}
