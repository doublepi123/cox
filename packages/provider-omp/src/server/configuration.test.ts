import { describe, expect, it } from "vite-plus/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import { parse as parseYaml } from "yaml";
import {
  configuredOmpLaunchArgs,
  ompApiKeyVariable,
  ompEnvironment,
  prepareOmpConfiguration,
  resolveOmpLaunchArgs,
} from "./configuration.ts";
import { OmpSettings } from "../settings.ts";

const decodeSettings = Schema.decodeSync(OmpSettings);
const settings = (patch: Partial<OmpSettings> = {}): OmpSettings => ({
  ...decodeSettings({}),
  ...patch,
});

describe("Oh My Pi launch arguments", () => {
  it("accepts omp flags without injecting Pi resource flags", () => {
    expect(
      resolveOmpLaunchArgs('--no-skills --append-system-prompt "stay sharp" --tools read'),
    ).toEqual({
      ok: true,
      args: ["--no-skills", "--append-system-prompt", "stay sharp", "--tools", "read"],
    });
    expect(configuredOmpLaunchArgs(settings())).toEqual({ ok: true, args: [] });
  });

  it.each([
    "--mode",
    "--session",
    "--resume",
    "--approval-mode",
    "--yolo",
    "--auto-approve",
    "--fork",
    "--print",
    "--cwd",
    "--no-ui",
    "--plan",
    "--plan-yolo",
  ])("rejects Cox-controlled omp flag %s", (flag) => {
    const resolution = resolveOmpLaunchArgs(`${flag} value`);
    expect(resolution.ok).toBe(false);
    if (!resolution.ok) expect(resolution.message).toContain(flag);
  });

  it("preserves user --config arguments in both forms before the Cox overlay", () => {
    expect(
      resolveOmpLaunchArgs("--config /user/config.yml --config=/user/extra.yml --no-skills"),
    ).toEqual({
      ok: true,
      args: ["--config", "/user/config.yml", "--config=/user/extra.yml", "--no-skills"],
    });
    expect(
      configuredOmpLaunchArgs(
        settings({
          launchArgs: "--config /user/config.yml --config=/user/extra.yml --no-skills",
        }),
      ),
    ).toEqual({
      ok: true,
      args: ["--config", "/user/config.yml", "--config=/user/extra.yml", "--no-skills"],
    });
  });

  it.each([
    "--approve",
    "--no-approve",
    "--permission-preset",
    "--no-themes",
    "--no-prompt-templates",
  ])("rejects Pi-only flag %s with Oh My Pi guidance", (flag) => {
    const resolution = resolveOmpLaunchArgs(flag === "--permission-preset" ? `${flag} ask` : flag);
    expect(resolution.ok).toBe(false);
    if (!resolution.ok) {
      expect(resolution.message).toContain("does not support");
      expect(resolution.message).toContain(flag);
    }
  });

  it("rejects positional prompts, bare short flags and missing values", () => {
    expect(resolveOmpLaunchArgs("just start")).toEqual({
      ok: false,
      message: "Oh My Pi launch arguments cannot include positional prompt 'just'.",
    });
    expect(resolveOmpLaunchArgs("-- --config /user/config.yml")).toEqual({
      ok: false,
      message: "Oh My Pi launch arguments cannot include positional prompts.",
    });
    expect(resolveOmpLaunchArgs("-x")).toEqual({
      ok: false,
      message: "Oh My Pi launch argument '-x' is not supported by Cox.",
    });
    expect(resolveOmpLaunchArgs("--thinking")).toEqual({
      ok: false,
      message: "Oh My Pi launch argument '--thinking' requires a value.",
    });
  });

  it("accepts the native valueless advisor flag without a positional prompt", () => {
    expect(resolveOmpLaunchArgs("--advisor")).toEqual({ ok: true, args: ["--advisor"] });
    expect(resolveOmpLaunchArgs("--advisor stray-token")).toEqual({
      ok: false,
      message: "Oh My Pi launch arguments cannot include positional prompt 'stray-token'.",
    });
    expect(resolveOmpLaunchArgs("--advisor --no-skills")).toEqual({
      ok: true,
      args: ["--advisor", "--no-skills"],
    });
  });

  it("requires a model with an explicit provider and appends the selected model", () => {
    expect(resolveOmpLaunchArgs("--provider anthropic")).toEqual({
      ok: false,
      message: "Oh My Pi launch argument '--provider' requires '--model'.",
    });
    expect(configuredOmpLaunchArgs(settings({ provider: "openrouter", model: "model x" }))).toEqual(
      {
        ok: true,
        args: ["--provider", "openrouter", "--model", "model x"],
      },
    );
  });

  it("keeps unknown extension flags with one optional value token", () => {
    expect(resolveOmpLaunchArgs("--custom-flag value --no-skills")).toEqual({
      ok: true,
      args: ["--custom-flag", "value", "--no-skills"],
    });
  });
});

