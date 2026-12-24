import type {
  ModelSelection,
  ModelServiceError,
  ModelServiceId,
  ModelServiceProtocol,
  ProjectId,
} from "@t3tools/contracts";
import type * as Effect from "effect/Effect";

export type GatewayGeneration = {
  readonly selection: ModelSelection;
  readonly serviceId: ModelServiceId;
  readonly modelId: string;
  readonly serviceRevision: number;
  readonly protocol: ModelServiceProtocol;
  readonly body: Readonly<Record<string, unknown>>;
  readonly projectId?: ProjectId;
  readonly endpoint?: string;
};

export type GatewayReply = {
  readonly status: number;
  readonly body: unknown;
  readonly code?: string;
  readonly unsupported?: readonly ("text" | "reasoning")[];
};

export type GatewayGenerate = (
  input: GatewayGeneration,
) => Effect.Effect<GatewayReply, ModelServiceError>;

export type AgentTool = {
  readonly name: string;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
};

export type AgentCall = {
  readonly id: string;
  readonly name: string;
  readonly arguments: unknown;
};

export type AgentRound = {
  readonly calls: readonly AgentCall[];
  readonly results: readonly string[];
  readonly replay?: unknown;
};

export type AgentRequest = {
  readonly prompt: string;
  readonly tools?: readonly AgentTool[];
  readonly history?: readonly AgentRound[];
};

export type AgentResponse = {
  readonly text: string;
  readonly calls: readonly AgentCall[];
  readonly replay?: unknown;
};

export type AgentGenerate = (request: AgentRequest) => Promise<AgentResponse>;
