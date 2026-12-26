import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ModelServiceConfig,
  ModelServiceError,
  ModelServiceId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type MemoryAgent,
  type ModelSelection,
  type ModelServiceProtocol,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type {
  AgentRequest,
  AgentTool,
  GatewayGenerate,
  GatewayGeneration,
  GatewayReply,
} from "./agentGeneration.ts";
import { AgentGenerationError } from "./agentGenerationError.ts";
import { makeAgentGenerate } from "./agentTurn.ts";

const serviceId = ModelServiceId.make("local-models");
const instanceId = ProviderInstanceId.make("test-agent");
const decodeService = Schema.decodeSync(ModelServiceConfig);
const isModelServiceError = Schema.is(ModelServiceError);

const readTool: AgentTool = {
  name: "read",
  description: "Read a repository file.",
  parameters: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
    additionalProperties: false,
  },
};

const proposeTool: AgentTool = {
  name: "cox_project_knowledge_propose",
  description: "Submit maintenance suggestions.",
  parameters: {
    type: "object",
    properties: { suggestions: { type: "array" } },
    required: ["suggestions"],
    additionalProperties: false,
  },
};

function service(
  protocol: ModelServiceProtocol,
  overrides: Partial<Parameters<typeof decodeService>[0]> = {},
): ModelServiceConfig {
  return decodeService({
    name: "Local models",
    baseUrl: "http://127.0.0.1:1234",
    apiKey: "sk-local-secret-key",
    protocols: [protocol],
    models: [{ id: "model", capabilities: null }],
    ...overrides,
  });
}

function settingsFor(
  config: ModelServiceConfig,
  options: { driver?: string; defaultReasoning?: string; instances?: boolean } = {},
): ServerSettings {
  const instances = options.instances === false;
  return {
    ...DEFAULT_SERVER_SETTINGS,
    modelServices: { [serviceId]: config },
    providerInstances: instances
      ? {}
      : {
          [instanceId]: {
            driver: ProviderDriverKind.make(options.driver ?? "codex"),
            enabled: true,
            modelService: {
              serviceId,
              modelIds: [],
              ...(options.defaultReasoning === undefined
                ? {}
                : { defaultReasoning: options.defaultReasoning }),
            },
          },
        },
  };
}

function agent(
  options: {
    modelId?: string;
    selectionModel?: string;
    serviceRevision?: number;
    selectionOptions?: ModelSelection["options"];
  } = {},
): MemoryAgent {
  return {
    modelSelection: {
      instanceId,
      model: options.selectionModel ?? options.modelId ?? "model",
      ...(options.selectionOptions === undefined ? {} : { options: options.selectionOptions }),
    },
    serviceId,
    modelId: options.modelId ?? "model",
    serviceRevision: options.serviceRevision ?? 0,
  };
}

type ReplySource =
  | GatewayReply
  | ModelServiceError
  | ((input: GatewayGeneration, call: number) => GatewayReply | ModelServiceError);

function fakeGateway(respond: ReplySource): {
  readonly calls: GatewayGeneration[];
  readonly generate: GatewayGenerate;
} {
  const calls: GatewayGeneration[] = [];
  return {
    calls,
    generate: (input) => {
      calls.push(input);
      const value = typeof respond === "function" ? respond(input, calls.length - 1) : respond;
      return isModelServiceError(value) ? Effect.fail(value) : Effect.succeed(value);
    },
  };
}

function wireText(protocol: ModelServiceProtocol, text: string): unknown {
  switch (protocol) {
    case "openai-chat":
      return {
        choices: [{ message: { role: "assistant", content: text }, finish_reason: "stop" }],
      };
    case "openai-responses":
      return {
        status: "completed",
        output: [{ type: "message", content: [{ type: "output_text", text }] }],
      };
    case "anthropic-messages":
      return { type: "message", content: [{ type: "text", text }], stop_reason: "end_turn" };
    case "gemini":
      return {
        candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }],
      };
  }
}

function wireCall(
  protocol: ModelServiceProtocol,
  id: string,
  name: string,
  args: unknown,
): unknown {
  switch (protocol) {
    case "openai-chat":
      return {
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id,
                  type: "function",
                  function: { name, arguments: JSON.stringify(args) },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      };
    case "openai-responses":
      return {
        status: "completed",
        output: [
          {
            type: "function_call",
            id: "fc_item",
            call_id: id,
            name,
            arguments: JSON.stringify(args),
            status: "completed",
          },
        ],
      };
    case "anthropic-messages":
      return {
        type: "message",
        content: [{ type: "tool_use", id, name, input: args }],
        stop_reason: "tool_use",
      };
    case "gemini":
      return {
        candidates: [
          {
            content: { role: "model", parts: [{ functionCall: { id, name, args } }] },
            finishReason: "STOP",
          },
        ],
      };
  }
}

