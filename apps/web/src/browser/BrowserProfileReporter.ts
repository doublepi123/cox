import { type AtomCommandResult, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthPreviewOperateScope, type EnvironmentId } from "@t3tools/contracts";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "~/connection/catalog";
import {
  getClientSettings,
  getClientSettingsHydratedSnapshot,
  subscribeClientSettings,
  subscribeClientSettingsHydration,
} from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentPresentations } from "~/state/presentation";
import { previewEnvironment } from "~/state/preview";
import { environmentSession, sessionHasScope } from "~/state/session";

export interface ProfileReport {
  readonly profiles: ClientSettings["browserProfiles"];
  readonly defaultProfileId: ClientSettings["browserDefaultProfileId"];
  readonly recordingFrameRate: ClientSettings["browserRecordingFrameRate"];
}

/** Server-browser environments this client may operate, keyed by live RPC session generation. */
const reportTargetsAtom = Atom.make((get) => {
  const targets = new Map<EnvironmentId, number>();
  for (const [environmentId, config] of get(environmentPresentations.serverConfigsAtom)) {
    if (!config.environment.capabilities.serverBrowser) continue;
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (!sessionHasScope(session, AuthPreviewOperateScope)) continue;
    const sessionGeneration = get(environmentCatalog.sessionGenerationAtom(environmentId));
    if (sessionGeneration === 0) continue;
    targets.set(environmentId, sessionGeneration);
  }
  return targets;
}).pipe(Atom.withLabel("browser-profile-report-targets"));

const REPORT_RETRY_DELAY_MS = 5_000;
const MAX_REPORT_ATTEMPTS = 3;

/**
 * Keeps every operable server browser on this client's profiles. An environment is reported
 * again when a new session connects (a restarted server has forgotten them), when it becomes
 * operable, and when the profile settings change. A failed report is retried a bounded number
 * of times before it waits for the next change.
 */
export function startBrowserProfileReporting(): () => void {
  const reported: ReportedProfiles = new Map();
  let disposed = false;
  const retries = new Map<
    EnvironmentId,
    {
      readonly sessionGeneration: number;
      readonly input: ProfileReport;
      readonly failures: number;
    }
  >();
  const retryTimers = new Map<EnvironmentId, ReturnType<typeof setTimeout>>();
  const clearRetry = (environmentId: EnvironmentId) => {
    const timer = retryTimers.get(environmentId);
    if (timer !== undefined) clearTimeout(timer);
    retryTimers.delete(environmentId);
  };
  const report = () => {
    if (disposed || !getClientSettingsHydratedSnapshot()) return;
    const settings = getClientSettings();
    const input: ProfileReport = {
      profiles: settings.browserProfiles,
      defaultProfileId: settings.browserDefaultProfileId,
      recordingFrameRate: settings.browserRecordingFrameRate,
    };
    const targets = appAtomRegistry.get(reportTargetsAtom);
    void dispatchDueProfileReports(
      reported,
      targets,
      input,
      (environmentId, reportInput, entry) => {
        clearRetry(environmentId);
        return runAtomCommand(
          appAtomRegistry,
          previewEnvironment.reportProfiles,
          { environmentId, input: reportInput },
          { reportFailure: false },
        ).then((result) => {
          if (reported.get(environmentId) !== entry) return result;
          if (result._tag === "Success") {
            retries.delete(environmentId);
            return result;
          }
          const previous = retries.get(environmentId);
          const failures =
            previous !== undefined &&
            previous.sessionGeneration === entry.sessionGeneration &&
            sameReportInput(previous.input, entry.input)
              ? previous.failures + 1
              : 1;
          if (failures >= MAX_REPORT_ATTEMPTS) {
            retries.delete(environmentId);
            return result;
          }
          retries.set(environmentId, {
            sessionGeneration: entry.sessionGeneration,
            input: entry.input,
            failures,
          });
          retryTimers.set(
            environmentId,
            setTimeout(() => {
              retryTimers.delete(environmentId);
              report();
            }, REPORT_RETRY_DELAY_MS),
          );
          return result;
        });
      },
    );
  };
  const unsubscribes = [
    appAtomRegistry.subscribe(reportTargetsAtom, report),
    subscribeClientSettings(report),
    subscribeClientSettingsHydration(report),
  ];
  report();
  return () => {
    disposed = true;
    for (const unsubscribe of unsubscribes) unsubscribe();
    for (const timer of retryTimers.values()) clearTimeout(timer);
    retryTimers.clear();
    retries.clear();
  };
}

export interface ReportedProfileEntry {
  readonly sessionGeneration: number;
  readonly input: ProfileReport;
}

export type ReportedProfiles = Map<EnvironmentId, ReportedProfileEntry>;

export interface DueProfileReport {
  readonly environmentId: EnvironmentId;
  readonly entry: ReportedProfileEntry;
}

/**
 * Returns the targets that need `input` reported and records them in `reported`. An
 * environment that dropped out of `targets` is forgotten, so it is reported again once it
 * becomes operable.
 */
export function takeDueProfileReports(
  reported: ReportedProfiles,
  targets: ReadonlyMap<EnvironmentId, number>,
  input: ProfileReport,
): DueProfileReport[] {
  for (const environmentId of reported.keys()) {
    if (!targets.has(environmentId)) reported.delete(environmentId);
  }
  const due: DueProfileReport[] = [];
  for (const [environmentId, sessionGeneration] of targets) {
    const last = reported.get(environmentId);
    if (last && last.sessionGeneration === sessionGeneration && sameReportInput(last.input, input))
      continue;
    const entry: ReportedProfileEntry = { sessionGeneration, input };
    reported.set(environmentId, entry);
    due.push({ environmentId, entry });
  }
  return due;
}

/**
 * Dispatches due profile reports and clears failed entries only if no newer report superseded
 * them. `send` receives the recorded entry so it can schedule follow-up work for that attempt.
 */
export function dispatchDueProfileReports(
  reported: ReportedProfiles,
  targets: ReadonlyMap<EnvironmentId, number>,
  input: ProfileReport,
  send: (
    environmentId: EnvironmentId,
    input: ProfileReport,
    entry: ReportedProfileEntry,
  ) => Promise<AtomCommandResult<unknown, unknown>>,
): Promise<void>[] {
  return takeDueProfileReports(reported, targets, input).map(({ environmentId, entry }) =>
    send(environmentId, input, entry).then(
      (result) => {
        if (result._tag !== "Success" && reported.get(environmentId) === entry) {
          reported.delete(environmentId);
        }
      },
      () => {
        if (reported.get(environmentId) === entry) {
          reported.delete(environmentId);
        }
      },
    ),
  );
}

function sameReportInput(left: ProfileReport, right: ProfileReport): boolean {
  return (
    sameBrowserProfiles(left.profiles, right.profiles) &&
    left.defaultProfileId === right.defaultProfileId &&
    left.recordingFrameRate === right.recordingFrameRate
  );
}

function sameBrowserProfiles(
  left: ProfileReport["profiles"],
  right: ProfileReport["profiles"],
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  return left.every((profile, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      profile.id === other.id &&
      profile.name === other.name &&
      profile.kind === other.kind
    );
  });
}
