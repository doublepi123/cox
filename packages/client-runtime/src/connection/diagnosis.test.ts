import { EnvironmentAuthInvalidError, EnvironmentInternalError } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { mapRemoteEnvironmentError } from "./errors.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionBlockedError,
  ConnectionTransientError,
} from "./model.ts";
import { presentConnectionDiagnosis } from "./diagnosis.ts";

it("does not diagnose a connected server", () => {
  expect(
    presentConnectionDiagnosis({
      hostLabel: "Local server",
      state: { ...AVAILABLE_CONNECTION_STATE, phase: "connected" },
    }),
  ).toBeNull();
});

it("gives local recovery advice", () => {
  const diagnosis = presentConnectionDiagnosis({
    hostLabel: "Local server",
    state: {
      ...AVAILABLE_CONNECTION_STATE,
      phase: "backoff",
      lastFailure: new ConnectionTransientError({ reason: "network", detail: "Connection lost" }),
    },
  });
  expect(diagnosis?.headline).toBe("Connection lost");
  expect(diagnosis?.steps.join(" ")).toContain("Cox server");
  expect(diagnosis?.moreInfoUrl).toBeNull();
});

it("diagnoses expired, revoked, missing-credential, and permission auth failures specifically", () => {
  const diagnoseAuth = (error: EnvironmentAuthInvalidError) =>
    presentConnectionDiagnosis({
      hostLabel: "Studio",
      state: {
        ...AVAILABLE_CONNECTION_STATE,
        phase: "blocked",
        lastFailure: mapRemoteEnvironmentError(error),
      },
    });

  const expired = diagnoseAuth(
    new EnvironmentAuthInvalidError({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_expired",
      traceId: "trace-expired",
    }),
  );
  expect(expired?.headline).toBe("This device's session on Studio expired");

  const revoked = diagnoseAuth(
    new EnvironmentAuthInvalidError({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_revoked",
      traceId: "trace-revoked",
    }),
  );
  expect(revoked?.headline).toBe("This device's access to Studio was revoked");

  const missing = diagnoseAuth(
    new EnvironmentAuthInvalidError({
      code: "auth_invalid",
      reason: "missing_credential",
      traceId: "trace-missing",
    }),
  );
  expect(missing?.headline).toBe("Cox on Studio did not receive this device's sign-in");
  expect(missing?.steps.join(" ")).toContain("Authorization header");

  const forbidden = presentConnectionDiagnosis({
    hostLabel: "Studio",
    state: {
      ...AVAILABLE_CONNECTION_STATE,
      phase: "blocked",
      lastFailure: new ConnectionBlockedError({
        reason: "permission",
        detail: "Forbidden",
      }),
    },
  });
  expect(forbidden?.headline).toBe("This device does not have permission to access Studio");
});

it("says the host returned an error when it answered with an internal error", () => {
  const failure = mapRemoteEnvironmentError(
    new EnvironmentInternalError({
      code: "internal_error",
      reason: "internal_error",
      traceId: "trace-500",
    }),
  );
  const diagnosis = presentConnectionDiagnosis({
    hostLabel: "Mac mini",
    state: { ...AVAILABLE_CONNECTION_STATE, phase: "backoff", lastFailure: failure },
  });
  expect(diagnosis?.headline).toBe("Cox on Mac mini returned an error");
  expect(diagnosis?.facts).toContainEqual(["HTTP status", "500"]);
});
