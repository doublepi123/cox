import type { ConnectionHop, SupervisorConnectionState } from "./model.ts";

export type ConnectionHopResult = "ok" | "failed" | "unchecked";

export interface ConnectionDiagnosisHop {
  readonly hop: ConnectionHop;
  readonly label: string;
  readonly result: ConnectionHopResult;
}

export interface ConnectionDiagnosis {
  /** Names the part that failed, e.g. "Local server session expired". */
  readonly headline: string;
  readonly hops: ReadonlyArray<ConnectionDiagnosisHop>;
  readonly steps: ReadonlyArray<string>;
  readonly facts: ReadonlyArray<readonly [label: string, value: string]>;
  /** The troubleshooting guide section for this failure. Null for direct routes. */
  readonly moreInfoUrl: string | null;
}

export interface ConnectionDiagnosisInput {
  readonly hostLabel: string;
  readonly state: SupervisorConnectionState;
  readonly via?: "direct";
  readonly clientVersion?: string;
  readonly serverVersion?: string | null;
}

export function presentConnectionDiagnosis(
  input: ConnectionDiagnosisInput,
): ConnectionDiagnosis | null {
  if (input.state.phase === "connected") return null;
  const host = input.hostLabel;
  const failure = input.state.lastFailure;
  const hops: ReadonlyArray<ConnectionDiagnosisHop> = [
    { hop: "server", label: host || "Local server", result: "failed" },
  ];
  const cause = failure?.failureCause ?? null;
  switch (cause) {
    case "session_expired":
      return {
        headline: `This device's session on ${host} expired`,
        hops,
        steps: [
          `This device's session on ${host} expired. Sign in again or pair it again with a new pairing link from ${host}.`,
        ],
        facts: [],
        moreInfoUrl: null,
      };
    case "session_revoked":
      return {
        headline: `This device's access to ${host} was revoked`,
        hops,
        steps: [
          `This device's access to ${host} was revoked. Sign in again or pair it again with a new pairing link from ${host}.`,
        ],
        facts: [],
        moreInfoUrl: null,
      };
    case "missing_credential":
      return {
        headline: `Cox on ${host} did not receive this device's sign-in`,
        hops,
        steps: [
          `Check whether a reverse proxy in front of ${host} is stripping the Authorization header, or sign in again.`,
        ],
        facts: [],
        moreInfoUrl: null,
      };
    case "dpop_proof_rejected":
      return {
        headline: `Cox on ${host} rejected this device's sign-in proof`,
        hops,
        steps: [
          `Retry. If it keeps failing, check any proxy between this device and ${host}, or sign in again.`,
        ],
        facts: [],
        moreInfoUrl: null,
      };
    case "clock_skew":
      return {
        headline: "This device's clock is off",
        hops,
        steps: [`Turn on automatic date and time on this device and on ${host}, then retry.`],
        facts: [],
        moreInfoUrl: null,
      };
    case "server_error":
      return {
        headline: `Cox on ${host} returned an error`,
        hops,
        steps: [
          `Retry. If it keeps failing, restart Cox on ${host}.`,
          `If that doesn't help, copy the diagnostics and check Cox's log on ${host} for the trace ID.`,
        ],
        facts:
          failure?.httpStatus !== undefined ? [["HTTP status", String(failure.httpStatus)]] : [],
        moreInfoUrl: null,
      };
    default:
      break;
  }
  if (failure?.reason === "permission") {
    return {
      headline: `This device does not have permission to access ${host}`,
      hops,
      steps: [
        `This device's sign-in to ${host} does not grant the required access. Sign in again with the needed permissions.`,
      ],
      facts: [],
      moreInfoUrl: null,
    };
  }
  return {
    headline: failure?.message ?? "The local server is not connected.",
    hops,
    steps: [
      "Check that the Cox server is running, then reconnect.",
      "Reload this page if the server was restarted.",
    ],
    facts: [],
    moreInfoUrl: null,
  };
}