async function runGenerate(
  config: ModelServiceConfig,
  request: AgentRequest,
  respond: ReplySource,
  options: {
    agent?: Parameters<typeof agent>[0];
    settings?: Parameters<typeof settingsFor>[1];
    projectId?: ProjectId;
  } = {},
) {
  const gateway = fakeGateway(respond);
  const generate = makeAgentGenerate(
    agent(options.agent),
    settingsFor(config, options.settings),
    gateway.generate,
    options.projectId,
  );
  const response = await generate(request);
  return { response, calls: gateway.calls };
}

async function failureCode(
  config: ModelServiceConfig,
  request: AgentRequest,
  respond: ReplySource,
  options: {
    agent?: Parameters<typeof agent>[0];
    settings?: Parameters<typeof settingsFor>[1];
    projectId?: ProjectId;
  } = {},
): Promise<AgentGenerationError> {
  try {
    await runGenerate(config, request, respond, options);
  } catch (error) {
    expect(error).toBeInstanceOf(AgentGenerationError);
    return error as AgentGenerationError;
  }
  throw new Error("Expected agent generation to fail.");
}

const protocolCases = [
  "openai-chat",
  "openai-responses",
  "anthropic-messages",
  "gemini",
] as const satisfies readonly ModelServiceProtocol[];