describe("Oh My Pi environment", () => {
  it.each([
    ["anthropic", "ANTHROPIC_API_KEY"],
    ["openai", "OPENAI_API_KEY"],
    ["google", "GEMINI_API_KEY"],
    ["openrouter", "OPENROUTER_API_KEY"],
    ["kimi-code", "KIMI_API_KEY"],
    ["kimi-code-global", "KIMI_CODE_GLOBAL_API_KEY"],
    ["moonshot", "MOONSHOT_API_KEY"],
    ["subq", "SUBQ_API_KEY"],
    ["sarvam", "SARVAM_API_KEY"],
    ["neuralwatt", "NEURALWATT_API_KEY"],
    ["fireworks-nexus", "FIREWORKS_NEXUS_API_KEY"],
    ["stepfun-cn", "STEPFUN_CN_API_KEY"],
    ["stepfun-plan", "STEPFUN_PLAN_API_KEY"],
    ["stepfun-plan-cn", "STEPFUN_PLAN_CN_API_KEY"],
  ])("scopes %s credentials and the agent directory", (provider, variable) => {
    const config = settings({ provider, apiKey: "test-omp-key", agentDir: "/isolated/omp" });
    expect(ompEnvironment(config, { PATH: "/bin", [variable]: "old" }, "19.8.16")).toEqual({
      PATH: "/bin",
      PI_CODING_AGENT_DIR: "/isolated/omp",
      [variable]: "test-omp-key",
    });
    expect(ompApiKeyVariable(settings({ model: "openrouter/x" }))).toBe("OPENROUTER_API_KEY");
  });

  it("isolates StepFun v19.8.16 provider credentials by provider and model prefix", () => {
    const cases = [
      ["stepfun-cn", "stepfun-cn/model", "STEPFUN_CN_API_KEY"],
      ["stepfun-plan", "stepfun-plan/model", "STEPFUN_PLAN_API_KEY"],
      ["stepfun-plan-cn", "stepfun-plan-cn/model", "STEPFUN_PLAN_CN_API_KEY"],
    ] as const;
    for (const [provider, model, variable] of cases) {
      expect(ompApiKeyVariable(settings({ provider }))).toBe(variable);
      expect(ompApiKeyVariable(settings({ model }))).toBe(variable);
      expect(
        ompEnvironment(
          settings({ provider, apiKey: "test-omp-key", agentDir: "/isolated/omp" }),
          {
            PATH: "/bin",
            STEPFUN_API_KEY: "old",
          },
          "19.8.16",
        ),
      ).toEqual({
        PATH: "/bin",
        PI_CODING_AGENT_DIR: "/isolated/omp",
        STEPFUN_API_KEY: "old",
        [variable]: "test-omp-key",
      });
    }
  });

  it("rejects an API key for an unknown provider", () => {
    const resolution = configuredOmpLaunchArgs(
      settings({ provider: "custom-gateway", apiKey: "test-omp-key" }),
    );
    expect(resolution.ok).toBe(false);
    if (!resolution.ok) expect(resolution.message).toContain("models.yml");
  });
});

