// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import { describe, expect, it } from "vite-plus/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { OmpSettings, parseOmpSelector } from "../settings.ts";
import {
  configuredOmpLaunchArgs,
  ompInstanceDirectory,
  prepareOmpConfiguration,
} from "./configuration.ts";
import {
  OMP_CONFIG_OVERLAY_DIRECTORY,
  buildOmpConfigOverlay,
  materializeOmpConfigOverlay,
  validateOmpConfigSettings,
} from "./overlay.ts";

const decodeSettings = Schema.decodeSync(OmpSettings);
const settings = (patch: Partial<OmpSettings> = {}): OmpSettings => ({
  ...decodeSettings({}),
  ...patch,
});

function expectedOverlayPath(
  config: OmpSettings,
  instanceDirectory: string,
  path: Path.Path,
): string {
  const content = stringifyYaml(buildOmpConfigOverlay(config));
  const hash = NodeCrypto.createHash("sha256").update(content).digest("hex").slice(0, 16);
  return path.resolve(instanceDirectory, OMP_CONFIG_OVERLAY_DIRECTORY, `${hash}.yml`);
}

describe("Oh My Pi config overlay", () => {
  it("builds explicit nested keys and omits unset fields while preserving false, 0 and empty lists", () => {
    const overlay = buildOmpConfigOverlay(
      decodeSettings({
        roleModels: { default: "cox/main", smol: "@slow" },
        roleFallbacks: { default: ["cox/main:high", "@smol"], smol: [] },
        agentModels: { oracle: "cox/main", scout: "@task" },
        taskMaxConcurrency: 0,
        taskMaxRecursionDepth: -1,
        taskIsolation: false,
        taskCapEffortAtParent: false,
        thinkingTitles: false,
        advisorEnabled: false,
        prewalkEnabled: false,
        modelPresets: {
          fast: {
            modelRoles: { default: "cox/main" },
            defaultThinkingLevel: "high",
          },
          minimal: { modelRoles: {} },
        },
        modelPreset: "fast",
        compactionEnabled: false,
        compactionThresholdPercent: 0,
        compactionKeepRecentTokens: 0,
        memoryBackend: "off",
        editMode: "magic",
        lspEnabled: false,
        evalPython: false,
        evalJavaScript: false,
        mcpNamespaceThreshold: 0,
      }),
      "19.8.9",
    );
    expect(overlay).toEqual({
      modelRoles: { default: "cox/main", smol: "@slow" },
      retry: { fallbackChains: { default: ["cox/main:high", "@smol"], smol: [] } },
      task: {
        agentModelOverrides: { oracle: "cox/main", scout: "@task" },
        maxConcurrency: 0,
        maxRecursionDepth: -1,
        isolation: { enabled: false },
        capEffortAtParent: false,
        prewalk: false,
      },
      advisor: { enabled: false },
      modelPresets: {
        fast: {
          modelRoles: { default: "cox/main" },
          defaultThinkingLevel: "high",
        },
        minimal: { modelRoles: {} },
      },
      modelPreset: "fast",
      compaction: { enabled: false, thresholdPercent: 0, keepRecentTokens: 0 },
      memory: { backend: "off" },
      edit: { mode: "magic" },
      lsp: { enabled: false },
      eval: { py: false, js: false },
      mcp: { namespaceThreshold: 0 },
      thinkingTitles: false,
      computer: { enabled: false, takeover: "refuse" },
      browser: { relay: false },
    });
    expect(buildOmpConfigOverlay(decodeSettings({}))).toEqual({
      computer: { enabled: false, takeover: "refuse" },
      browser: { relay: false },
    });
  });

  it("version-gates thinkingTitles and task.capEffortAtParent while preserving other task settings", () => {
    const config = decodeSettings({
      agentModels: { scout: "cox/main" },
      taskMaxConcurrency: 2,
      taskCapEffortAtParent: false,
      thinkingTitles: true,
    });
    expect(validateOmpConfigSettings(config)).toBeUndefined();
    const baseTask = {
      agentModelOverrides: { scout: "cox/main" },
      maxConcurrency: 2,
    };
    const boundary = {
      computer: { enabled: false, takeover: "refuse" },
      browser: { relay: false },
    };
    expect(buildOmpConfigOverlay(config, "19.8.6")).toEqual({
      task: baseTask,
      ...boundary,
    });
    expect(buildOmpConfigOverlay(config, null)).toEqual({
      task: baseTask,
      ...boundary,
    });
    expect(buildOmpConfigOverlay(config, "19.8.7")).toEqual({
      task: { ...baseTask, capEffortAtParent: false },
      ...boundary,
    });
    expect(buildOmpConfigOverlay(config, "19.8.8")).toEqual({
      task: { ...baseTask, capEffortAtParent: false },
      ...boundary,
    });
    const latest = buildOmpConfigOverlay(config, "19.8.12");
    expect(latest).toEqual({
      task: { ...baseTask, capEffortAtParent: false },
      thinkingTitles: true,
      ...boundary,
    });
    expect(parseYaml(stringifyYaml(latest))).toEqual(latest);
    const minimum = buildOmpConfigOverlay(config, "19.8.9");
    expect(parseYaml(stringifyYaml(minimum))).toEqual({
      task: { ...baseTask, capEffortAtParent: false },
      thinkingTitles: true,
      ...boundary,
    });
  });

  it("enforces the controller boundary over configured overlay fields and keeps them intact", () => {
    const overlay = buildOmpConfigOverlay(settings({ roleModels: { default: "cox/main" } }));
    expect(overlay).toEqual({
      modelRoles: { default: "cox/main" },
      computer: { enabled: false, takeover: "refuse" },
      browser: { relay: false },
    });
  });

  it("recognises only OMP thinking levels and prefers exact catalog slugs", () => {
    expect(parseOmpSelector("ollama/qwen:7b")).toEqual({ target: "ollama/qwen:7b" });
    expect(parseOmpSelector("cox/x:high")).toEqual({
      target: "cox/x",
      thinkingLevel: "high",
    });
    expect(parseOmpSelector("cox/x:7b", ["cox/x:7b"])).toEqual({ target: "cox/x:7b" });
    expect(parseOmpSelector("cox/x:max", new Set(["cox/x:max"]))).toEqual({
      target: "cox/x:max",
    });
    expect(parseOmpSelector("cox/x:hi")).toEqual({ target: "cox/x", thinkingLevel: "high" });
    expect(
      validateOmpConfigSettings(settings({ roleModels: { default: "ollama/qwen:7b" } })),
    ).toBeUndefined();
  });

  it("rejects cox selectors missing from the bound model list in every map", () => {
    const bound = settings({
      provider: "cox",
      customModels: ["cox/main", { slug: "cox/other" }],
    });
    expect(
      validateOmpConfigSettings({ ...bound, roleModels: { default: "cox/main:high" } }),
    ).toBeUndefined();
    expect(
      validateOmpConfigSettings({ ...bound, roleModels: { default: "cox/missing" } }),
    ).toContain("cox/missing");
    expect(
      validateOmpConfigSettings({ ...bound, roleFallbacks: { default: ["cox/missing"] } }),
    ).toContain("cox/missing");
    expect(
      validateOmpConfigSettings({ ...bound, agentModels: { oracle: "cox/missing" } }),
    ).toContain("cox/missing");
    expect(
      validateOmpConfigSettings({
        ...bound,
        modelPresets: { fast: { modelRoles: { default: "cox/missing" } } },
      }),
    ).toContain("cox/missing");
    expect(
      validateOmpConfigSettings({ ...bound, roleFallbacks: { "cox/missing": ["cox/main"] } }),
    ).toContain("cox/missing");
    expect(
      validateOmpConfigSettings(settings({ roleModels: { default: "cox/anything" } })),
    ).toBeUndefined();
    const colonModel = settings({
      provider: "cox",
      customModels: ["cox/x:7b", "cox/x"],
    });
    expect(
      validateOmpConfigSettings({ ...colonModel, roleModels: { default: "cox/x:7b" } }),
    ).toBeUndefined();
    expect(
      validateOmpConfigSettings({ ...colonModel, roleModels: { default: "cox/x:high" } }),
    ).toBeUndefined();
    expect(
      validateOmpConfigSettings({
        ...settings({ provider: "cox", customModels: ["cox/x"] }),
        roleModels: { default: "cox/x:7b" },
      }),
    ).toContain("cox/x:7b");
    expect(
      validateOmpConfigSettings({
        ...settings({ provider: "cox", customModels: ["cox/x:max"] }),
        roleModels: { default: "cox/x:max" },
      }),
    ).toBeUndefined();
    expect(
      validateOmpConfigSettings({
        ...settings({ provider: "cox", customModels: ["cox/x"] }),
        roleModels: { default: "cox/x:high" },
      }),
    ).toBeUndefined();
  });

  it("rejects unknown role aliases and role cycles", () => {
    expect(validateOmpConfigSettings(settings({ roleModels: { default: "@unknown" } }))).toContain(
      "@unknown",
    );
    expect(
      validateOmpConfigSettings(
        settings({ roleModels: { custom: "cox/main" }, agentModels: { scout: "@custom" } }),
      ),
    ).toBeUndefined();
    expect(
      validateOmpConfigSettings(settings({ roleModels: { default: "@smol", smol: "@default" } })),
    ).toContain("cycle");
    expect(
      validateOmpConfigSettings(
        settings({
          modelPresets: {
            loop: { modelRoles: { default: "@smol", smol: "@default" } },
          },
        }),
      ),
    ).toContain("cycle");
    expect(
      configuredOmpLaunchArgs(settings({ roleModels: { default: "@unknown" } })),
    ).toMatchObject({ ok: false });
  });

  it("rejects invalid model preset names and thinking levels", () => {
    expect(
      validateOmpConfigSettings(settings({ modelPresets: { "1bad": { modelRoles: {} } } })),
    ).toContain("invalid");
    expect(
      validateOmpConfigSettings(
        settings({
          modelPresets: {
            fast: { modelRoles: {}, defaultThinkingLevel: "extreme" },
          },
        }),
      ),
    ).toContain("thinking level");
  });
});

