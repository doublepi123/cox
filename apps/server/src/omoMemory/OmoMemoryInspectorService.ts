import {
  OmoMemoryError,
  type OmoMemoryListInput,
  type OmoMemoryListResult,
  type OmoMemoryReadInput,
  type OmoMemoryReadResult,
  type OmoMemoryWriteInput,
  type OmoMemoryWriteResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Repository from "./OmoMemoryRepository.ts";

const instanceDirectory = (baseDir: string, instanceId: string, path: Path.Path) =>
  path.join(
    baseDir,
    "providers",
    "omo",
    instanceId === "." || instanceId === ".."
      ? instanceId.replaceAll(".", "%2E")
      : encodeURIComponent(instanceId),
  );
const toMemoryError = (cause: unknown) =>
  new OmoMemoryError({ message: cause instanceof Error ? cause.message : String(cause) });

export class OmoMemoryInspectorService extends Context.Service<
  OmoMemoryInspectorService,
  {
    readonly list: (
      input: OmoMemoryListInput,
    ) => Effect.Effect<OmoMemoryListResult, OmoMemoryError>;
    readonly read: (
      input: OmoMemoryReadInput,
    ) => Effect.Effect<OmoMemoryReadResult, OmoMemoryError>;
    readonly write: (
      input: OmoMemoryWriteInput,
    ) => Effect.Effect<OmoMemoryWriteResult, OmoMemoryError>;
  }
>()("cox/omoMemory/OmoMemoryInspectorService") {}

export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const deps: Repository.OmoMemoryRepositoryDeps = { fs, path, runner };

  const locate = Effect.fn("OmoMemoryInspectorService.locate")(function* (
    instanceId: OmoMemoryListInput["instanceId"],
  ) {
    const current = yield* settings.getSettings.pipe(Effect.mapError(toMemoryError));
    const instance = current.providerInstances[instanceId];
    if (
      (instance === undefined && instanceId !== "omo") ||
      (instance && instance.driver !== "omo")
    ) {
      return yield* new OmoMemoryError({ message: "The provider instance is not OMO." });
    }
    const memoryHome = path.join(instanceDirectory(config.baseDir, instanceId, path), "memory");
    const agentsDirectory = path.join(memoryHome, "agents");
    if (Option.isSome(yield* fs.readLink(agentsDirectory).pipe(Effect.option))) {
      return yield* new OmoMemoryError({
        message: "The OMO memory agents directory cannot be a symbolic link.",
      });
    }
    const agents = yield* fs.readDirectory(agentsDirectory).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed([]),
      ),
      Effect.mapError(toMemoryError),
    );
    const repositories: Array<{ readonly path: string; readonly modifiedAt: number }> = [];
    for (const agent of agents) {
      const agentPath = path.join(agentsDirectory, agent);
      if (Option.isSome(yield* fs.readLink(agentPath).pipe(Effect.option))) continue;
      const agentStat = yield* fs.stat(agentPath).pipe(Effect.option);
      if (Option.isNone(agentStat) || agentStat.value.type !== "Directory") continue;
      const repoRoot = path.join(agentPath, "repo");
      if (Option.isSome(yield* fs.readLink(repoRoot).pipe(Effect.option))) continue;
      const repoStat = yield* fs.stat(repoRoot).pipe(Effect.option);
      if (Option.isSome(repoStat) && repoStat.value.type === "Directory") {
        repositories.push({
          path: repoRoot,
          modifiedAt: Option.match(repoStat.value.mtime, {
            onNone: () => 0,
            onSome: (date) => date.getTime(),
          }),
        });
      }
    }
    const repoRoot =
      repositories.toSorted((left, right) => right.modifiedAt - left.modifiedAt)[0]?.path ??
      path.join(agentsDirectory, "cox-global", "repo");
    return { memoryHome, repoRoot, initialized: repositories.length > 0 };
  });

  const list = Effect.fn("OmoMemoryInspectorService.list")(function* (input: OmoMemoryListInput) {
    const located = yield* locate(input.instanceId);
    if (!located.initialized)
      return { memoryRoot: located.repoRoot, initialized: false, files: [] };
    return {
      memoryRoot: located.repoRoot,
      initialized: true,
      files: yield* Repository.listFiles(deps, located.repoRoot),
    };
  });
  const read = Effect.fn("OmoMemoryInspectorService.read")(function* (input: OmoMemoryReadInput) {
    const located = yield* locate(input.instanceId);
    if (!located.initialized) {
      return yield* new OmoMemoryError({
        message: "The OMO memory repository is not initialized.",
      });
    }
    return yield* Repository.readFile(deps, located.repoRoot, input.path);
  });
  const write = Effect.fn("OmoMemoryInspectorService.write")(function* (
    input: OmoMemoryWriteInput,
  ) {
    const located = yield* locate(input.instanceId);
    return yield* Repository.writeFile(deps, located.memoryHome, located.repoRoot, input).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
  });
  return OmoMemoryInspectorService.of({ list, read, write });
});

export const layer = Layer.effect(OmoMemoryInspectorService, make).pipe(
  Layer.provide(ProcessRunner.layer),
);
