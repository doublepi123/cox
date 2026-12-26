import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import {
  applyPreferredCodexDefaultModel,
  codexSupportedRuntimeModes,
  mapCodexModelCapabilities,
  parseCodexModelListResponse,
  probeCodexSkillsForCwd,
  shouldRefreshCodexProviderOnInterval,
} from "./CodexProvider.ts";

it.effect.each([true, false])(
  "waits for remote plugin skills on the first scan with bounded fallback (notified: %s)",
  (notified) =>
    Effect.gen(function* () {
      const output = yield* Queue.unbounded<Uint8Array, Cause.Done>();
      const installed = yield* Deferred.make<void>();
      const send = (frame: unknown) =>
        Queue.offer(output, new TextEncoder().encode(`${JSON.stringify(frame)}\n`));
      let ready = false;
      let scans = 0;
      const spawner = ChildProcessSpawner.make(() =>
        Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(900_001),
            exitCode: Effect.never,
            isRunning: Effect.succeed(true),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.forEach((chunk: string | Uint8Array) =>
              Effect.gen(function* () {
                const { id, method } = JSON.parse(
                  typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
                ) as { id?: number; method: string };
                if (id === undefined) return;
                if (method === "initialize") {
                  yield* send({
                    id,
                    result: {
                      codexHome: "/mock",
                      platformFamily: "unix",
                      platformOs: "linux",
                      userAgent: "codex/mock",
                    },
                  });
                } else if (method === "plugin/installed") {
                  const plugin = {
                    id: "audiogen@openai-curated-remote",
                    name: "audiogen",
                    source: { type: "remote" },
                    installed: true,
                    enabled: true,
                    authPolicy: "ON_USE",
                    installPolicy: "AVAILABLE",
                  };
                  yield* send({
                    id,
                    result: { marketplaces: [{ name: "mock", plugins: [plugin] }] },
                  });
                  yield* Deferred.succeed(installed, undefined);
                } else if (method === "skills/list") {
                  scans++;
                  const skill = {
                    name: "audiogen:generate-audio",
                    pluginId: "audiogen@openai-curated-remote",
                    path: "/mock/SKILL.md",
                    enabled: true,
                    description: "Mock plugin",
                    scope: "user",
                  };
                  const data = [{ cwd: "/mock", errors: [], skills: ready ? [skill] : [] }];
                  yield* send({ id, result: { data } });
                }
              }),
            ),
            stdout: Stream.fromQueue(output),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        ),
      );
      const scan = yield* probeCodexSkillsForCwd({
        binaryPath: "codex",
        cwd: "/mock",
        environment: {},
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.forkChild,
      );
      yield* Deferred.await(installed);
      yield* TestClock.adjust("1 second");
      assert.equal(scans, 0);
      if (notified) {
        ready = true;
        yield* send({ method: "skills/changed", params: {} });
      } else {
        yield* TestClock.adjust("1 second");
      }
      const skills = yield* Fiber.join(scan);
      assert.equal(scans, 1);
      assert.deepEqual(
        skills.map((skill) => skill.displayName),
        notified ? ["Sound"] : [],
      );
    }).pipe(Effect.scoped, Effect.provideService(HostProcess.Platform, "linux")),
);

it.each(["gpt-test", "qwen-model", "vendor/exact"])(
  "adds native Codex Ultra when %s supports max",
  (model) => {
    const capabilities = mapCodexModelCapabilities({
      id: model,
      model,
      displayName: model,
      description: "Test",
      hidden: false,
      isDefault: false,
      defaultReasoningEffort: "max",
      supportedReasoningEfforts: [
        { reasoningEffort: "high", description: "High" },
        { reasoningEffort: "max", description: "Maximum" },
      ],
    });
    assert.deepEqual(capabilities.optionDescriptors?.[0], {
      id: "reasoningEffort",
      label: "Reasoning",
      currentValue: "max",
      type: "select",
      options: [
        { id: "high", label: "High" },
        { id: "max", label: "Max", isDefault: true },
        { id: "ultra", label: "Ultra", description: "Enable Codex Ultra mode" },
      ],
    });
  },
);

it("maps current Codex model capability fields", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: [],
    defaultReasoningEffort: "super-high",
    description: "Test model",
    displayName: "GPT Test",
    hidden: false,
    id: "gpt-test",
    isDefault: true,
    model: "gpt-test",
    defaultServiceTier: "flex",
    serviceTiers: [
      {
        id: "priority",
        name: "Fast",
        description: "Lower latency responses.",
      },
      {
        id: "flex",
        name: "Flex",
        description: "Lower-cost asynchronous routing.",
      },
    ],
    supportedReasoningEfforts: [
      {
        description: "Maximum reasoning",
        reasoningEffort: "super-high",
      },
    ],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      options: [{ id: "super-high", label: "super-high", isDefault: true }],
      currentValue: "super-high",
    },
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      options: [
        { id: "default", label: "Standard" },
        {
          id: "priority",
          label: "Fast",
          description: "Lower latency responses.",
        },
        {
          id: "flex",
          label: "Flex",
          description: "Lower-cost asynchronous routing.",
          isDefault: true,
        },
      ],
      currentValue: "flex",
    },
  ]);
});

