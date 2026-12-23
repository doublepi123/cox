import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  dispatchDueProfileReports,
  type ProfileReport,
  type ReportedProfiles,
  takeDueProfileReports,
} from "./BrowserProfileReporter";

const first = EnvironmentId.make("environment-1");
const second = EnvironmentId.make("environment-2");
const input = (recordingFrameRate: number) =>
  ({ profiles: [], defaultProfileId: "default", recordingFrameRate }) as unknown as ProfileReport;

const deferred = <A>() => {
  let resolve!: (value: A) => void;
  const promise = new Promise<A>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

describe("takeDueProfileReports", () => {
  it("reports each environment once per session generation and input", () => {
    const reported: ReportedProfiles = new Map();
    const settings = input(10);
    const targets = new Map([
      [first, 1],
      [second, 1],
    ]);

    expect(
      takeDueProfileReports(reported, targets, settings).map((due) => due.environmentId),
    ).toEqual([first, second]);
    expect(takeDueProfileReports(reported, new Map(targets), settings)).toEqual([]);

    expect(
      takeDueProfileReports(
        reported,
        new Map([
          [first, 2],
          [second, 1],
        ]),
        settings,
      ).map((due) => due.environmentId),
    ).toEqual([first]);
  });

  it("reports every target again when the profile settings change", () => {
    const reported: ReportedProfiles = new Map();
    const targets = new Map([
      [first, 1],
      [second, 1],
    ]);
    takeDueProfileReports(reported, targets, input(10));

    expect(
      takeDueProfileReports(reported, targets, input(30)).map((due) => due.environmentId),
    ).toEqual([first, second]);
  });

  it("reports an environment again once it becomes operable again", () => {
    const reported: ReportedProfiles = new Map();
    const settings = input(10);
    takeDueProfileReports(reported, new Map([[first, 1]]), settings);

    expect(takeDueProfileReports(reported, new Map(), settings)).toEqual([]);
    expect(
      takeDueProfileReports(reported, new Map([[first, 1]]), settings).map(
        (due) => due.environmentId,
      ),
    ).toEqual([first]);
  });

  it("retries after failure without letting a late older failure erase a newer success", async () => {
    const reported: ReportedProfiles = new Map();
    const targets = new Map([[first, 1]]);
    const initial = input(10);
    const updated = input(30);
    const pending: Array<{
      readonly promise: Promise<AtomCommandResult<unknown, unknown>>;
      readonly resolve: (value: AtomCommandResult<unknown, unknown>) => void;
    }> = [];
    const sent: Array<{ readonly environmentId: EnvironmentId; readonly input: ProfileReport }> =
      [];
    const send = (environmentId: EnvironmentId, reportInput: ProfileReport) => {
      sent.push({ environmentId, input: reportInput });
      const attempt = deferred<AtomCommandResult<unknown, unknown>>();
      pending.push(attempt);
      return attempt.promise;
    };

    const firstRun = dispatchDueProfileReports(reported, targets, initial, send);
    expect(dispatchDueProfileReports(reported, targets, initial, send)).toEqual([]);
    expect(sent).toHaveLength(1);
    pending[0]!.resolve(AsyncResult.failure(Cause.fail(new Error("transient"))));
    await Promise.all(firstRun);

    const retryRun = dispatchDueProfileReports(reported, targets, initial, send);
    expect(sent).toHaveLength(2);
    const updatedRun = dispatchDueProfileReports(reported, targets, updated, send);
    pending[2]!.resolve(AsyncResult.success(undefined));
    await Promise.all(updatedRun);
    const revertedRun = dispatchDueProfileReports(reported, targets, initial, send);
    pending[3]!.resolve(AsyncResult.success(undefined));
    await Promise.all(revertedRun);
    expect(sent).toHaveLength(4);

    pending[1]!.resolve(AsyncResult.failure(Cause.fail(new Error("stale failure"))));
    await Promise.all(retryRun);
    expect(dispatchDueProfileReports(reported, targets, initial, send)).toEqual([]);
    expect(sent).toHaveLength(4);
  });
});

const state = vi.hoisted(() => ({
  hydrated: true,
  settings: {
    browserProfiles: [] as ReadonlyArray<{ id: string; name: string; kind: string }>,
    browserDefaultProfileId: "default",
    browserRecordingFrameRate: 10,
  },
  targets: new Map<unknown, unknown>(),
  listeners: [] as Array<() => void>,
  dispatch: vi.fn(),
  unsubscribe: vi.fn(),
}));

vi.mock("@t3tools/client-runtime/state/runtime", () => ({ runAtomCommand: state.dispatch }));
vi.mock("~/hooks/useSettings", () => ({
  getClientSettings: () => state.settings,
  getClientSettingsHydratedSnapshot: () => state.hydrated,
  subscribeClientSettings: (listener: () => void) => {
    state.listeners.push(listener);
    return state.unsubscribe;
  },
  subscribeClientSettingsHydration: (listener: () => void) => {
    state.listeners.push(listener);
    return state.unsubscribe;
  },
}));
vi.mock("~/rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: () => state.targets,
    subscribe: () => state.unsubscribe,
  },
}));
vi.mock("~/state/presentation", () => ({ environmentPresentations: { serverConfigsAtom: {} } }));
vi.mock("~/state/preview", () => ({ previewEnvironment: { reportProfiles: {} } }));
vi.mock("~/state/session", () => ({
  environmentSession: { sessionStateAtom: () => undefined },
  sessionHasScope: () => true,
}));
vi.mock("~/connection/catalog", () => ({
  environmentCatalog: { sessionGenerationAtom: () => undefined },
}));