effectIt.layer(NodeServices.layer)("Oh My Pi overlay snapshots", (it) => {
  it.effect("roundtrips version-gated native settings through prepared overlays", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped().pipe(
        Effect.scoped,
        Effect.map((dir) => dir.replace(/\\/g, "/")),
      );
      const config = settings({
        taskMaxConcurrency: 0,
        taskCapEffortAtParent: true,
        thinkingTitles: false,
      });
      const current = yield* prepareOmpConfiguration(
        config,
        { PATH: "/bin" },
        baseDir,
        "versioned",
        Effect.succeed(false),
        "19.8.9",
      );
      expect(current.configOverlayPath).toBeDefined();
      if (current.configOverlayPath === undefined) return;
      expect(parseYaml(yield* fs.readFileString(current.configOverlayPath))).toEqual({
        task: { maxConcurrency: 0, capEffortAtParent: true },
        thinkingTitles: false,
        computer: { enabled: false, takeover: "refuse" },
        browser: { relay: false },
      });
      const older = yield* prepareOmpConfiguration(
        config,
        { PATH: "/bin" },
        baseDir,
        "versioned-old",
        Effect.succeed(false),
        "19.8.6",
      );
      expect(older.configOverlayPath).toBeDefined();
      if (older.configOverlayPath === undefined) return;
      expect(parseYaml(yield* fs.readFileString(older.configOverlayPath))).toEqual({
        task: { maxConcurrency: 0 },
        computer: { enabled: false, takeover: "refuse" },
        browser: { relay: false },
      });
    }),
  );

  it.effect("writes content-addressed snapshots atomically with private permissions", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped().pipe(
        Effect.scoped,
        Effect.map((dir) => dir.replace(/\\/g, "/")),
      );
      const config = settings({
        roleModels: { default: "cox/main" },
        taskIsolation: false,
        roleFallbacks: { default: [] },
      });
      const prepared = yield* prepareOmpConfiguration(
        config,
        { PATH: "/bin" },
        baseDir,
        "instance-1",
      );
      const instanceDirectory = ompInstanceDirectory(baseDir, "instance-1", path);
      const overlayDirectory = path.join(instanceDirectory, OMP_CONFIG_OVERLAY_DIRECTORY);
      const overlayPath = prepared.configOverlayPath;
      expect(overlayPath).toBeDefined();
      if (overlayPath === undefined) return;
      expect(path.isAbsolute(overlayPath)).toBe(true);
      expect(path.dirname(overlayPath)).toBe(overlayDirectory);
      const content = yield* fs.readFileString(overlayPath);
      const hash = NodeCrypto.createHash("sha256").update(content).digest("hex").slice(0, 16);
      expect(path.basename(overlayPath)).toBe(`${hash}.yml`);
      expect(parseYaml(content)).toEqual({
        modelRoles: { default: "cox/main" },
        retry: { fallbackChains: { default: [] } },
        task: { isolation: { enabled: false } },
        computer: { enabled: false, takeover: "refuse" },
        browser: { relay: false },
      });
      expect((yield* fs.stat(overlayDirectory)).mode & 0o777).toBe(0o700);
      expect((yield* fs.stat(overlayPath)).mode & 0o777).toBe(0o600);
      const before = yield* fs.stat(overlayPath);
      const again = yield* materializeOmpConfigOverlay(config, instanceDirectory, path);
      expect(again).toBe(overlayPath);
      expect((yield* fs.stat(overlayPath)).mtime).toEqual(before.mtime);
      const nextPath = yield* materializeOmpConfigOverlay(
        settings({ roleModels: { default: "cox/other" } }),
        instanceDirectory,
        path,
      );
      expect(nextPath).not.toBe(overlayPath);
      expect(yield* fs.exists(overlayPath)).toBe(true);
    }),
  );

  it.effect("protects concurrent adapter leases until the last closes, including on reset", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped();
      const instance = ompInstanceDirectory(baseDir, "shared", path);
      const config = settings({ advisorEnabled: true });
      const target = expectedOverlayPath(config, instance, path);
      const prepare = (value: OmpSettings, shared = false) =>
        prepareOmpConfiguration(value, {}, baseDir, "shared", Effect.succeed(shared));
      yield* TestClock.setTime(Date.UTC(2025, 0, 10));
      yield* Effect.scoped(
        Effect.gen(function* () {
          const other = settings({ advisorEnabled: false });
          const stale = DateTime.toDateUtc(DateTime.makeUnsafe("2025-01-01T00:00:00Z"));
          for (const snapshot of [config, other]) {
            yield* materializeOmpConfigOverlay(snapshot, instance, path);
            yield* fs.utimes(expectedOverlayPath(snapshot, instance, path), stale, stale);
          }
          yield* Effect.all([prepare(config), prepare(other)], { concurrency: "unbounded" });
          expect(yield* fs.exists(expectedOverlayPath(other, instance, path))).toBe(true);
          yield* fs.utimes(target, stale, stale);
          yield* prepare(config).pipe(Effect.scoped);
          yield* prepare(settings());
          expect(yield* fs.readFileString(target)).toBe(
            stringifyYaml(buildOmpConfigOverlay(config)),
          );
        }),
      );
      yield* prepare(settings(), true);
      expect(yield* fs.exists(target)).toBe(true);
      yield* prepare(settings());
      expect(yield* fs.exists(target)).toBe(false);
    }),
  );

  it.effect("collects only expired, intact Cox snapshots and leaves other entries alone", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped();
      const instance = ompInstanceDirectory(baseDir, "cleanup", path);
      const directory = path.join(instance, OMP_CONFIG_OVERLAY_DIRECTORY);
      const snapshot = (n: number) => settings({ taskMaxConcurrency: n });
      const target = (n: number) => expectedOverlayPath(snapshot(n), instance, path);
      const stale = DateTime.toDateUtc(DateTime.makeUnsafe("2025-01-01T00:00:00Z"));
      const recent = DateTime.toDateUtc(DateTime.makeUnsafe("2025-01-04T00:00:00Z"));
      yield* TestClock.setTime(Date.UTC(2025, 0, 10));
      for (const n of [1, 2, 3, 4]) {
        yield* materializeOmpConfigOverlay(snapshot(n), instance, path);
      }
      yield* materializeOmpConfigOverlay(settings(), instance, path);
      const defaultTarget = expectedOverlayPath(settings(), instance, path);
      yield* fs.writeFileString(target(3), "task:\n  maxConcurrency: 99\n");
      const other = path.join(directory, "mine.yml");
      const userConfig = "name: not a Cox overlay\n";
      const hash = NodeCrypto.createHash("sha256").update(userConfig).digest("hex").slice(0, 16);
      const hashed = path.join(directory, `${hash}.yml`);
      yield* fs.writeFileString(other, userConfig);
      yield* fs.writeFileString(hashed, userConfig);
      const outside = path.join(baseDir, "outside.yml");
      yield* fs.writeFileString(outside, stringifyYaml(buildOmpConfigOverlay(snapshot(5))));
      yield* fs.symlink(outside, target(5));
      yield* fs.makeDirectory(target(6));
      yield* fs.link(target(4), path.join(baseDir, "linked.yml"));
      for (const entry of [
        target(1),
        target(3),
        target(4),
        target(6),
        defaultTarget,
        outside,
        hashed,
        other,
      ]) {
        yield* fs.utimes(entry, stale, stale);
      }
      yield* fs.utimes(target(2), recent, recent);
      yield* prepareOmpConfiguration(snapshot(7), {}, baseDir, "cleanup");
      expect(yield* fs.exists(target(1))).toBe(false);
      expect(yield* fs.exists(defaultTarget)).toBe(false);
      for (const entry of [target(2), target(3), target(4), target(7), hashed, other, outside]) {
        expect(yield* fs.exists(entry)).toBe(true);
      }
      expect((yield* fs.lstat(target(5))).type).toBe("SymbolicLink");
      expect((yield* fs.lstat(target(6))).type).toBe("Directory");
    }),
  );

  it.effect("rejects a symlinked overlay directory when default settings are prepared", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped();
      const real = ompInstanceDirectory(baseDir, "real", path);
      const linked = ompInstanceDirectory(baseDir, "linked", path);
      const config = settings({ advisorEnabled: false });
      yield* materializeOmpConfigOverlay(config, real, path);
      const target = expectedOverlayPath(config, real, path);
      const stale = DateTime.toDateUtc(DateTime.makeUnsafe("2025-01-01T00:00:00Z"));
      yield* fs.utimes(target, stale, stale);
      yield* TestClock.setTime(Date.UTC(2025, 0, 10));
      yield* fs.makeDirectory(linked);
      yield* fs.symlink(path.dirname(target), path.join(linked, OMP_CONFIG_OVERLAY_DIRECTORY));
      const reset = yield* Effect.exit(prepareOmpConfiguration(settings(), {}, baseDir, "linked"));
      expect(Exit.isFailure(reset)).toBe(true);
      const defaultTarget = path.join(
        path.dirname(target),
        path.basename(expectedOverlayPath(settings(), real, path)),
      );
      expect(yield* fs.exists(defaultTarget)).toBe(false);
      expect(yield* fs.exists(target)).toBe(true);
    }),
  );

  it.effect("rewrites tampered snapshots and fixes private permissions", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped().pipe(
        Effect.scoped,
        Effect.map((dir) => dir.replace(/\\/g, "/")),
      );
      const instanceDirectory = ompInstanceDirectory(baseDir, "instance-hardened", path);
      const config = settings({ roleModels: { default: "cox/main" } });
      const overlayPath = yield* materializeOmpConfigOverlay(config, instanceDirectory, path);
      expect(overlayPath).toBe(expectedOverlayPath(config, instanceDirectory, path));
      if (overlayPath === undefined) return;
      const overlayDirectory = path.dirname(overlayPath);
      yield* fs.writeFileString(overlayPath, "advisor:\n  enabled: true\n", { mode: 0o600 });
      const rewritten = yield* materializeOmpConfigOverlay(config, instanceDirectory, path);
      expect(rewritten).toBe(overlayPath);
      expect(yield* fs.readFileString(overlayPath)).toBe(
        stringifyYaml(buildOmpConfigOverlay(config)),
      );
      expect((yield* fs.stat(overlayPath)).mode & 0o777).toBe(0o600);
      yield* fs.chmod(overlayPath, 0o644);
      yield* fs.chmod(overlayDirectory, 0o755);
      yield* fs.chmod(instanceDirectory, 0o755);
      yield* materializeOmpConfigOverlay(config, instanceDirectory, path);
      expect((yield* fs.stat(overlayPath)).mode & 0o777).toBe(0o600);
      expect((yield* fs.stat(overlayDirectory)).mode & 0o777).toBe(0o700);
      expect((yield* fs.stat(instanceDirectory)).mode & 0o777).toBe(0o700);
    }),
  );

  it.effect("rejects symlinked overlay directories and snapshot files", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped().pipe(
        Effect.scoped,
        Effect.map((dir) => dir.replace(/\\/g, "/")),
      );
      const config = settings({ roleModels: { default: "cox/main" } });
      const instanceDirectory = ompInstanceDirectory(baseDir, "instance-symlinks", path);
      yield* fs.makeDirectory(instanceDirectory, { recursive: true, mode: 0o700 });
      const outside = path.join(baseDir, "outside");
      yield* fs.makeDirectory(outside, { recursive: true, mode: 0o700 });
      const overlayDirectory = path.join(instanceDirectory, OMP_CONFIG_OVERLAY_DIRECTORY);
      yield* fs.symlink(outside, overlayDirectory);
      const dirExit = yield* Effect.exit(
        materializeOmpConfigOverlay(config, instanceDirectory, path),
      );
      expect(Exit.isFailure(dirExit)).toBe(true);
      expect(
        yield* fs.exists(
          path.join(outside, path.basename(expectedOverlayPath(config, instanceDirectory, path))),
        ),
      ).toBe(false);
      yield* fs.remove(overlayDirectory);
      yield* fs.makeDirectory(overlayDirectory, { recursive: true, mode: 0o700 });
      const overlayPath = expectedOverlayPath(config, instanceDirectory, path);
      const target = path.join(baseDir, "tampered.yml");
      yield* fs.writeFileString(target, "advisor:\n  enabled: true\n", { mode: 0o600 });
      yield* fs.symlink(target, overlayPath);
      const fileExit = yield* Effect.exit(
        materializeOmpConfigOverlay(config, instanceDirectory, path),
      );
      expect(Exit.isFailure(fileExit)).toBe(true);
      expect(yield* fs.readFileString(target)).toBe("advisor:\n  enabled: true\n");
      const symlinkedInstance = path.join(baseDir, "instance-link");
      const realInstance = path.join(baseDir, "real-instance");
      yield* fs.makeDirectory(realInstance, { recursive: true, mode: 0o700 });
      yield* fs.symlink(realInstance, symlinkedInstance);
      const instanceExit = yield* Effect.exit(
        materializeOmpConfigOverlay(config, symlinkedInstance, path),
      );
      expect(Exit.isFailure(instanceExit)).toBe(true);
    }),
  );

  it.effect(
    "writes the enforced controller boundary overlay with no native settings configured",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped().pipe(
          Effect.scoped,
          Effect.map((dir) => dir.replace(/\\/g, "/")),
        );
        const prepared = yield* prepareOmpConfiguration(
          settings(),
          { PATH: "/bin" },
          baseDir,
          "instance-1",
        );
        expect(prepared.configOverlayPath).toBeDefined();
        if (prepared.configOverlayPath === undefined) return;
        const overlayDirectory = path.join(
          ompInstanceDirectory(baseDir, "instance-1", path),
          OMP_CONFIG_OVERLAY_DIRECTORY,
        );
        expect(path.dirname(prepared.configOverlayPath)).toBe(overlayDirectory);
        expect(yield* fs.exists(overlayDirectory)).toBe(true);
        expect(parseYaml(yield* fs.readFileString(prepared.configOverlayPath))).toEqual({
          computer: { enabled: false, takeover: "refuse" },
          browser: { relay: false },
        });
      }),
  );

  it.effect("fails closed when a bound Cox model is missing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped().pipe(
        Effect.scoped,
        Effect.map((dir) => dir.replace(/\\/g, "/")),
      );
      const exit = yield* Effect.exit(
        prepareOmpConfiguration(
          settings({
            provider: "cox",
            customModels: ["cox/main"],
            roleModels: { default: "cox/missing" },
          }),
          { PATH: "/bin" },
          baseDir,
          "instance-1",
        ),
      );
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );
});