it("uses standard routing when the catalog has no default service tier", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: ["fast"],
    defaultReasoningEffort: "medium",
    defaultServiceTier: null,
    description: "Test model",
    displayName: "GPT Test",
    hidden: false,
    id: "gpt-test",
    isDefault: true,
    model: "gpt-test",
    serviceTiers: [
      {
        id: "priority",
        name: "Fast",
        description: "1.5x speed, increased usage",
      },
      {
        id: "ultrafast",
        name: "Ultrafast",
        description: "The fastest available responses for latency-sensitive work.",
      },
    ],
    supportedReasoningEfforts: [],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      options: [
        { id: "default", label: "Standard", isDefault: true },
        {
          id: "priority",
          label: "Fast",
          description: "1.5x speed, increased usage",
        },
        {
          id: "ultrafast",
          label: "Ultrafast",
          description: "Even faster, more expensive",
        },
      ],
      currentValue: "default",
    },
  ]);
});

it("preserves Codex model display names verbatim", () => {
  const models = parseCodexModelListResponse({
    data: [
      {
        defaultReasoningEffort: "medium",
        description: "Test model",
        displayName: "custom-model",
        hidden: false,
        id: "custom-model",
        isDefault: false,
        model: "custom-model",
        supportedReasoningEfforts: [],
      },
    ],
  });

  assert.strictEqual(models[0]?.name, "custom-model");
});

it("marks the most preferred available model as default", () => {
  const models = applyPreferredCodexDefaultModel([
    { slug: "gpt-5.6-terra", name: "GPT-5.6-Terra", isCustom: false, capabilities: null },
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, isDefault: true, capabilities: null },
  ]);

  assert.deepStrictEqual(
    models.map((model) => ({ slug: model.slug, isDefault: model.isDefault })),
    [
      { slug: "gpt-5.6-terra", isDefault: true },
      { slug: "gpt-5.4", isDefault: undefined },
    ],
  );
});

it("ranks qualified Codex models while preserving their wire ids", () => {
  const models = applyPreferredCodexDefaultModel([
    {
      slug: "openai.gpt-5.6-luna",
      name: "Luna",
      isCustom: false,
      isDefault: true,
      capabilities: null,
    },
    { slug: "openai.gpt-5.6-sol", name: "Sol", isCustom: false, capabilities: null },
  ]);
  assert.deepStrictEqual(
    models.filter((model) => model.isDefault).map((model) => model.slug),
    ["openai.gpt-5.6-sol"],
  );
});

it("ignores custom models that shadow a preferred slug", () => {
  const models = applyPreferredCodexDefaultModel([
    { slug: "gpt-5.6-sol", name: "gpt-5.6-sol", isCustom: true, capabilities: null },
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, isDefault: true, capabilities: null },
  ]);

  assert.deepStrictEqual(models.find((model) => model.isDefault)?.slug, "gpt-5.4");
});

it("offers only the modes whose sandbox Codex's managed requirements allow", () => {
  assert.deepStrictEqual(
    codexSupportedRuntimeModes({
      requirements: { allowedSandboxModes: ["read-only", "workspace-write"] },
    }),
    ["approval-required", "auto-accept-edits", "auto"],
  );
  assert.deepStrictEqual(
    codexSupportedRuntimeModes({ requirements: { allowedSandboxModes: ["workspace-write"] } }),
    ["auto-accept-edits", "auto"],
  );
  assert.strictEqual(codexSupportedRuntimeModes({ requirements: null }), undefined);
  assert.strictEqual(codexSupportedRuntimeModes({ requirements: {} }), undefined);
  assert.strictEqual(codexSupportedRuntimeModes(undefined), undefined);
});

it("rechecks Codex on the interval only while it is unhealthy or its usage probe failed", () => {
  const provider = {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    status: "ready",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    version: "0.177.3",
    models: [],
    slashCommands: [],
    skills: [],
  } as const satisfies ServerProvider;
  assert.isFalse(shouldRefreshCodexProviderOnInterval(provider));
  assert.isFalse(
    shouldRefreshCodexProviderOnInterval({
      ...provider,
      status: "error",
      auth: { status: "unauthenticated" },
    }),
  );
  assert.isTrue(shouldRefreshCodexProviderOnInterval({ ...provider, status: "warning" }));
  assert.isTrue(
    shouldRefreshCodexProviderOnInterval({
      ...provider,
      usageLimits: {
        checkedAt: provider.checkedAt,
        windows: [],
        unavailable: { reason: "probeFailed" },
      },
    }),
  );
});