const { startBrowserProfileReporting } = await import("./BrowserProfileReporter");

const settleFailure = () => AsyncResult.failure(Cause.fail(new Error("offline")));
const settleSuccess = () => AsyncResult.success(undefined);

describe("startBrowserProfileReporting", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    state.hydrated = true;
    state.settings = {
      browserProfiles: [],
      browserDefaultProfileId: "default",
      browserRecordingFrameRate: 10,
    };
    state.targets = new Map([[first, 1]]);
    state.listeners = [];
    state.dispatch.mockReset();
    state.unsubscribe.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("retries a failed report with the same input and stops after success", async () => {
    const firstAttempt = deferred<AtomCommandResult<unknown, unknown>>();
    const retryAttempt = deferred<AtomCommandResult<unknown, unknown>>();
    state.dispatch
      .mockReturnValueOnce(firstAttempt.promise)
      .mockReturnValueOnce(retryAttempt.promise);

    const stop = startBrowserProfileReporting();
    expect(state.dispatch).toHaveBeenCalledTimes(1);

    for (const listener of state.listeners) listener();
    expect(state.dispatch).toHaveBeenCalledTimes(1);

    firstAttempt.resolve(settleFailure());
    await vi.advanceTimersByTimeAsync(0);
    expect(state.dispatch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.dispatch).toHaveBeenCalledTimes(2);
    expect(state.dispatch.mock.calls[1]?.[2]).toEqual({
      environmentId: first,
      input: { profiles: [], defaultProfileId: "default", recordingFrameRate: 10 },
    });

    retryAttempt.resolve(settleSuccess());
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);

    for (const listener of state.listeners) listener();
    expect(state.dispatch).toHaveBeenCalledTimes(2);
    stop();
  });

  it("keeps a newer successful report when an older attempt settles", async () => {
    const firstAttempt = deferred<AtomCommandResult<unknown, unknown>>();
    const secondAttempt = deferred<AtomCommandResult<unknown, unknown>>();
    state.dispatch
      .mockReturnValueOnce(firstAttempt.promise)
      .mockReturnValueOnce(secondAttempt.promise);

    const stop = startBrowserProfileReporting();
    state.settings.browserRecordingFrameRate = 30;
    for (const listener of state.listeners) listener();
    expect(state.dispatch).toHaveBeenCalledTimes(2);

    secondAttempt.resolve(settleSuccess());
    await vi.advanceTimersByTimeAsync(0);
    firstAttempt.resolve(settleFailure());
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);

    for (const listener of state.listeners) listener();
    expect(state.dispatch).toHaveBeenCalledTimes(2);
    stop();
  });

  it("cancels pending retries when reporting stops", async () => {
    const attempt = deferred<AtomCommandResult<unknown, unknown>>();
    state.dispatch.mockReturnValueOnce(attempt.promise);

    const stop = startBrowserProfileReporting();
    attempt.resolve(settleFailure());
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);

    stop();
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.dispatch).toHaveBeenCalledTimes(1);
  });

  it("stops retrying after a bounded number of attempts", async () => {
    state.dispatch.mockImplementation(() => Promise.resolve(settleFailure()));

    const stop = startBrowserProfileReporting();
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(5_000);

    expect(state.dispatch).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
    stop();
  });

  it("skips profile lists that are equal by content and reports any change", () => {
    const reported: ReportedProfiles = new Map();
    const targets = new Map([[first, 1]]);
    const work = { id: "work", name: "Work", kind: "persistent" } as const;
    const personal = { id: "personal", name: "Personal", kind: "incognito" } as const;
    const report = (profiles: ProfileReport["profiles"]): ProfileReport => ({
      profiles,
      defaultProfileId: "default",
      recordingFrameRate: 30,
    });

    expect(takeDueProfileReports(reported, targets, report([work, personal]))).toHaveLength(1);
    expect(
      takeDueProfileReports(reported, targets, report([{ ...work }, { ...personal }])),
    ).toEqual([]);
    expect(takeDueProfileReports(reported, targets, report([personal, work]))).toHaveLength(1);
    expect(
      takeDueProfileReports(reported, targets, report([personal, { ...work, kind: "incognito" }])),
    ).toHaveLength(1);
  });
});
