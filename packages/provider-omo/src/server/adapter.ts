import { ProviderDriverKind } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  makePiAdapterV2,
  PiRpcError,
  PiProviderCapabilitiesV2,
  type PiAdapterV2DriverEnv,
} from "@t3tools/provider-pi/server";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
} from "@t3tools/provider-core/server/adapterDriver";
import { OmoSettings } from "../settings.ts";
import * as Schema from "effect/Schema";
import * as Path from "effect/Path";
import { makeOmoRuntimeConfiguration, type OmoRuntimeConfiguration } from "./configuration.ts";
import { buildOmoLaunch, materializeOmoExtension, omoSessionSelection } from "./extension.ts";
import { OMO_MODEL_TIMING_EVENT } from "./modelTiming.ts";
import { makeOmoRpcConnection } from "./runtime.ts";
import { omoTodoSnapshot } from "./todo.ts";
import { applyOmoRuntimePolicy } from "./permissions.ts";

import type { OmoSubscriptionLimitsHandler } from "./subscriptionLimits.ts";

export const OMO_DRIVER = ProviderDriverKind.make("omo");
const decodeOmoSettings = Schema.decodeSync(OmoSettings);
export type OmoAdapterEnv = PiAdapterV2DriverEnv | Path.Path;

type OmoAdapterDriverInput = Parameters<
  ProviderAdapterDriver<OmoSettings, OmoAdapterEnv>["create"]
>[0] & {
  readonly runtimeConfiguration?: OmoRuntimeConfiguration | undefined;
};

export const OmoAdapterDriver = {
  driverKind: OMO_DRIVER,
  configSchema: OmoSettings,
  defaultConfig: () => decodeOmoSettings({}),
  create: (input: OmoAdapterDriverInput, onUsageLimits?: OmoSubscriptionLimitsHandler) =>
    Effect.gen(function* () {
      const host = yield* ProviderHost.ProviderHost;
      const hostEnvironment = yield* HostProcess.Environment;
      const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
      const environment = yield* mergeProviderInstanceEnvironment(
        input.environment,
        hostEnvironment,
      );
      const configured =
        input.runtimeConfiguration ??
        (yield* makeOmoRuntimeConfiguration({
          settings: { ...input.config, enabled: input.enabled },
          environment,
          baseDir: host.paths.baseDir,
          instanceId: input.instanceId,
        }));
      return yield* makePiAdapterV2({
        instanceId: input.instanceId,
        settings: configured.settings,
        environment: configured.environment,
        continuationRequests,
        runtime: {
          driver: OMO_DRIVER,
          label: "OMO",
          connect: (options) => makeOmoRpcConnection(options, onUsageLimits),
          materializeExtension: materializeOmoExtension,
          buildLaunch: buildOmoLaunch,
          prepareFreshThread: Effect.fn("OmoAdapter.prepareFreshThread")(
            function* (connection, thread) {
              const profile = configured.settings.modelProfile;
              if (profile === "manual" || thread.modelSelection.model !== "default") return false;
              const result = yield* connection.request({
                type: "extension_request",
                name: "cox.omo.apply-profile",
                data: { profile },
              });
              if (
                typeof result !== "object" ||
                result === null ||
                !("applied" in result) ||
                result.applied !== true
              ) {
                const message =
                  typeof result === "object" &&
                  result !== null &&
                  "message" in result &&
                  typeof result.message === "string"
                    ? result.message
                    : "This OmO runtime cannot apply the model profile. Choose a specific model to continue.";
                return yield* new PiRpcError({ operation: "apply model profile", detail: message });
              }
              return true;
            },
          ),
          prepareThread: (connection, input) =>
            connection
              .request({
                type: "extension_request",
                name: "cox.omo.prepare",
                data: omoSessionSelection(input.modelSelection),
              })
              .pipe(Effect.asVoid),
          nativeSubagents: {
            requestName: "cox.omo.tasks",
            consoleRequestName: "cox.omo.task-console",
          },
          browserStateEventName: "omo.browser.state",
          stopBrowserRequestName: "cox.omo.browser-stop",
          modelTimingEventName: OMO_MODEL_TIMING_EVENT,
          applyRuntimePolicy: applyOmoRuntimePolicy,
          todo: {
            requestName: "cox.omo.todo",
            eventName: "cox.omo.todo.updated",
            toolNames: ["todo", "todowrite"],
            decode: omoTodoSnapshot,
          },
          capabilities: {
            ...PiProviderCapabilitiesV2,
            threads: { ...PiProviderCapabilitiesV2.threads, canUseOmoHistory: true },
            runtimePolicy: { enforcement: "native" },
            planning: {
              ...PiProviderCapabilitiesV2.planning,
              emitsPlanUpdated: true,
              emitsTodoList: true,
              planDeltasHaveItemIds: true,
            },
            approvals: {
              ...PiProviderCapabilitiesV2.approvals,
              approvalsCanOriginateFromSubagents: true,
            },
          },
        },
      });
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapterDriverCreateError({
            driver: OMO_DRIVER,
            instanceId: input.instanceId,
            detail: "Failed to create the OMO Native adapter.",
            cause,
          }),
      ),
    ),
} satisfies ProviderAdapterDriver<OmoSettings, OmoAdapterEnv>;
