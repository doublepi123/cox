import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { OmoSettings } from "../settings.ts";
import {
  buildOmoTaskConfiguration,
  makeOmoRuntimeConfiguration,
  omoEnvironment,
  omoTaskConfiguration,
  prepareOmoConfiguration,
} from "./configuration.ts";

const settings = Schema.decodeSync(OmoSettings);
const unknownSettings = Schema.decodeUnknownSync(OmoSettings);

describe("OMO model configuration", () => {
  it("preserves dotted instance paths and escapes only exact dot segments", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const base = yield* fs.makeTempDirectoryScoped({ prefix: "cox-omo-instance-path-" });
        const config = settings({ binaryPath: path.join(base, "no-omo") });
        for (const [instanceId, directory] of [
          ["a.b", "a.b"],
          [".", "%2E"],
          ["..", "%2E%2E"],
        ] as const) {
          const prepared = yield* prepareOmoConfiguration(config, { PATH: "" }, base, instanceId);
          const instanceDirectory = path.join(base, "providers", "omo", directory);
          expect(prepared.settings.agentDir).toBe(path.join(instanceDirectory, "agent"));
          expect(prepared.settings.sessionDir).toBe(
            path.join(instanceDirectory, "agent", "sessions"),
          );
          expect(JSON.parse(prepared.environment.COX_OMO_TASK_CONFIG!).task.state_dir).toBe(
            path.join(instanceDirectory, "agent", "tasks"),
          );
          expect(prepared.environment.COX_OMO_MEMORY_HOME).toBe(
            path.join(instanceDirectory, "memory"),
          );
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    ));
  it("isolates global memory per Cox instance, independently of shared agent configuration and projects", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const base = yield* fs.makeTempDirectoryScoped({ prefix: "cox-omo-memory-config-" });
        const config = settings({
          agentDir: path.join(base, "shared-agent"),
          binaryPath: path.join(base, "no-omo"),
          categoryModels: { deep: "cox/expert" },
        });
        const first = yield* prepareOmoConfiguration(
          config,
          { OMO_MEMORY_HOME: "/outside", PATH: "" },
          base,
          "instance-a",
        );
        const second = yield* prepareOmoConfiguration(config, {}, base, "instance-b");
        expect(first.settings.agentDir).toBe(second.settings.agentDir);
        expect(first.environment.COX_OMO_MEMORY_HOME).toBe(
          path.join(base, "providers", "omo", "instance-a", "memory"),
        );
        expect(second.environment.COX_OMO_MEMORY_HOME).toBe(
          path.join(base, "providers", "omo", "instance-b", "memory"),
        );
        expect(first.environment.OMO_MEMORY_HOME).toBe(first.environment.COX_OMO_MEMORY_HOME);
        expect(JSON.parse(first.environment.COX_OMO_FIXED_ROLES!).categories).toEqual(["deep"]);
        const explicit = yield* prepareOmoConfiguration(
          { ...config, categoryModels: { deep: "" } },
          {},
          base,
          "instance-a",
        );
        expect(JSON.parse(explicit.environment.COX_OMO_FIXED_ROLES!).categories).toEqual([]);
        const traversal = yield* prepareOmoConfiguration(config, {}, base, "..");
        expect(traversal.environment.COX_OMO_MEMORY_HOME).toBe(
          path.join(base, "providers", "omo", "%2E%2E", "memory"),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    ));
  it("ignores a role thinking strength outside its managed model's catalog choices and warns", async () => {
    const config = settings({
      modelServiceManaged: true,
      provider: "cox",
      model: "main",
      customModels: [
        {
          slug: "cox/main",
          capabilities: {
            optionDescriptors: [
              {
                id: "thinking",
                label: "Thinking",
                type: "select",
                options: [{ id: "high", label: "High" }],
              },
            ],
          },
        },
      ],
      agentReasoning: { oracle: "high" },
    });
    expect(omoTaskConfiguration(config, "/tasks").agents.oracle).toMatchObject({
      reasoning: "high",
    });
    const unsupported = {
      ...config,
      modelServiceWarning: "Existing warning.",
      agentModels: { explore: "cox/gone" },
      agentReasoning: { oracle: "max", explore: "high" },
      categoryReasoning: { "deep-low": "max" },
    } as const;
    const native = omoTaskConfiguration(unsupported, "/tasks");
    expect(native.agents.oracle).toMatchObject({ models: ["cox/main"] });
    expect(native.agents.oracle).not.toHaveProperty("reasoning");
    expect(native.agents.explore).toEqual({ models: [], models_distribution: "round_robin" });
    expect(native.categories.deep).not.toHaveProperty("reasoning");
    await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const base = yield* fs.makeTempDirectoryScoped({ prefix: "cox-omo-reasoning-" });
        const binaryPath = path.join(base, "no-omo");
        const prepared = yield* prepareOmoConfiguration(
          { ...unsupported, binaryPath },
          { PATH: "" },
          base,
          "instance",
        );
        expect(prepared.settings.modelServiceWarning).toBe(
          "Existing warning. These OMO role thinking strengths are not supported by their models and were ignored: agent oracle (max on cox/main), category deep (max on cox/main). Choose a supported strength in settings.",
        );
        expect(
          JSON.parse(prepared.environment.COX_OMO_TASK_CONFIG!).agents.oracle,
        ).not.toHaveProperty("reasoning");
        const supported = yield* prepareOmoConfiguration(
          { ...config, binaryPath },
          { PATH: "" },
          base,
          "instance",
        );
        expect(supported.settings).not.toHaveProperty("modelServiceWarning");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );
  });
  it("passes per-role thinking strengths to native agents, categories and custom roles", () => {
    const native = omoTaskConfiguration(
      settings({
        provider: "cox",
        model: "main",
        agentModels: { "plan-reviewer": "cox/expert" },
        agentReasoning: { "plan-reviewer": "high", explore: "", custom_role: "max" },
        categoryReasoning: { quick: "off", deep: "xhigh" },
      }),
      "/tasks",
    );
    expect(native.agents["plan-reviewer"]).toMatchObject({
      models: ["cox/expert"],
      reasoning: "high",
    });
    expect(native.agents.explore).not.toHaveProperty("reasoning");
    expect(native.agents.custom_role).toMatchObject({ models: ["cox/main"], reasoning: "max" });
    expect(native.categories.quick).toMatchObject({ reasoning: "off" });
    expect(native.categories.deep).toMatchObject({ reasoning: "xhigh" });
    expect(() => unknownSettings({ agentReasoning: { oracle: "ultra" } })).toThrow();
    expect(() => unknownSettings({ categoryReasoning: { constructor: "high" } })).toThrow();
  });
  it("keeps mutable inheritance arrays before an independent main model is selected", () => {
    const native = omoTaskConfiguration(settings({}), "/tasks");
    expect(native.agents.explore).toEqual({ models: [], models_distribution: "round_robin" });
    expect(native.categories.quick).toEqual({ models: [], models_distribution: "round_robin" });
  });

  it("defaults to OMO Native roles and still writes saved legacy entries", () => {
    expect(Object.keys(omoTaskConfiguration(settings({}), "/tasks").agents)).toEqual([
      "explore",
      "librarian",
      "plan-consultant",
      "plan-reviewer",
    ]);
    expect(Object.keys(omoTaskConfiguration(settings({}), "/tasks").categories)).toEqual([
      "visual-engineering",
      "architect",
      "ultrabrain",
      "deep",
      "artistry",
      "quick",
      "unspecified-low",
      "unspecified-high",
      "writing",
    ]);
    const legacy = omoTaskConfiguration(
      settings({ agentModels: { sisyphus: "cox/expert" }, agentReasoning: { sisyphus: "high" } }),
      "/tasks",
    );
    expect(legacy.agents.sisyphus).toEqual({
      models: ["cox/expert"],
      models_distribution: "round_robin",
      reasoning: "high",
    });
  });

  it("uses the v5.1.168 role catalog only on current runtimes and folds retired categories", () => {
    const configured = settings({
      provider: "cox",
      model: "main",
      agentModels: { librarian: "cox/research", explore: "cox/main" },
      agentReasoning: { librarian: "high" },
      agentFallbacks: { librarian: ["cox/other"] },
      categoryModels: {
        ultrabrain: "cox/u",
        artistry: "cox/a",
        writing: "cox/w",
        git: "cox/g",
        quick: "cox/explicit",
      },
      categoryReasoning: { ultrabrain: "max", quick: "low" },
    });
    const current = buildOmoTaskConfiguration(configured, "/tasks", "5.1.180");
    expect(Object.keys(current.config.agents)).toEqual([
      "explore",
      "plan-consultant",
      "plan-reviewer",
    ]);
    expect(current.config.agents).not.toHaveProperty("librarian");
    expect(current.config.agents.explore).toMatchObject({
      models: ["cox/main"],
      models_distribution: "round_robin",
    });
    expect(Object.keys(current.config.categories)).toEqual([
      "visual-engineering",
      "architect",
      "deep",
      "quick",
      "unspecified-low",
      "unspecified-high",
    ]);
    expect(current.config.categories.deep).toMatchObject({
      models: ["cox/u"],
      models_distribution: "round_robin",
      reasoning: "max",
    });
    expect(current.config.categories["visual-engineering"]?.models).toEqual(["cox/a"]);
    expect(current.config.categories["unspecified-low"]?.models).toEqual(["cox/w"]);
    expect(current.config.categories.quick).toMatchObject({
      models: ["cox/explicit"],
      reasoning: "low",
    });
    expect(current.fixedRoles).toEqual({
      agents: ["explore"],
      categories: ["visual-engineering", "deep", "quick", "unspecified-low"],
    });

    for (const version of ["5.1.108", "5.1.164"]) {
      const previous = buildOmoTaskConfiguration(configured, "/tasks", version);
      expect(Object.keys(previous.config.agents)).toContain("librarian");
      expect(previous.config.agents.librarian).toMatchObject({
        models: [{ model: "cox/research", reasoning: "high" }, "cox/other"],
        models_distribution: "sequential",
      });
      expect(Object.keys(previous.config.categories)).toEqual([
        "visual-engineering",
        "architect",
        "ultrabrain",
        "deep",
        "artistry",
        "quick",
        "unspecified-low",
        "unspecified-high",
        "writing",
        "git",
      ]);
      expect(previous.config.categories.ultrabrain).toMatchObject({
        models: ["cox/u"],
        reasoning: "max",
      });
      expect(previous.config.categories.artistry?.models).toEqual(["cox/a"]);
      expect(previous.config.categories.writing?.models).toEqual(["cox/w"]);
      expect(previous.config.categories.git?.models).toEqual(["cox/g"]);
      expect(previous.fixedRoles.agents).toContain("librarian");
    }
  });

  it("reads the runtime package version when preparing role settings", async () => {
    if (process.platform === "win32") return;
    await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const base = yield* fs.makeTempDirectoryScoped({ prefix: "cox-omo-version-" });
        const packageRoot = path.join(base, "node_modules", "omo-ai");
        const binaryPath = path.join(packageRoot, "bin", "omo.js");
        yield* fs.makeDirectory(path.dirname(binaryPath), { recursive: true });
        yield* fs.writeFileString(binaryPath, "#!/usr/bin/env node\n", { mode: 0o755 });
        yield* fs.writeFileString(
          path.join(packageRoot, "package.json"),
          JSON.stringify({ name: "omo-ai", version: "5.1.180" }),
        );
        const prepared = yield* prepareOmoConfiguration(
          settings({
            binaryPath,
            provider: "cox",
            model: "main",
            agentModels: { librarian: "cox/research" },
            categoryModels: { ultrabrain: "cox/u" },
          }),
          { PATH: "" },
          base,
          "versioned",
        );
        const config = JSON.parse(prepared.environment.COX_OMO_TASK_CONFIG!);
        expect(Object.keys(config.agents)).toEqual(["explore", "plan-consultant", "plan-reviewer"]);
        expect(Object.keys(config.categories)).toEqual([
          "visual-engineering",
          "architect",
          "deep",
          "quick",
          "unspecified-low",
          "unspecified-high",
        ]);
        expect(config.categories.deep.models).toEqual(["cox/u"]);
        expect(prepared.environment.COX_OMO_PACKAGE_ROOT).toBe(packageRoot);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );
  });

  it("probes the launcher version when no runtime manifest is adjacent and injects the matching role config", async () => {
    if (process.platform === "win32") return;
    await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const base = yield* fs.makeTempDirectoryScoped({ prefix: "cox-omo-launcher-version-" });
        for (const version of ["5.1.180", "5.1.164"] as const) {
          const binaryPath = path.join(base, `launcher-${version}`, "bin", "omo");
          yield* fs.makeDirectory(path.dirname(binaryPath), { recursive: true });
          yield* fs.writeFileString(
            binaryPath,
            `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "omo ${version}"; exit 0; fi\nexit 1\n`,
            { mode: 0o755 },
          );
          const prepared = yield* prepareOmoConfiguration(
            settings({
              enabled: true,
              binaryPath,
              provider: "cox",
              model: "main",
              agentModels: { librarian: "cox/research" },
              categoryModels: { ultrabrain: "cox/u" },
            }),
            { PATH: "" },
            base,
            `launcher-${version}`,
          );
          expect(prepared.runtimeVersion).toBe(version);
          const config = JSON.parse(prepared.environment.COX_OMO_TASK_CONFIG!);
          const fixedRoles = JSON.parse(prepared.environment.COX_OMO_FIXED_ROLES!);
          if (version === "5.1.180") {
            expect(Object.keys(config.agents)).toEqual([
              "explore",
              "plan-consultant",
              "plan-reviewer",
            ]);
            expect(config.agents).not.toHaveProperty("librarian");
            expect(Object.keys(config.categories)).toEqual([
              "visual-engineering",
              "architect",
              "deep",
              "quick",
              "unspecified-low",
              "unspecified-high",
            ]);
            expect(config.categories.deep.models).toEqual(["cox/u"]);
            expect(fixedRoles.agents).not.toContain("librarian");
            expect(fixedRoles.categories).toContain("deep");
            expect(fixedRoles.categories).not.toContain("ultrabrain");
          } else {
            expect(Object.keys(config.agents)).toContain("librarian");
            expect(config.agents.librarian.models).toEqual(["cox/research"]);
            expect(Object.keys(config.categories)).toContain("ultrabrain");
            expect(config.categories.ultrabrain.models).toEqual(["cox/u"]);
            expect(fixedRoles.agents).toContain("librarian");
            expect(fixedRoles.categories).toContain("ultrabrain");
          }
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );
  });

  it("does not execute a manifest-free launcher while the instance is disabled", async () => {
    if (process.platform === "win32") return;
    await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const base = yield* fs.makeTempDirectoryScoped({ prefix: "cox-omo-disabled-launcher-" });
        const marker = path.join(base, "launcher-calls.log");
        const binaryPath = path.join(base, "bin", "omo");
        yield* fs.makeDirectory(path.dirname(binaryPath), { recursive: true });
        yield* fs.writeFileString(
          binaryPath,
          `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(marker)}\nexit 1\n`,
          { mode: 0o755 },
        );
        const prepared = yield* prepareOmoConfiguration(
          settings({
            enabled: false,
            binaryPath,
            provider: "cox",
            model: "main",
            agentModels: { librarian: "cox/research" },
            categoryModels: { ultrabrain: "cox/u" },
          }),
          { PATH: "" },
          base,
          "disabled-launcher",
        );
        expect(yield* fs.exists(marker)).toBe(false);
        expect(prepared.runtimeVersion).toBeUndefined();
        const config = JSON.parse(prepared.environment.COX_OMO_TASK_CONFIG!);
        expect(Object.keys(config.agents)).toContain("librarian");
        expect(Object.keys(config.categories)).toContain("ultrabrain");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );
  });

  it("matches a refreshed runtime version through one instance configuration", async () => {
    if (process.platform === "win32") return;
    await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const base = yield* fs.makeTempDirectoryScoped({ prefix: "cox-omo-runtime-refresh-" });
        const binaryPath = path.join(base, "bin", "omo");
        yield* fs.makeDirectory(path.dirname(binaryPath), { recursive: true });
        yield* fs.writeFileString(binaryPath, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
        const configuration = yield* makeOmoRuntimeConfiguration({
          settings: settings({
            enabled: true,
            binaryPath,
            provider: "cox",
            model: "main",
            agentModels: { librarian: "cox/research" },
            categoryModels: { ultrabrain: "cox/u" },
          }),
          environment: { PATH: "" },
          baseDir: base,
          instanceId: "refresh",
        });
        expect(configuration.runtimeVersion).toBeUndefined();
        const target = configuration.environment;
        const previousTaskConfig = target.COX_OMO_TASK_CONFIG;
        expect(Object.keys(JSON.parse(previousTaskConfig!).agents)).toContain("librarian");
        const prepared = yield* configuration.refresh("5.1.180");
        expect(prepared.runtimeVersion).toBe("5.1.180");
        expect(configuration.runtimeVersion).toBe("5.1.180");
        expect(configuration.environment).toBe(target);
        expect(target.COX_OMO_TASK_CONFIG).not.toBe(previousTaskConfig);
        const config = JSON.parse(target.COX_OMO_TASK_CONFIG!);
        const fixedRoles = JSON.parse(target.COX_OMO_FIXED_ROLES!);
        expect(Object.keys(config.agents)).not.toContain("librarian");
        expect(Object.keys(config.categories)).not.toContain("ultrabrain");
        expect(config.categories.deep.models).toEqual(["cox/u"]);
        expect(fixedRoles.agents).not.toContain("librarian");
        expect(fixedRoles.categories).toContain("deep");
        expect(fixedRoles.categories).not.toContain("ultrabrain");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );
  });

  it("applies a current category name over every alias field as one role", () => {
    const current = buildOmoTaskConfiguration(
      settings({
        provider: "cox",
        model: "main",
        categoryModels: { deep: "cox/current", ultrabrain: "cox/old" },
        categoryReasoning: { ultrabrain: "max" },
        categoryFallbacks: { ultrabrain: ["cox/backup"] },
      }),
      "/tasks",
      "5.1.180",
    );
    expect(current.config.categories.deep).toEqual({
      models: ["cox/current"],
      models_distribution: "round_robin",
    });
    expect(current.fixedRoles.categories).toEqual(["deep"]);
  });

  it("orders valid role fallbacks sequentially and applies task controls", () => {
    const native = omoTaskConfiguration(
      settings({
        provider: "cox",
        model: "main",
        modelServiceManaged: true,
        customModels: [{ slug: "cox/main" }, { slug: "cox/other" }],
        agentModels: { explore: "cox/main" },
        agentFallbacks: { explore: ["cox/other", "cox/main", "cox/missing", "cox/other"] },
        categoryModels: { deep: "cox/main" },
        categoryFallbacks: { deep: ["cox/other", "cox/missing"] },
        taskMaxDepth: 4,
        taskWorktreeIsolation: true,
      }),
      "/tasks",
    );

    expect(native.agents.explore).toEqual({
      models: ["cox/main", "cox/other"],
      models_distribution: "sequential",
    });
    expect(native.categories.deep).toEqual({
      models: ["cox/main", "cox/other"],
      models_distribution: "sequential",
    });
    expect(native.task).toMatchObject({
      max_depth: 4,
      isolation: { enabled: true },
      resume_children: true,
    });
  });

  it("serializes per-fallback thinking strengths without leaking primary reasoning and inherits defaultReasoning", () => {
    const result = buildOmoTaskConfiguration(
      settings({
        provider: "cox",
        model: "gpt-sol",
        defaultReasoning: "high",
        modelServiceManaged: true,
        customModels: [
          {
            slug: "cox/gpt-sol",
            capabilities: {
              optionDescriptors: [
                {
                  id: "thinking",
                  label: "Reasoning",
                  type: "select",
                  options: [
                    { id: "medium", label: "Medium" },
                    { id: "high", label: "High" },
                    { id: "xhigh", label: "Extra High" },
                  ],
                },
              ],
            },
          },
          {
            slug: "cox/claude-backup",
            capabilities: {
              optionDescriptors: [
                {
                  id: "thinking",
                  label: "Reasoning",
                  type: "select",
                  options: [
                    { id: "medium", label: "Medium" },
                    { id: "high", label: "High" },
                  ],
                },
              ],
            },
          },
          {
            slug: "cox/plain-backup",
          },
        ],
        agentModels: { explore: "cox/gpt-sol" },
        agentReasoning: { explore: "xhigh" },
        agentFallbacks: {
          explore: [
            { model: "cox/claude-backup", reasoning: "medium" },
            { model: "cox/plain-backup", reasoning: "xhigh" },
          ],
          librarian: ["cox/claude-backup"],
        },
      }),
      "/tasks",
    );

    expect(result.config.agents.explore).toEqual({
      models: [
        { model: "cox/gpt-sol", reasoning: "xhigh" },
        { model: "cox/claude-backup", reasoning: "medium" },
        "cox/plain-backup",
      ],
      models_distribution: "sequential",
    });
    expect(result.config.agents.librarian).toEqual({
      models: [{ model: "cox/gpt-sol", reasoning: "high" }, "cox/claude-backup"],
      models_distribution: "sequential",
    });
    expect(result.config.categories.quick).toEqual({
      models: ["cox/gpt-sol"],
      models_distribution: "round_robin",
      reasoning: "high",
    });
    expect(result.ignoredReasoning).toEqual(["agent explore (xhigh on cox/plain-backup)"]);
    expect(
      omoEnvironment(settings({ defaultReasoning: "xhigh" }), {
        COX_OMO_DEFAULT_REASONING: "low",
      }).COX_OMO_DEFAULT_REASONING,
    ).toBe("xhigh");
  });

  it("routes unassigned native roles to their first available official model and fixes them", () => {
    const thinking = (levels: ReadonlyArray<string>) => ({
      optionDescriptors: [
        {
          id: "thinking",
          label: "Reasoning",
          type: "select" as const,
          options: levels.map((id) => ({ id, label: id })),
        },
      ],
    });
    const result = buildOmoTaskConfiguration(
      settings({
        provider: "cox",
        model: "main",
        modelServiceManaged: true,
        customModels: [
          { slug: "cox/main", capabilities: thinking(["low", "high"]) },
          { slug: "cox/sol", capabilities: thinking(["medium", "high"]) },
          { slug: "cox/haiku", capabilities: thinking(["medium"]) },
          { slug: "cox/astra", capabilities: thinking(["medium", "high"]) },
        ],
        modelServiceUpstreamIds: {
          "cox/main": "vendor/main-model",
          "cox/sol": "openai/gpt-6.2-sol",
          "cox/astra": "openai/gpt-6.2-astra",
          "cox/haiku": "claude-haiku-5-5",
        },
        agentModels: { "plan-reviewer": "cox/main" },
        agentReasoning: { librarian: "high" },
        categoryReasoning: { deep: "high" },
      }),
      "/tasks",
    );
    expect(result.config.agents.explore).toEqual({
      models: ["cox/haiku"],
      models_distribution: "round_robin",
      reasoning: "medium",
    });
    expect(result.config.agents.librarian).toEqual({
      models: ["cox/haiku"],
      models_distribution: "round_robin",
    });
    expect(result.config.agents["plan-reviewer"]).toEqual({
      models: ["cox/main"],
      models_distribution: "round_robin",
    });
    expect(result.config.categories.deep).toEqual({
      models: ["cox/astra"],
      models_distribution: "round_robin",
      reasoning: "high",
    });
    expect(result.config.categories.ultrabrain).toEqual({
      models: ["cox/astra"],
      models_distribution: "round_robin",
      reasoning: "high",
    });
    expect(result.config.categories["unspecified-low"]).toEqual({
      models: ["cox/sol"],
      models_distribution: "round_robin",
      reasoning: "medium",
    });
    expect(result.config.categories.quick).toEqual({
      models: ["cox/haiku"],
      models_distribution: "round_robin",
      reasoning: "medium",
    });
    expect(result.config.categories.architect).toEqual({
      models: ["cox/main"],
      models_distribution: "round_robin",
    });
    expect(result.ignoredReasoning).toEqual(["agent librarian (high on cox/haiku)"]);
    expect(result.fixedRoles).toEqual({
      agents: ["explore", "librarian", "plan-reviewer"],
      categories: ["ultrabrain", "deep", "quick", "unspecified-low"],
    });
  });

  it("folds legacy deep-low and deep-high settings onto deep without emitting them", () => {
    const native = omoTaskConfiguration(
      settings({
        provider: "cox",
        model: "main",
        categoryModels: { "deep-low": "cox/low", "deep-high": "cox/expert" },
        categoryReasoning: { "deep-high": "high" },
        categoryFallbacks: { "deep-low": ["cox/other"] },
      }),
      "/tasks",
    );
    expect(native.categories.deep).toEqual({
      models: [{ model: "cox/low", reasoning: "high" }, "cox/other"],
      models_distribution: "sequential",
    });
    expect(native.categories).not.toHaveProperty("deep-low");
    expect(native.categories).not.toHaveProperty("deep-high");
    const defaults = omoTaskConfiguration(settings({ provider: "cox", model: "main" }), "/tasks");
    expect(defaults.categories.deep?.models).toEqual(["cox/main"]);
    expect(defaults.categories).not.toHaveProperty("deep-low");
    expect(defaults.categories).not.toHaveProperty("deep-high");
  });

  it("gives canonical deep overrides precedence over legacy deep keys, including main-model inheritance", () => {
    const native = omoTaskConfiguration(
      settings({
        provider: "cox",
        model: "main",
        categoryModels: { deep: "", "deep-low": "cox/legacy", "deep-high": "cox/expert" },
        categoryReasoning: { deep: "", "deep-high": "max" },
      }),
      "/tasks",
    );
    expect(native.categories.deep).toEqual({
      models: ["cox/main"],
      models_distribution: "round_robin",
    });
    expect(Object.keys(native.categories)).not.toContain("deep-high");
  });

  it("defaults global memory on, exposes a real boolean opt-out and forbids native sync", () => {
    expect(settings({}).automaticMemory).toBe(true);
    expect(() => unknownSettings({ automaticMemory: "false" })).toThrow();
    expect(omoTaskConfiguration(settings({}), "/tasks").memory).toEqual({
      enabled: true,
      agent: "cox-global",
      sync: { enabled: false },
      project_scope: { nudge: false, recall: false },
    });
    expect(
      omoTaskConfiguration(settings({ automaticMemory: false }), "/tasks").memory.enabled,
    ).toBe(false);
  });

  it("preserves managed upstream IDs that already start with the Cox provider name", () => {
    const native = omoTaskConfiguration(
      settings({
        modelServiceManaged: true,
        provider: "cox",
        model: "cox/model",
        customModels: [{ slug: "cox/cox/model" }],
      }),
      "/tasks",
    );
    expect(native.agents.explore?.models).toEqual(["cox/cox/model"]);
  });
  it("restricts native role assignments to exact models in the managed binding", () => {
    const config = settings({
      modelServiceManaged: true,
      provider: "cox",
      model: "Vendor/Exact",
      customModels: [{ slug: "cox/Vendor/Exact" }, { slug: "cox/other" }],
      agentModels: { explore: "cox/other" },
    });
    const native = omoTaskConfiguration(config, "/isolated/tasks");
    expect(native.agents.explore).toEqual({
      models: ["cox/other"],
      models_distribution: "round_robin",
    });
    expect(native.categories.quick).toEqual({
      models: ["cox/Vendor/Exact"],
      models_distribution: "round_robin",
    });
    expect(native.task.state_dir).toEqual("/isolated/tasks");
    expect(
      omoTaskConfiguration(
        { ...config, agentModels: { explore: "anthropic/foreign" } },
        "/isolated/tasks",
      ).agents.explore?.models,
    ).toEqual([]);
  });

  it("does not double-prefix a model selector and rejects invalid roles", () => {
    const config = settings({ provider: "cox", model: "cox/model" });
    expect(omoTaskConfiguration(config, "/tasks").categories.quick).toMatchObject({
      models: ["cox/model"],
    });
    expect(() => settings({ agentModels: { "../outside": "cox/model" } })).toThrow();
    expect(() => settings({ agentModels: { constructor: "cox/model" } })).toThrow();
    expect(() => settings({ agentModels: { "1invalid": "cox/model" } })).toThrow();
    expect(() =>
      omoTaskConfiguration({ ...config, agentModels: { "1invalid": "cox/model" } }, "/tasks"),
    ).toThrow("start with a letter");
  });

  it("isolates engine state and keeps human client capabilities off descendants", () => {
    const env = omoEnvironment(settings({ agentDir: "/isolated/agent" }), {
      SENPI_RPC_CLIENT_CAPABILITIES: "interactive_user",
      OMO_RPC_CLIENT_CAPABILITIES: "interactive_user",
    });
    expect(env).toMatchObject({
      PI_CODING_AGENT_DIR: "/isolated/agent",
      SENPI_CODING_AGENT_DIR: "/isolated/agent",
      OMO_CODING_AGENT_DIR: "/isolated/agent",
    });
    expect(env.SENPI_RPC_CLIENT_CAPABILITIES).toBeUndefined();
    expect(env.OMO_RPC_CLIENT_CAPABILITIES).toBeUndefined();
  });
  it("does not mistake asynchronous push for disabling synchronization or inherit native memory roots", () => {
    const env = omoEnvironment(settings({ automaticMemory: false }), {
      OMO_MEMORY_HOME: "/outside/memory",
      OMO_MEMORY_PUSH_SYNC: "0",
      OMO_MEMORY_RUN_SUPERVISOR_PATH: "/outside/supervisor",
    });
    expect(env.OMO_MEMORY_HOME).toBeUndefined();
    expect(env.OMO_MEMORY_PUSH_SYNC).toBeUndefined();
    expect(env.OMO_MEMORY_RUN_SUPERVISOR_PATH).toBeUndefined();
    expect(env.COX_OMO_AUTOMATIC_MEMORY).toBe("0");
  });
  it("keeps ambient model credentials out of a managed runtime", () => {
    const env = omoEnvironment(settings({ modelServiceManaged: true }), {
      ANTHROPIC_API_KEY: "ambient",
      CLAUDE_CODE_OAUTH_TOKEN_2: "ambient",
      HF_TOKEN: "ambient",
      COX_MODEL_SERVICE_KEY: "scoped",
      PATH: "/bin",
    });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.CLAUDE_CODE_OAUTH_TOKEN_2).toBeUndefined();
    expect(env.HF_TOKEN).toBeUndefined();
    expect(env.COX_MODEL_SERVICE_KEY).toEqual("scoped");
    expect(env.PATH).toEqual("/bin");
  });
});
