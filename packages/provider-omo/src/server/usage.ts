import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import type { ProviderUsageReader } from "@t3tools/provider-core/server/usage";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { makePiTranscriptUsageFormat } from "@t3tools/provider-pi/server/usage";
import type { OmoSettings } from "../settings.ts";

export const omoUsageFormat = makePiTranscriptUsageFormat("omo");

export function omoInstanceDirectory(baseDir: string, instanceId: string, path: Path.Path): string {
  return path.join(
    baseDir,
    "providers",
    "omo",
    instanceId === "." || instanceId === ".."
      ? instanceId.replaceAll(".", "%2E")
      : encodeURIComponent(instanceId),
  );
}

export type OmoUsageReaderEnv = FileSystem.FileSystem | Path.Path;

const memoryTranscriptDirs = Effect.fn("omoUsageReader.memoryTranscriptDirs")(function* (
  agents: string,
  pathsOnly: boolean,
) {
  const path = yield* Path.Path;
  const roots = (agent: string) => {
    const runtime = path.join(agents, agent, "runtime");
    return [path.join(runtime, "recall", "sidecars"), path.join(runtime, "reflection", "runs")];
  };
  if (pathsOnly) return roots("*");
  const fs = yield* FileSystem.FileSystem;
  const names = yield* fs.readDirectory(agents).pipe(Effect.orElseSucceed(() => []));
  if (!names.length) return [];
  const realAgents = yield* fs.realPath(agents).pipe(Effect.orElseSucceed(() => undefined));
  if (!realAgents) return [];
  const dirs: string[] = [];
  for (const dir of names.flatMap(roots)) {
    const real = yield* fs.realPath(dir).pipe(Effect.orElseSucceed(() => undefined));
    if (real && path.relative(realAgents, real) === path.relative(agents, dir)) dirs.push(dir);
  }
  return dirs;
});

export const omoUsageReader: ProviderUsageReader<OmoSettings, OmoUsageReaderEnv> = {
  kind: "transcripts",
  provider: "omo",
  format: omoUsageFormat,
  directories: Effect.fn("omoUsageReader.directories")(function* (instance, options) {
    const { instanceId, config, baseDir, modelServiceAgentDir } = instance;
    const path = yield* Path.Path;
    const home = yield* HostProcess.HomeDirectory;
    const absolute = (value: string | undefined) => {
      const trimmed = value?.trim();
      if (!trimmed) return undefined;
      const expanded = expandHomePath(trimmed, home);
      return path.isAbsolute(expanded) ? path.resolve(expanded) : undefined;
    };
    const configuredAgentDir = absolute(config?.agentDir);
    const instanceDir =
      baseDir === undefined ? undefined : omoInstanceDirectory(baseDir, instanceId, path);
    const agentDir =
      configuredAgentDir ??
      (instanceDir === undefined ? undefined : path.join(instanceDir, "agent"));
    const sessionDir =
      absolute(config?.sessionDir) ??
      (agentDir === undefined ? undefined : path.join(agentDir, "sessions"));
    const agentDirs = [modelServiceAgentDir, agentDir].filter(
      (dir): dir is string => dir !== undefined,
    );
    const dirs = [
      ...(modelServiceAgentDir === undefined ? [] : [path.join(modelServiceAgentDir, "sessions")]),
      ...(sessionDir === undefined ? [] : [sessionDir]),
      ...agentDirs.map((dir) => path.join(dir, "tasks", "children")),
    ];
    const sources = [...new Set(dirs)].map((dir) => ({ dir }));
    if (instanceDir === undefined) return sources;
    const agents = path.join(instanceDir, "memory", "agents");
    const transcriptDirs = yield* memoryTranscriptDirs(agents, options.pathsOnly === true);
    return transcriptDirs.length ? [...sources, { dir: agents, transcriptDirs }] : sources;
  }),
};
