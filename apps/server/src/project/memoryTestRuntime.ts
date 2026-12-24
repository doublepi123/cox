import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  type MemoryAgent,
  type ModelSelection,
  ModelServiceError,
  ModelServiceId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as ServerConfig from "../config.ts";
import type {
  AgentGenerate,
  GatewayGenerate,
  GatewayGeneration,
} from "../modelServices/agentGeneration.ts";
import { makeAgentGenerate } from "../modelServices/agentTurn.ts";
import { make } from "../modelServices/ModelServiceGateway.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import type { MemoryRuntime } from "./MemoryMaintenance.ts";
import { asMemoryFailure, MemoryAnalysisError } from "./memoryAnalysisError.ts";

const driver = ProviderDriverKind.make("codex");
const isModelServiceError = Schema.is(ModelServiceError);
type Services = ServerSettings["modelServices"];
type Model = { readonly serviceId: string; readonly modelId: string };

function instanceFor(serviceId: string): ProviderInstanceId {
  return ProviderInstanceId.make(`test-${serviceId}`);
}

export function testMemoryAgent(model: Model, serviceRevision = 0): MemoryAgent {
  return {
    modelSelection: { instanceId: instanceFor(model.serviceId), model: model.modelId },
    serviceId: ModelServiceId.make(model.serviceId),
    modelId: model.modelId,
    serviceRevision,
  };
}

function settingsFor(services: Services, serviceId?: string): ServerSettings {
  const providerInstances = Object.fromEntries(
    Object.keys(services)
      .filter((id) => serviceId === undefined || id === serviceId)
      .map((id) => [
        instanceFor(id),
        {
          driver,
          enabled: true,
          modelService: { serviceId: ModelServiceId.make(id), modelIds: [] },
        },
      ]),
  );
  return {
    ...DEFAULT_SERVER_SETTINGS,
    modelServices: services,
    providerInstances,
  };
}

const dependencies = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), { prefix: "cox-memory-gateway-" }),
  ServerSettingsService.layerTest(),
  FetchHttpClient.layer,
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

function runtime(settings: MemoryRuntime["settings"]): MemoryRuntime {
  const generate: GatewayGenerate = Effect.fn("MemoryTest.generate")(
    function* (input: GatewayGeneration) {
      const service = yield* ServerSettingsService;
      const gateway = yield* make.pipe(
        Effect.provideService(ServerSettingsService, {
          ...service,
          getSettings: Effect.promise(settings),
        }),
      );
      return yield* gateway.generate(input);
    },
    (effect) =>
      effect.pipe(
        Effect.provide(dependencies),
        Effect.mapError((error) =>
          isModelServiceError(error)
            ? error
            : new ModelServiceError({ status: 503, detail: "This model service is unavailable." }),
        ),
      ),
  );
  return { settings, generate };
}

export function testMemoryRuntime(
  services: Services | (() => Promise<Services>),
  serviceId?: string,
): MemoryRuntime {
  return runtime(async () =>
    settingsFor(typeof services === "function" ? await services() : services, serviceId),
  );
}

export async function testAgent(
  services: Services,
  model: Model,
  options?: ModelSelection["options"],
): Promise<AgentGenerate> {
  const service = Object.entries(services).find(([id]) => id === model.serviceId)?.[1];
  if (
    !service?.enabled ||
    !service.models.some(
      (candidate) =>
        candidate.id === model.modelId &&
        candidate.available !== false &&
        candidate.supportsTools !== false,
    )
  )
    throw new MemoryAnalysisError("model_unavailable");
  const agent = testMemoryAgent(model, service.revision);
  const settings = settingsFor(
    {
      ...services,
      [agent.serviceId]: {
        ...service,
        recovery: { ...service.recovery, retryEnabled: false, hedgeEnabled: false },
      },
    },
    agent.serviceId,
  );
  const selectedAgent: MemoryAgent = options
    ? { ...agent, modelSelection: { ...agent.modelSelection, options } }
    : agent;
  try {
    return makeAgentGenerate(selectedAgent, settings, runtime(async () => settings).generate);
  } catch (error) {
    throw asMemoryFailure(error);
  }
}
