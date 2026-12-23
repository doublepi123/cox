import { ProviderDriverKind, type OrchestrationV2ProviderCapabilities } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  makePiAdapterV2,
  PiProviderCapabilitiesV2,
  PiRpcError,
  type PiAdapterV2DriverEnv,
  type PiRpcRecord,
} from "@t3tools/provider-pi/server";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
} from "@t3tools/provider-core/server/adapterDriver";
import { OmpSettings } from "../settings.ts";
import { isOmpBtwInjectVersion, supportsOmpTodoUpdated } from "./compatibility.ts";
import { prepareOmpConfiguration } from "./configuration.ts";
import { buildOmpLaunch, materializeOmpExtension } from "./extension.ts";
import { applyOmpSelectionOptions } from "./fastMode.ts";
import { OMP_NATIVE_STATUS_PREFIX, readOmpNativeStatus } from "./nativeStatus.ts";
import { applyOmpRuntimePolicy, ompPlanRuntime } from "./plan.ts";
import { makeOmpRpcConnection } from "./runtime.ts";
import { ompSelectionTransition, ompSessionLaunchArgs } from "./sessionOptions.ts";
import { probeOmpVersion } from "./status.ts";
import { ompTodoSnapshot } from "./todo.ts";

export const OMP_DRIVER = ProviderDriverKind.make("omp");
const decodeOmpSettings = Schema.decodeSync(OmpSettings);
const isPiRpcError = Schema.is(PiRpcError);
export type OmpAdapterEnv = PiAdapterV2DriverEnv | Path.Path;

const OMP_CAPABILITIES = {
  ...PiProviderCapabilitiesV2,
  threads: {
    ...PiProviderCapabilitiesV2.threads,
    supportsNativeSideQuestions: true,
    canUseOmoHistory: true,
  },
  runtimePolicy: { enforcement: "native" },
  planning: {
    ...PiProviderCapabilitiesV2.planning,
    emitsPlanUpdated: true,
    emitsProposedPlan: true,
    emitsTodoList: true,
  },
} satisfies OrchestrationV2ProviderCapabilities;

export interface OmpAdapterCreateOptions {
  readonly onCommandsUpdated?: (cwd: string, commands: unknown) => Effect.Effect<void>;
}

const connectWithCommandUpdates =
  (
    connect: typeof makeOmpRpcConnection,
    onCommandsUpdated: (cwd: string, commands: unknown) => Effect.Effect<void>,
  ): typeof makeOmpRpcConnection =>
  (options, runtime) =>
    Effect.gen(function* () {
      const connection = yield* connect(options, runtime);
      const events = yield* Queue.unbounded<PiRpcRecord, PiRpcError>();
      const cwd = options.cwd;
      yield* Stream.fromQueue(connection.events).pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            if (event.type === "available_commands_update" && cwd !== undefined) {
              yield* onCommandsUpdated(cwd, event.commands).pipe(Effect.ignore);
            }
            yield* Queue.offer(events, event);
          }),
        ),
        Effect.matchEffect({
          onFailure: (failure) =>
            isPiRpcError(failure) ? Queue.fail(events, failure) : Effect.die(failure),
          onSuccess: () =>
            Queue.fail(
              events,
              new PiRpcError({ operation: "events", detail: "Oh My Pi event stream ended" }),
            ),
        }),
        Effect.forkScoped,
      );
      return { ...connection, events };
    });

export const createOmpAdapterV2 = (
  input: ProviderAdapterDriverCreateInput<OmpSettings>,
  options: OmpAdapterCreateOptions = {},
) =>
  Effect.gen(function* () {
    const host = yield* ProviderHost.ProviderHost;
    const hostEnvironment = yield* HostProcess.Environment;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
    const environment = yield* mergeProviderInstanceEnvironment(input.environment, hostEnvironment);
    const configured = yield* prepareOmpConfiguration(
      { ...input.config, enabled: input.enabled },
      environment,
      host.paths.baseDir,
      input.instanceId,
      host.isBaseDirShared ?? Effect.succeed(true),
    );
    const ompVersion = yield* Effect.cached(
      probeOmpVersion(configured.settings, environment).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.timeout(Duration.seconds(4)),
        Effect.orElseSucceed(() => null),
      ),
    );
    const btwInjectSupported = ompVersion.pipe(
      Effect.map((version) => isOmpBtwInjectVersion(version)),
    );
    const todoUpdatedSupported = ompVersion.pipe(
      Effect.map((version) => supportsOmpTodoUpdated(version)),
    );
    const connect: typeof makeOmpRpcConnection = (spawnOptions) =>
      makeOmpRpcConnection(spawnOptions, { btwInjectSupported, todoUpdatedSupported });
    const onCommandsUpdated = options.onCommandsUpdated;
    const buildLaunch: typeof buildOmpLaunch = (launchInput) =>
      buildOmpLaunch({
        ...launchInput,
        ...(configured.configOverlayPath === undefined
          ? {}
          : { configOverlayPath: configured.configOverlayPath }),
      });
    return yield* makePiAdapterV2({
      instanceId: input.instanceId,
      settings: configured.settings,
      environment: configured.environment,
      continuationRequests,
      runtime: {
        driver: OMP_DRIVER,
        label: "Oh My Pi",
        connect:
          onCommandsUpdated === undefined
            ? connect
            : connectWithCommandUpdates(connect, onCommandsUpdated),
        materializeExtension: materializeOmpExtension,
        buildLaunch,
        compactionTitle: (event) =>
          typeof event["coxCompactionTitle"] === "string" ? event["coxCompactionTitle"] : undefined,
        applyRuntimePolicy: applyOmpRuntimePolicy,
        plan: ompPlanRuntime,
        applySelectionOptions: applyOmpSelectionOptions,
        selectionTransition: ompSelectionTransition,
        sessionLaunchArgs: ompSessionLaunchArgs,
        syntheticSessionApprovalCache: false,
        nativeStatus: {
          keyPrefix: OMP_NATIVE_STATUS_PREFIX,
          read: readOmpNativeStatus,
        },
        nativeSubagents: {
          requestName: "cox.omp.tasks",
          consoleRequestName: "cox.omp.task-console",
        },
        nativeHandoff: { requestName: "cox.omp.handoff" },
        nativeSideQuestions: {
          requestName: "cox.omp.btw",
          eventName: "cox.omp.btw.updated",
        },
        todo: {
          requestName: "cox.omp.todo",
          eventName: "cox.omp.todo.updated",
          toolNames: ["todo"],
          decode: ompTodoSnapshot,
        },
        capabilities: OMP_CAPABILITIES,
      },
    });
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ProviderAdapterDriverCreateError({
          driver: OMP_DRIVER,
          instanceId: input.instanceId,
          detail: "Failed to create the Oh My Pi adapter.",
          cause,
        }),
    ),
  );

export const OmpAdapterDriver: ProviderAdapterDriver<OmpSettings, OmpAdapterEnv> = {
  driverKind: OMP_DRIVER,
  configSchema: OmpSettings,
  defaultConfig: () => decodeOmpSettings({}),
  create: (input) => createOmpAdapterV2(input),
};
