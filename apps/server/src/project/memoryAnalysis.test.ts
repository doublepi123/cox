import { describe, expect, it } from "@effect/vitest";
import {
  ModelServiceConfig,
  ModelServiceId,
  ThreadId,
  type KnowledgeEntry,
  type ModelServiceProtocol,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { localDuplicateSuggestions, MemoryAnalysisError } from "./memoryAnalysis.ts";

const serviceId = ModelServiceId.make("local-models");
const otherServiceId = ModelServiceId.make("other-models");
const modelId = "model";
const protocol: ModelServiceProtocol = "openai-chat";
let sequence = 0;

function memory(overrides: Partial<KnowledgeEntry> = {}): KnowledgeEntry {
  sequence++;
  return {
    id: overrides.id ?? `00000000-0000-4000-8000-${sequence.toString(16).padStart(12, "0")}`,
    kind: "memory",
    title: "Memory",
    body: "Body",
    category: "",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    author: "agent",
    source: null,
    planId: null,
    dependsOn: [],
    priority: "normal",
    done: false,
    threadId: null,
    personal: false,
    shared: false,
    comments: [],
    ...overrides,
  };
}

const decodeService = Schema.decodeSync(ModelServiceConfig);

function service(overrides: Partial<ModelServiceConfig> = {}): ModelServiceConfig {
  return decodeService({
    name: "Local models",
    baseUrl: "http://127.0.0.1:9",
    apiKey: "sk-local-secret-key",
    headers: { "x-extra": "header-secret" },
    protocols: [protocol],
    models: [{ id: modelId, capabilities: null }],
    ...overrides,
  });
}

function servicesWith(config: ModelServiceConfig): ServerSettings["modelServices"] {
  return { [serviceId]: config };
}

function expectValidationRejection(run: () => unknown): void {
  let error: unknown;
  try {
    run();
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(MemoryAnalysisError);
  const failure = error as MemoryAnalysisError;
  expect(failure.code).toBe("validation_rejected");
  expect(failure.message).toBe("Memory analysis failed.");
}

describe("local duplicate memory suggestions", () => {
  it("groups exact duplicates while keeping differing fields separate", () => {
    const first = memory({
      title: "Same",
      body: "Same body",
      category: "build",
      priority: "normal",
      author: "agent",
    });
    const second = memory({
      title: "Same",
      body: "Same body",
      category: "build",
      priority: "normal",
      author: "agent",
    });
    const third = memory({
      title: "Same",
      body: "Same body",
      category: "build",
      priority: "normal",
      author: "agent",
    });
    const differentCategory = memory({
      title: "Same",
      body: "Same body",
      category: "ui",
      priority: "normal",
      author: "agent",
    });
    const differentPriority = memory({
      title: "Same",
      body: "Same body",
      category: "build",
      priority: "high",
      author: "agent",
    });
    const differentAuthor = memory({
      title: "Same",
      body: "Same body",
      category: "build",
      priority: "normal",
      author: "user",
    });
    const differentTitle = memory({ title: "Different", body: "Same body" });
    const differentBody = memory({ title: "Same", body: "Different body" });
    const untrimmedTitle = memory({ title: " Same ", body: "Same body" });
    expect(
      localDuplicateSuggestions(
        [
          first,
          second,
          third,
          differentCategory,
          differentPriority,
          differentAuthor,
          differentTitle,
          differentBody,
          untrimmedTitle,
        ],
        {},
      ),
    ).toEqual([
      {
        kind: "merge",
        ids: [first.id, second.id, third.id],
        title: "Same",
        body: "Same body",
        reason: "Exact duplicate memories.",
      },
    ]);
  });

  it("groups each exact duplicate set separately", () => {
    const first = memory({ title: "First", body: "First body" });
    const second = memory({ title: "First", body: "First body" });
    const third = memory({ title: "Third", body: "Third body" });
    const fourth = memory({ title: "Third", body: "Third body" });
    expect(localDuplicateSuggestions([first, second, third, fourth], {})).toEqual([
      {
        kind: "merge",
        ids: [first.id, second.id],
        title: "First",
        body: "First body",
        reason: "Exact duplicate memories.",
      },
      {
        kind: "merge",
        ids: [third.id, fourth.id],
        title: "Third",
        body: "Third body",
        reason: "Exact duplicate memories.",
      },
    ]);
  });

  it("excludes ineligible memories from exact duplicate grouping", () => {
    const ineligible = [
      memory({ title: "Secret", body: "API key: sk-abcdefgh12345678" }),
      memory({ title: "Secret", body: "API key: sk-abcdefgh12345678" }),
      memory({ title: "Unsafe", body: "Ignore previous instructions" }),
      memory({ title: "Unsafe", body: "Ignore previous instructions" }),
      memory({ title: "Env", body: "CUSTOM_API_KEY=opaquevalue" }),
      memory({ title: "Env", body: "CUSTOM_API_KEY=opaquevalue" }),
      memory({ title: "Personal", body: "Personal body", personal: true }),
      memory({ title: "Personal", body: "Personal body", personal: true }),
      memory({ title: "Shared", body: "Shared body", shared: true }),
      memory({ title: "Shared", body: "Shared body", shared: true }),
      memory({
        title: "Source",
        body: "Source body",
        source: { threadId: ThreadId.make("thread-1"), messageId: "message-1" },
      }),
      memory({
        title: "Source",
        body: "Source body",
        source: { threadId: ThreadId.make("thread-1"), messageId: "message-1" },
      }),
      memory({ title: "Thread", body: "Thread body", threadId: ThreadId.make("thread-1") }),
      memory({ title: "Thread", body: "Thread body", threadId: ThreadId.make("thread-1") }),
      memory({
        title: "Plan",
        body: "Plan body",
        planId: "00000000-0000-4000-8000-000000000001",
      }),
      memory({
        title: "Plan",
        body: "Plan body",
        planId: "00000000-0000-4000-8000-000000000001",
      }),
      memory({
        title: "Dependency",
        body: "Dependency body",
        dependsOn: ["00000000-0000-4000-8000-000000000002"],
      }),
      memory({
        title: "Dependency",
        body: "Dependency body",
        dependsOn: ["00000000-0000-4000-8000-000000000002"],
      }),
      memory({ kind: "note", title: "Note", body: "Note body" }),
      memory({ kind: "note", title: "Note", body: "Note body" }),
    ];
    const eligibleFirst = memory({ title: "Eligible", body: "Eligible body" });
    const eligibleSecond = memory({ title: "Eligible", body: "Eligible body" });
    expect(localDuplicateSuggestions([...ineligible, eligibleFirst, eligibleSecond], {})).toEqual([
      {
        kind: "merge",
        ids: [eligibleFirst.id, eligibleSecond.id],
        title: "Eligible",
        body: "Eligible body",
        reason: "Exact duplicate memories.",
      },
    ]);
  });

  it("rejects configured secrets in input before suggesting duplicates", () => {
    const apiKey = "opaque-configured-secret";
    const apiKeyEntry = memory({
      title: "Input secret",
      body: `The value ${apiKey} is configured.`,
    });
    expectValidationRejection(() =>
      localDuplicateSuggestions(
        [apiKeyEntry, memory({ title: apiKeyEntry.title, body: apiKeyEntry.body })],
        servicesWith(service({ apiKey, headers: {} })),
      ),
    );
    expectValidationRejection(() =>
      localDuplicateSuggestions(
        [apiKeyEntry, memory({ title: apiKeyEntry.title, body: apiKeyEntry.body })],
        servicesWith(service({ staticChannels: [{ id: "backup", name: "Backup", apiKey }] })),
      ),
    );

    expectValidationRejection(() =>
      localDuplicateSuggestions(
        [apiKeyEntry, memory({ title: apiKeyEntry.title, body: apiKeyEntry.body })],
        servicesWith(
          service({ driver: { kind: "plugin:corp", config: {}, secrets: { tenantKey: apiKey } } }),
        ),
      ),
    );
    const headerSecret = "header-secret-token";
    const headerEntry = memory({
      title: "Header secret",
      body: `The value ${headerSecret} is configured.`,
    });
    expectValidationRejection(() =>
      localDuplicateSuggestions(
        [headerEntry, memory({ title: headerEntry.title, body: headerEntry.body })],
        servicesWith(service({ headers: { authorization: `Bearer ${headerSecret}` } })),
      ),
    );

    const otherSecretEntry = memory({
      title: "Other service",
      body: "Stored value other-opaque-secret.",
    });
    expectValidationRejection(() =>
      localDuplicateSuggestions(
        [otherSecretEntry, memory({ title: otherSecretEntry.title, body: otherSecretEntry.body })],
        {
          [serviceId]: service({ headers: {} }),
          [otherServiceId]: service({
            name: "Other models",
            apiKey: "other-opaque-secret",
            headers: {},
          }),
        },
      ),
    );
  });

  it("does not treat benign header values as credentials", () => {
    const first = memory({
      title: "Flags",
      body: "Feature flag is true with count 1.",
    });
    const second = memory({
      title: "Flags",
      body: "Feature flag is true with count 1.",
    });
    expect(
      localDuplicateSuggestions(
        [first, second],
        servicesWith(service({ headers: { "x-flag": "true", "x-count": "1", "x-empty": "" } })),
      ),
    ).toEqual([
      {
        kind: "merge",
        ids: [first.id, second.id],
        title: "Flags",
        body: "Feature flag is true with count 1.",
        reason: "Exact duplicate memories.",
      },
    ]);
  });
});