effectIt.layer(NodeServices.layer)("prepareOmpConfiguration", (it) => {
  it.effect("only exposes StepFun credentials to a confirmed compatible CLI", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped();
      for (const provider of ["stepfun-cn", "stepfun-plan", "stepfun-plan-cn"]) {
        const variable = `${provider.toUpperCase().replaceAll("-", "_")}_API_KEY`;
        for (const version of [null, "18.20.2", "19.8.15", "19.8.16-rc.1", "19.8.16", "19.9.0"]) {
          for (const selection of [{ provider, model: "m" }, { model: `${provider}/m` }]) {
            const prepared = yield* prepareOmpConfiguration(
              settings({ enabled: true, ...selection, apiKey: "fixture" }),
              {},
              baseDir,
              provider,
              Effect.succeed(false),
              version,
            );
            const supported = version === "19.8.16" || version === "19.9.0";
            expect(configuredOmpLaunchArgs(prepared.settings).ok).toBe(supported);
            expect(prepared.environment[variable]).toBe(supported ? "fixture" : undefined);
            expect(ompEnvironment(prepared.settings, {})[variable]).toBe(
              supported ? "fixture" : undefined,
            );
          }
        }
      }
    }),
  );
  it.effect("scopes a per-instance agent directory and sessions under it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = (yield* fs.makeTempDirectoryScoped().pipe(Effect.scoped)).replace(/\\/g, "/");
      const prepared = yield* prepareOmpConfiguration(
        settings(),
        { PATH: "/bin" },
        baseDir,
        "instance-1",
      );
      expect(prepared.settings.agentDir).toBe(`${baseDir}/providers/omp/instance-1/agent`);
      expect(prepared.settings.sessionDir).toBe(
        `${baseDir}/providers/omp/instance-1/agent/sessions`,
      );
      expect(prepared.environment.PI_CODING_AGENT_DIR).toBe(
        `${baseDir}/providers/omp/instance-1/agent`,
      );
      expect(yield* fs.exists(prepared.settings.agentDir!)).toBe(true);
      expect(prepared.configOverlayPath).toBeDefined();
      if (prepared.configOverlayPath === undefined) return;
      expect(parseYaml(yield* fs.readFileString(prepared.configOverlayPath))).toEqual({
        computer: { enabled: false, takeover: "refuse" },
        browser: { relay: false },
      });
    }),
  );

  it.effect("keeps an explicitly configured agent directory", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = (yield* fs.makeTempDirectoryScoped().pipe(Effect.scoped)).replace(/\\/g, "/");
      const agentDir = `${baseDir}/custom-agent`;
      const prepared = yield* prepareOmpConfiguration(
        settings({ agentDir }),
        { PATH: "/bin" },
        baseDir,
        "instance-1",
      );
      expect(prepared.settings.agentDir).toBe(agentDir);
      expect(prepared.environment.PI_CODING_AGENT_DIR).toBe(agentDir);
      expect(prepared.settings.sessionDir).toBe(`${agentDir}/sessions`);
      expect(yield* fs.exists(agentDir)).toBe(true);
    }),
  );

  it.effect("applies version-gated overlay settings from the probed launcher version", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = (yield* fs.makeTempDirectoryScoped().pipe(Effect.scoped)).replace(/\\/g, "/");
      const spawner = ChildProcessSpawner.make(() =>
        Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(900_000_101),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.encodeText(Stream.make("omp/19.8.12\n")),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        ),
      );
      const prepared = yield* prepareOmpConfiguration(
        settings({
          enabled: true,
          taskMaxConcurrency: 3,
          taskCapEffortAtParent: false,
          thinkingTitles: true,
        }),
        { PATH: "/bin" },
        baseDir,
        "instance-1",
      ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      expect(prepared.configOverlayPath).toBeDefined();
      if (prepared.configOverlayPath === undefined) return;
      expect(parseYaml(yield* fs.readFileString(prepared.configOverlayPath))).toEqual({
        task: { maxConcurrency: 3, capEffortAtParent: false },
        thinkingTitles: true,
        computer: { enabled: false, takeover: "refuse" },
        browser: { relay: false },
      });
    }),
  );

  it.effect("does not probe a disabled launcher for version-gated overlay settings", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = (yield* fs.makeTempDirectoryScoped().pipe(Effect.scoped)).replace(/\\/g, "/");
      const spawner = ChildProcessSpawner.make(() =>
        Effect.die("disabled Oh My Pi launcher must not be probed"),
      );
      const prepared = yield* prepareOmpConfiguration(
        settings({
          enabled: false,
          binaryPath: "omp-disabled",
          taskCapEffortAtParent: true,
          thinkingTitles: true,
        }),
        { PATH: "/bin" },
        baseDir,
        "instance-1",
      ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      expect(prepared.configOverlayPath).toBeDefined();
      if (prepared.configOverlayPath === undefined) return;
      expect(parseYaml(yield* fs.readFileString(prepared.configOverlayPath))).toEqual({
        computer: { enabled: false, takeover: "refuse" },
        browser: { relay: false },
      });
    }),
  );
});