describe("agent turn generation", () => {
  it.each(protocolCases)(
    "builds a native %s maintenance request and parses tool calls",
    async (protocol) => {
      const prompt = "Inspect the workspace and propose changes.";
      const { response, calls } = await runGenerate(
        service(protocol),
        { prompt, tools: [readTool, proposeTool] },
        {
          status: 200,
          body: wireCall(protocol, "call_a", "read", { path: "src/a.ts" }),
        },
      );
      expect(calls).toHaveLength(1);
      const input = calls[0]!;
      expect(input).toMatchObject({ protocol, serviceId, modelId: "model", serviceRevision: 0 });
      const body = input.body;
      if (protocol === "gemini") expect(body.stream).toBeUndefined();
      else expect(body.stream).toBe(false);
      expect(JSON.stringify(body)).toContain("cox_project_knowledge_propose");
      expect(response.calls).toEqual([
        { id: "call_a", name: "read", arguments: { path: "src/a.ts" } },
      ]);
      if (protocol === "openai-chat") {
        expect(body.model).toBe("model");
        expect(body.max_tokens).toBe(8192);
        expect(body.messages).toEqual([{ role: "user", content: prompt }]);
        expect((body.tools as readonly unknown[])[0]).toMatchObject({
          type: "function",
          function: { name: "read" },
        });
      } else if (protocol === "openai-responses") {
        expect(body.model).toBe("model");
        expect(body.input).toBe(prompt);
        expect(body.max_output_tokens).toBe(8192);
        expect(body.store).toBe(false);
        expect(body.text).toBeUndefined();
        expect((body.tools as readonly unknown[])[0]).toMatchObject({
          type: "function",
          name: "read",
        });
      } else if (protocol === "anthropic-messages") {
        expect(body.model).toBe("model");
        expect(body.max_tokens).toBe(8192);
        expect(body.messages).toEqual([{ role: "user", content: prompt }]);
        expect((body.tools as readonly unknown[])[0]).toMatchObject({
          name: "read",
          input_schema: readTool.parameters,
        });
      } else {
        expect(body.max_tokens).toBeUndefined();
        expect((body.generationConfig as Record<string, unknown>).maxOutputTokens).toBe(8192);
        expect((body.tools as readonly unknown[])[0]).toMatchObject({
          functionDeclarations: [{ name: "read" }, { name: "cox_project_knowledge_propose" }],
        });
      }
    },
  );

  it.each(protocolCases)(
    "capture %s omits tools and returns injected calls for the caller to deny",
    async (protocol) => {
      const { response, calls } = await runGenerate(
        service(protocol),
        { prompt: "Extract durable memories." },
        {
          status: 200,
          body: wireCall(protocol, "call_injected", "cox_project_knowledge_propose", {
            suggestions: [],
          }),
        },
      );
      expect(calls).toHaveLength(1);
      const body = calls[0]!.body;
      expect(body.tools).toBeUndefined();
      expect(body.tool_choice).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain("cox_project_knowledge_propose");
      expect(response.calls).toHaveLength(1);
      expect(response.calls[0]).toMatchObject({ name: "cox_project_knowledge_propose" });
      if (protocol === "openai-responses") {
        expect(body.input).toBe("Extract durable memories.");
        expect(body.max_output_tokens).toBe(2048);
        expect(body.text).toEqual({ format: { type: "json_object" } });
        expect(body.store).toBe(false);
        expect(body.stream).toBe(false);
      } else if (protocol === "openai-chat") {
        expect(body.max_tokens).toBe(2048);
        expect(body.response_format).toBeUndefined();
        expect(body.text).toBeUndefined();
        expect(body.stream).toBe(false);
      } else if (protocol === "anthropic-messages") {
        expect(body.max_tokens).toBe(2048);
        expect(body.response_format).toBeUndefined();
        expect(body.text).toBeUndefined();
        expect(body.stream).toBe(false);
      } else {
        expect((body.generationConfig as Record<string, unknown>).maxOutputTokens).toBe(2048);
        expect(body.stream).toBeUndefined();
        expect(body.text).toBeUndefined();
        expect(body.response_format).toBeUndefined();
      }
    },
  );

  it("maps explicit provider reasoning, default reasoning, automatic low and output caps", async () => {
    const high = await runGenerate(
      service("openai-responses"),
      { prompt: "Check memories.", tools: [readTool] },
      { status: 200, body: wireText("openai-responses", "ok") },
      {
        agent: { selectionOptions: [{ id: "reasoningEffort", value: "high" }] },
        settings: { defaultReasoning: "medium" },
      },
    );
    expect(high.calls[0]!.body.reasoning).toEqual({ effort: "high" });
    expect(high.calls[0]!.body.max_output_tokens).toBe(8192);

    const fallback = await runGenerate(
      service("openai-responses", {
        models: [{ id: "model", capabilities: null, supportsReasoning: true }],
      }),
      { prompt: "Check memories." },
      { status: 200, body: wireText("openai-responses", "ok") },
      { settings: { defaultReasoning: "medium" } },
    );
    expect(fallback.calls[0]!.body.reasoning).toEqual({ effort: "medium" });
    expect(fallback.calls[0]!.body.max_output_tokens).toBe(8192);

    const automatic = await runGenerate(
      service("openai-chat", {
        models: [{ id: "model", capabilities: null, supportsReasoning: true }],
      }),
      { prompt: "Check memories." },
      { status: 200, body: wireText("openai-chat", "ok") },
    );
    expect(automatic.calls[0]!.body.reasoning_effort).toBe("low");
    expect(automatic.calls[0]!.body.max_tokens).toBe(8192);

    const disabled = await runGenerate(
      service("openai-responses", {
        models: [{ id: "model", capabilities: null, supportsReasoning: false }],
      }),
      { prompt: "Check memories." },
      { status: 200, body: wireText("openai-responses", "ok") },
      {
        agent: { selectionOptions: [{ id: "reasoningEffort", value: "high" }] },
        settings: { defaultReasoning: "medium" },
      },
    );
    expect(disabled.calls[0]!.body.reasoning).toBeUndefined();
    expect(disabled.calls[0]!.body.max_output_tokens).toBe(2048);

    const claude = await runGenerate(
      service("anthropic-messages"),
      { prompt: "Check memories." },
      { status: 200, body: wireText("anthropic-messages", "ok") },
      {
        agent: { selectionOptions: [{ id: "effort", value: "high" }] },
        settings: { driver: "claudeAgent" },
      },
    );
    expect(claude.calls[0]!.body.output_config).toEqual({ effort: "high" });
    expect(claude.calls[0]!.body.max_tokens).toBe(8192);

    const gemini = await runGenerate(
      service("gemini"),
      { prompt: "Check memories." },
      { status: 200, body: wireText("gemini", "ok") },
      {
        agent: {
          selectionModel: "cox/model",
          selectionOptions: [{ id: "thinking", value: "medium" }],
        },
        settings: { driver: "omp" },
      },
    );
    expect(
      (gemini.calls[0]!.body.generationConfig as Record<string, unknown>).thinkingConfig,
    ).toEqual({ thinkingLevel: "MEDIUM" });

    const tier = await runGenerate(
      service("openai-chat"),
      { prompt: "Check memories." },
      { status: 200, body: wireText("openai-chat", "ok") },
      {
        agent: {
          selectionOptions: [
            { id: "serviceTier", value: "priority" },
            { id: "fastMode", value: true },
          ],
        },
      },
    );
    expect(tier.calls[0]!.body.service_tier).toBe("priority");

    const fast = await runGenerate(
      service("anthropic-messages"),
      { prompt: "Check memories." },
      { status: 200, body: wireText("anthropic-messages", "ok") },
      { agent: { selectionOptions: [{ id: "fastMode", value: true }] } },
    );
    expect(fast.calls[0]!.body.service_tier).toBe("fast");

    const cappedHigh = await runGenerate(
      service("openai-responses", {
        models: [
          { id: "model", capabilities: null, supportsReasoning: true, maxOutputTokens: 16384 },
        ],
      }),
      { prompt: "Check memories." },
      { status: 200, body: wireText("openai-responses", "ok") },
    );
    expect(cappedHigh.calls[0]!.body.max_output_tokens).toBe(8192);

    const cappedLow = await runGenerate(
      service("openai-chat", {
        models: [{ id: "model", capabilities: null, maxOutputTokens: 4096 }],
      }),
      { prompt: "Check memories." },
      { status: 200, body: wireText("openai-chat", "ok") },
    );
    expect(cappedLow.calls[0]!.body.max_tokens).toBe(2048);

    const honored = await runGenerate(
      service("openai-responses", {
        models: [
          { id: "model", capabilities: null, supportsReasoning: true, maxOutputTokens: 4096 },
        ],
      }),
      { prompt: "Check memories." },
      { status: 200, body: wireText("openai-responses", "ok") },
    );
    expect(honored.calls[0]!.body.max_output_tokens).toBe(4096);
  });

  it("retries once when the gateway reports an explicit unsupported reasoning or text field", async () => {
    for (const [status, field, omitted] of [
      [400, "reasoning", "reasoning"],
      [422, "text", "text"],
    ] as const) {
      const { calls, response } = await runGenerate(
        service("openai-responses", {
          models: [{ id: "model", capabilities: null, supportsReasoning: true }],
        }),
        { prompt: "Extract memories." },
        (_input, call) =>
          call === 0
            ? { status, body: { error: { message: `Unsupported ${field}` } }, unsupported: [field] }
            : { status: 200, body: wireText("openai-responses", '{"memories":[]}') },
      );
      expect(response.text).toBe('{"memories":[]}');
      expect(calls).toHaveLength(2);
      const first = calls[0]!.body;
      const second = calls[1]!.body;
      expect(first.reasoning).toEqual({ effort: "low" });
      expect(first.text).toEqual({ format: { type: "json_object" } });
      expect(second.input).toBe(first.input);
      expect(second.max_output_tokens).toBe(first.max_output_tokens);
      expect(second.store).toBe(false);
      expect(second.stream).toBe(false);
      if (omitted === "reasoning") {
        expect(second.reasoning).toBeUndefined();
        expect(second.text).toEqual(first.text);
      } else {
        expect(second.text).toBeUndefined();
        expect(second.reasoning).toEqual(first.reasoning);
      }
    }
  });

  it("does not retry unless an explicit optional field was rejected", async () => {
    const repeated = await failureCode(
      service("openai-responses", {
        models: [{ id: "model", capabilities: null, supportsReasoning: true }],
      }),
      { prompt: "Extract memories." },
      {
        status: 400,
        body: { error: { message: "Unsupported reasoning" } },
        unsupported: ["reasoning"],
      },
    );
    expect(repeated.code).toBe("http_status");
    expect(repeated.details.httpStatus).toBe(400);

    const gateway = fakeGateway({
      status: 400,
      body: { error: { message: "The request body is invalid." } },
    });
    const generate = makeAgentGenerate(
      agent(),
      settingsFor(
        service("openai-responses", {
          models: [{ id: "model", capabilities: null, supportsReasoning: true }],
        }),
      ),
      gateway.generate,
    );
    const generic = await generate({ prompt: "Extract memories." }).then(
      () => new Error("Expected failure."),
      (error: unknown) => error,
    );
    expect(generic).toBeInstanceOf(AgentGenerationError);
    expect((generic as AgentGenerationError).code).toBe("http_status");
    expect(gateway.calls).toHaveLength(1);

    const noRetry = await runGenerate(
      service("openai-responses"),
      { prompt: "Check memories.", tools: [readTool] },
      (_input, call) =>
        call === 0
          ? { status: 403, body: { error: "forbidden" }, unsupported: ["reasoning"] }
          : { status: 200, body: wireText("openai-responses", "ok") },
    ).then(
      () => new Error("Expected failure."),
      (error: unknown) => error,
    );
    expect(noRetry).toBeInstanceOf(AgentGenerationError);
    expect((noRetry as AgentGenerationError).code).toBe("http_status");

    const secondRejection = await runGenerate(
      service("openai-responses", {
        models: [{ id: "model", capabilities: null, supportsReasoning: true }],
      }),
      { prompt: "Extract memories." },
      {
        status: 400,
        body: { error: { message: "Unsupported reasoning" } },
        unsupported: ["reasoning"],
      },
    ).then(
      () => new Error("Expected failure."),
      (error: unknown) => error,
    );
    expect(secondRejection).toBeInstanceOf(AgentGenerationError);
    expect((secondRejection as AgentGenerationError).code).toBe("http_status");
  });

  it("classifies gateway failures, malformed envelopes and truncated output", async () => {
    const code = async (
      protocol: ModelServiceProtocol,
      respond: ReplySource,
      request: AgentRequest = { prompt: "Check." },
    ) => (await failureCode(service(protocol), request, respond)).code;

    expect(
      await code("openai-chat", { status: 200, body: undefined, code: "response_limit" }),
    ).toBe("response_limit");
    expect(
      await code("openai-chat", { status: 400, body: undefined, code: "response_limit" }),
    ).toBe("response_limit");
    expect(
      await code("openai-chat", { status: 200, body: undefined, code: "json_parse_error" }),
    ).toBe("upstream_error");
    expect(
      await code("openai-responses", {
        status: 200,
        body: { error: { message: "bad" } },
        code: "upstream_error",
      }),
    ).toBe("upstream_error");
    expect(await code("openai-chat", { status: 403, body: {} })).toBe("http_status");
    const redirect = await failureCode(
      service("openai-chat"),
      { prompt: "Check." },
      {
        status: 302,
        body: undefined,
      },
    );
    expect(redirect.details.httpStatus).toBe(302);

    const unavailable = await failureCode(
      service("openai-chat"),
      { prompt: "Check." },
      new ModelServiceError({ status: 503, detail: "unavailable" }),
    );
    expect(unavailable.code).toBe("model_unavailable");
    const transport = await failureCode(
      service("openai-chat"),
      { prompt: "Check." },
      new ModelServiceError({ status: 502, detail: "failed" }),
    );
    expect(transport.code).toBe("request_failed");
    const routing = await failureCode(
      service("openai-chat"),
      { prompt: "Check." },
      new ModelServiceError({ status: 422, detail: "routing" }),
    );
    expect(routing.code).toBe("http_status");
    expect(routing.details.httpStatus).toBe(422);

    for (const protocol of protocolCases)
      expect(await code(protocol, { status: 200, body: { unexpected: true } })).toBe(
        "upstream_error",
      );

    const malformedReasoning = await failureCode(
      service("openai-responses"),
      { prompt: "Check." },
      {
        status: 200,
        body: {
          status: "completed",
          output: [
            {
              type: "reasoning",
              summary: [{ type: "summary_text", text: "thinking", forged: true }],
            },
            { type: "function_call", call_id: "call_a", name: "read", arguments: "{}" },
          ],
        },
      },
    );
    expect(malformedReasoning.code).toBe("upstream_error");

    expect(
      await code("openai-responses", {
        status: 200,
        body: {
          status: "completed",
          output: [
            {
              type: "reasoning",
              summary: [{ type: "summary_text", text: "thinking" }],
            },
          ],
        },
      }),
    ).toBe("empty_output");
    expect(await code("openai-chat", { status: 200, body: { choices: [] } })).toBe("empty_output");
    expect(
      await code("anthropic-messages", {
        status: 200,
        body: { type: "message", content: [], stop_reason: "end_turn" },
      }),
    ).toBe("empty_output");
    expect(
      await code("gemini", {
        status: 200,
        body: { candidates: [{ content: { role: "model", parts: [] }, finishReason: "STOP" }] },
      }),
    ).toBe("empty_output");

    const incompleteResponses = await failureCode(
      service("openai-responses"),
      { prompt: "Check." },
      {
        status: 200,
        body: {
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
          output: [{ type: "message", content: [{ type: "output_text", text: "partial" }] }],
        },
      },
    );
    expect(incompleteResponses.code).toBe("incomplete_output");
    expect(incompleteResponses.details.reason).toBe("max_output_tokens");

    const chatLength = await failureCode(
      service("openai-chat"),
      { prompt: "Check." },
      {
        status: 200,
        body: {
          choices: [{ message: { content: "partial" }, finish_reason: "length" }],
        },
      },
    );
    expect(chatLength.code).toBe("incomplete_output");
    expect(chatLength.details.reason).toBe("max_output_tokens");

    const truncatedArgs = await failureCode(
      service("openai-chat"),
      { prompt: "Check." },
      {
        status: 200,
        body: {
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: "call_a",
                    type: "function",
                    function: { name: "read", arguments: '{"path":' },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        },
      },
    );
    expect(truncatedArgs.code).toBe("json_parse_error");

    const missingName = await failureCode(
      service("openai-chat"),
      { prompt: "Check." },
      {
        status: 200,
        body: {
          choices: [
            {
              message: {
                content: null,
                tool_calls: [{ id: "call_a", type: "function", function: { arguments: "{}" } }],
              },
              finish_reason: "tool_calls",
            },
          ],
        },
      },
    );
    expect(missingName.code).toBe("upstream_error");

    const anthropicMax = await failureCode(
      service("anthropic-messages"),
      { prompt: "Check." },
      {
        status: 200,
        body: {
          type: "message",
          content: [{ type: "text", text: "partial" }],
          stop_reason: "max_tokens",
        },
      },
    );
    expect(anthropicMax.code).toBe("incomplete_output");
    expect(anthropicMax.details.reason).toBe("max_output_tokens");

    const geminiMax = await failureCode(
      service("gemini"),
      { prompt: "Check." },
      {
        status: 200,
        body: {
          candidates: [
            {
              content: { role: "model", parts: [{ text: "partial" }] },
              finishReason: "MAX_TOKENS",
            },
          ],
        },
      },
    );
    expect(geminiMax.code).toBe("incomplete_output");
    expect(geminiMax.details.reason).toBe("max_output_tokens");
  });

  it("replays protocol-native reasoning, signatures and tool results", async () => {
    const call = { id: "call_a", name: "read", arguments: { path: "a.ts" } };
    const baseRequest = {
      prompt: "Check memories.",
      tools: [readTool],
      history: [{ calls: [call], results: ["file body"] }],
    };
    const responseFor = (protocol: ModelServiceProtocol) =>
      ({ status: 200, body: wireText(protocol, "ok") }) as GatewayReply;

    const responses = await runGenerate(
      service("openai-responses"),
      { prompt: "Check memories.", tools: [readTool] },
      {
        status: 200,
        body: {
          status: "completed",
          output: [
            {
              type: "reasoning",
              id: "rs_item",
              summary: [{ type: "summary_text", text: "thinking" }],
              encrypted_content: "encrypted",
            },
            {
              type: "function_call",
              id: "fc_item",
              call_id: "call_a",
              name: "read",
              arguments: '{"path":"a.ts"}',
            },
          ],
        },
      },
    );
    expect(responses.response.calls).toEqual([call]);
    const responsesReplay = await runGenerate(
      service("openai-responses"),
      {
        ...baseRequest,
        history: [
          {
            calls: responses.response.calls,
            results: ["file body"],
            replay: responses.response.replay,
          },
        ],
      },
      responseFor("openai-responses"),
    );
    const responsesInput = responsesReplay.calls[0]!.body.input as readonly Record<
      string,
      unknown
    >[];
    expect(JSON.stringify(responsesInput)).toContain("encrypted");
    expect(JSON.stringify(responsesInput)).toContain("file body");
    expect(responsesInput.at(-1)).toEqual({
      type: "function_call_output",
      call_id: "call_a",
      output: "file body",
    });

    const chat = await runGenerate(
      service("openai-chat"),
      { prompt: "Check memories.", tools: [readTool] },
      {
        status: 200,
        body: {
          choices: [
            {
              message: {
                role: "assistant",
                content: "prior text",
                reasoning_content: "prior thinking",
                tool_calls: [
                  {
                    id: "call_a",
                    type: "function",
                    function: { name: "read", arguments: '{"path":"a.ts"}' },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        },
      },
    );
    expect(chat.response.calls).toEqual([call]);
    const chatReplay = await runGenerate(
      service("openai-chat"),
      {
        ...baseRequest,
        history: [
          {
            calls: chat.response.calls,
            results: ["file body"],
            replay: chat.response.replay,
          },
        ],
      },
      responseFor("openai-chat"),
    );
    const chatMessages = chatReplay.calls[0]!.body.messages as readonly Record<string, unknown>[];
    expect(chatMessages[1]).toMatchObject({
      role: "assistant",
      content: "prior text",
      reasoning_content: "prior thinking",
    });
    expect(chatMessages[2]).toMatchObject({
      role: "tool",
      tool_call_id: "call_a",
      content: "file body",
    });

    const anthropic = await runGenerate(
      service("anthropic-messages"),
      { prompt: "Check memories.", tools: [readTool] },
      {
        status: 200,
        body: {
          type: "message",
          content: [
            { type: "thinking", thinking: "prior thinking", signature: "sig" },
            { type: "tool_use", id: "call_a", name: "read", input: { path: "a.ts" } },
          ],
          stop_reason: "tool_use",
        },
      },
    );
    expect(anthropic.response.calls).toEqual([call]);
    const anthropicReplay = await runGenerate(
      service("anthropic-messages"),
      {
        ...baseRequest,
        history: [
          {
            calls: anthropic.response.calls,
            results: ["file body"],
            replay: anthropic.response.replay,
          },
        ],
      },
      responseFor("anthropic-messages"),
    );
    const anthropicMessages = anthropicReplay.calls[0]!.body.messages as readonly Record<
      string,
      unknown
    >[];
    expect(JSON.stringify(anthropicMessages[1])).toContain("sig");
    expect(JSON.stringify(anthropicMessages[1])).toContain("prior thinking");
    expect(JSON.stringify(anthropicMessages[2])).toContain("tool_result");

    const gemini = await runGenerate(
      service("gemini"),
      { prompt: "Check memories.", tools: [readTool] },
      {
        status: 200,
        body: {
          candidates: [
            {
              content: {
                role: "model",
                parts: [
                  { text: "prior thinking", thought: true, thoughtSignature: "gsig" },
                  {
                    functionCall: { id: "call_a", name: "read", args: { path: "a.ts" } },
                    thoughtSignature: "fsig",
                  },
                ],
              },
              finishReason: "STOP",
            },
          ],
        },
      },
    );
    expect(gemini.response.calls).toEqual([call]);
    const geminiReplay = await runGenerate(
      service("gemini"),
      {
        ...baseRequest,
        history: [
          {
            calls: gemini.response.calls,
            results: ["file body"],
            replay: gemini.response.replay,
          },
        ],
      },
      responseFor("gemini"),
    );
    const geminiContents = geminiReplay.calls[0]!.body.contents as readonly Record<
      string,
      unknown
    >[];
    expect(JSON.stringify(geminiContents[1])).toContain("gsig");
    expect(JSON.stringify(geminiContents[1])).toContain("fsig");
    expect(geminiContents[2]).toEqual({
      role: "user",
      parts: [
        {
          functionResponse: {
            id: "call_a",
            name: "read",
            response: { result: "file body" },
          },
        },
      ],
    });

    const geminiNoId = await runGenerate(
      service("gemini"),
      { prompt: "Check memories.", tools: [readTool] },
      {
        status: 200,
        body: {
          candidates: [
            {
              content: {
                role: "model",
                parts: [{ functionCall: { name: "read", args: { path: "b.ts" } } }],
              },
              finishReason: "STOP",
            },
          ],
        },
      },
    );
    expect(geminiNoId.response.calls).toEqual([
      { id: "call_0", name: "read", arguments: { path: "b.ts" } },
    ]);
    const geminiNoIdReplay = await runGenerate(
      service("gemini"),
      {
        ...baseRequest,
        history: [
          {
            calls: geminiNoId.response.calls,
            results: ["second body"],
            replay: geminiNoId.response.replay,
          },
        ],
      },
      responseFor("gemini"),
    );
    const geminiNoIdContents = geminiNoIdReplay.calls[0]!.body.contents as readonly Record<
      string,
      unknown
    >[];
    expect(geminiNoIdContents[1]).toEqual({
      role: "model",
      parts: [{ functionCall: { name: "read", args: { path: "b.ts" } } }],
    });
    expect(geminiNoIdContents[2]).toEqual({
      role: "user",
      parts: [{ functionResponse: { name: "read", response: { result: "second body" } } }],
    });
    expect(JSON.stringify(geminiNoIdContents)).not.toContain("call_0");

    const synthesized = await runGenerate(
      service("openai-chat"),
      baseRequest,
      responseFor("openai-chat"),
    );
    const synthesizedMessages = synthesized.calls[0]!.body.messages as readonly Record<
      string,
      unknown
    >[];
    expect(synthesizedMessages[1]).toMatchObject({
      role: "assistant",
      tool_calls: [{ id: "call_a", function: { name: "read" } }],
    });

    for (const badReplay of [
      "arbitrary",
      { protocol: "gemini", data: { text: "", thinking: [] } },
      { protocol: "openai-chat", data: { text: null } },
      { protocol: "openai-chat", data: { text: null, extra: true } },
      {
        protocol: "openai-chat",
        data: { text: null },
        unexpected: true,
      },
    ]) {
      const replayError = await failureCode(
        service("openai-chat"),
        {
          ...baseRequest,
          history: [{ calls: [call], results: ["file body"], replay: badReplay }],
        },
        responseFor("openai-chat"),
      );
      expect(replayError.code).toBe("validation_rejected");
    }

    const crossProtocol = await failureCode(
      service("openai-chat"),
      {
        ...baseRequest,
        history: [
          {
            calls: responses.response.calls,
            results: ["file body"],
            replay: responses.response.replay,
          },
        ],
      },
      responseFor("openai-chat"),
    );
    expect(crossProtocol.code).toBe("validation_rejected");

    const historyWithoutTools = await failureCode(
      service("openai-chat"),
      { prompt: "Check.", history: [{ calls: [call], results: ["file body"] }] },
      responseFor("openai-chat"),
    );
    expect(historyWithoutTools.code).toBe("validation_rejected");
  });

  it("honors project provider overrides and forwards the project id", async () => {
    const projectId = ProjectId.make("project-a");
    const config = service("openai-chat");
    const response: GatewayReply = { status: 200, body: wireText("openai-chat", "ok") };
    const base = settingsFor(config);

    const disabledGateway = fakeGateway(response);
    const disabled: ServerSettings = {
      ...base,
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    };
    expect(() => makeAgentGenerate(agent(), disabled, disabledGateway.generate, projectId)).toThrow(
      AgentGenerationError,
    );
    expect(disabledGateway.calls).toHaveLength(0);

    const enabledGateway = fakeGateway(response);
    const enabled: ServerSettings = {
      ...base,
      providerInstances: {
        [instanceId]: { ...base.providerInstances[instanceId]!, enabled: false },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: true } } },
      },
    };
    expect(() => makeAgentGenerate(agent(), enabled, enabledGateway.generate)).toThrow(
      AgentGenerationError,
    );
    const generate = makeAgentGenerate(agent(), enabled, enabledGateway.generate, projectId);
    const result = await generate({ prompt: "Check memories." });
    expect(result.text).toBe("ok");
    expect(enabledGateway.calls).toHaveLength(1);
    expect(enabledGateway.calls[0]!.projectId).toBe(projectId);

    const global = await runGenerate(config, { prompt: "Check memories." }, response);
    expect(global.calls[0]!.projectId).toBeUndefined();
  });

  it("validates the selected target and model endpoint before calling the gateway", async () => {
    const config = service("openai-chat");
    const gateway = fakeGateway({ status: 200, body: wireText("openai-chat", "ok") });
    const invalidSettings = [
      settingsFor(config, { instances: false }),
      settingsFor(service("openai-chat", { enabled: false })),
      settingsFor(
        service("openai-chat", {
          models: [{ id: "model", capabilities: null, protocols: ["gemini"] }],
        }),
      ),
      settingsFor(service("openai-chat", { baseUrl: "http://192.0.2.1:9" })),
    ];
    for (const current of invalidSettings) {
      expect(() => makeAgentGenerate(agent(), current, gateway.generate)).toThrow(
        AgentGenerationError,
      );
    }
    expect(() =>
      makeAgentGenerate(agent({ serviceRevision: 1 }), settingsFor(config), gateway.generate),
    ).toThrow(AgentGenerationError);
    expect(gateway.calls).toHaveLength(0);
  });

  it.each(["sk-local-secret-key", "sk-backup-channel-key"])(
    "rejects configured secrets in prompts and maintenance responses (%s)",
    async (secret) => {
      const config = service("openai-chat", {
        staticChannels: [{ id: "backup", name: "Backup", apiKey: "sk-backup-channel-key" }],
      });
      const gateway = fakeGateway({
        status: 200,
        body: wireCall("openai-chat", "call_a", "cox_project_knowledge_propose", {
          suggestions: [],
        }),
      });
      const generate = makeAgentGenerate(agent(), settingsFor(config), gateway.generate);
      const promptError = await generate({
        prompt: `The value ${secret} is configured.`,
        tools: [proposeTool],
      }).then(
        () => new Error("Expected failure."),
        (error: unknown) => error,
      );
      expect(promptError).toBeInstanceOf(AgentGenerationError);
      expect((promptError as AgentGenerationError).code).toBe("validation_rejected");
      expect(gateway.calls).toHaveLength(0);

      const leaked = await failureCode(
        config,
        { prompt: "Check memories.", tools: [proposeTool] },
        {
          status: 200,
          body: wireCall("openai-chat", "call_a", "cox_project_knowledge_propose", {
            suggestions: [
              {
                title: "Echo",
                body: `value ${secret}`,
                reason: "r",
                ids: [],
                kind: "distill",
              },
            ],
          }),
        },
      );
      expect(leaked.code).toBe("validation_rejected");
      expect(JSON.stringify(leaked)).not.toContain(secret);
    },
  );

  it("accepts driver-backed services without a static base URL", async () => {
    const config = service("openai-chat", {
      baseUrl: "",
      driver: { kind: "fixture", config: {}, secrets: {} },
    });
    const gateway = fakeGateway({
      status: 200,
      body: wireText("openai-chat", "ok"),
    });
    const generate = makeAgentGenerate(agent(), settingsFor(config), gateway.generate);
    const response = await generate({ prompt: "Check memories." });
    expect(response.text).toBe("ok");
    expect(gateway.calls).toHaveLength(1);
    expect(gateway.calls[0]!.modelId).toBe("model");
  });

  it("rejects driver-backed services with a forbidden static base URL", () => {
    const config = service("openai-chat", {
      baseUrl: "http://192.0.2.1:9",
      driver: { kind: "fixture", config: {}, secrets: {} },
    });
    const gateway = fakeGateway({
      status: 200,
      body: wireText("openai-chat", "ok"),
    });
    expect(() => makeAgentGenerate(agent(), settingsFor(config), gateway.generate)).toThrow(
      AgentGenerationError,
    );
    expect(gateway.calls).toHaveLength(0);
  });
});
