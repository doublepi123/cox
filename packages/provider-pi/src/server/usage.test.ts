import * as Layer from "effect/Layer";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { expect } from "vite-plus/test";
import { PiSettings } from "../settings.ts";
import { piUsageReader } from "./usage.ts";

const decodeSettings = Schema.decodeUnknownSync(PiSettings);

it.effect("resolves Pi usage launch paths and explicit history paths by precedence", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "pi-usage-paths-" });
    const home = `${root}/home`;
    const homeB = `${root}/home-b`;
    const launchProfile = `${root}/launch-profile`;
    const overrideProfile = `${root}/override-profile`;
    const modelService = `${root}/model-service`;
    const writeSettings = (agentDir: string, sessionDir: string) =>
      fs
        .makeDirectory(agentDir, { recursive: true })
        .pipe(
          Effect.andThen(
            fs.writeFileString(`${agentDir}/settings.json`, JSON.stringify({ sessionDir })),
          ),
        );
    yield* writeSettings(`${home}/agent`, "~/agent-history");
    yield* writeSettings(`${home}/profile`, "~/profile-history");
    yield* writeSettings(`${home}/profile-relative`, "relative-profile-history");
    yield* writeSettings(`${home}/agent-rel-settings`, "relative-agent-settings");
    yield* writeSettings(`${homeB}/agent`, "~/agent-history");
    yield* writeSettings(`${homeB}/profile`, "~/profile-history");
    yield* writeSettings(`${homeB}/agent-rel-settings`, "relative-agent-settings");

    const defaultRoot = `${home}/.pi/agent/sessions`;
    type Row = {
      readonly name: string;
      readonly config?: Parameters<typeof decodeSettings>[0];
      readonly environment: NodeJS.ProcessEnv;
      readonly modelServiceAgentDir?: string;
      readonly expected: ReadonlyArray<string>;
    };
    const rows: ReadonlyArray<Row> = [
      {
        name: "normal default root",
        environment: { HOME: home },
        expected: [defaultRoot],
      },
      {
        name: "config agentDir is passed as PI_CODING_AGENT_DIR and expands against instance home",
        config: { agentDir: "~/agent" },
        environment: { HOME: home, PI_CODING_AGENT_DIR: "/inherited" },
        expected: [`${home}/agent-history`],
      },
      {
        name: "config agentDir expands against a second instance home",
        config: { agentDir: "~/agent" },
        environment: { HOME: homeB },
        expected: [`${homeB}/agent-history`],
      },
      {
        name: "environment PI_CODING_AGENT_DIR expands `~` against instance home",
        environment: { HOME: home, PI_CODING_AGENT_DIR: "~/agent" },
        expected: [`${home}/agent-history`],
      },
      {
        name: "environment PI_CODING_AGENT_DIR expands `~` against a second instance home",
        environment: { HOME: homeB, PI_CODING_AGENT_DIR: "~/agent" },
        expected: [`${homeB}/agent-history`],
      },
      {
        name: "environment session directory overrides the configured profile",
        config: { agentDir: "~/agent" },
        environment: { HOME: home, PI_CODING_AGENT_SESSION_DIR: "~/env-sessions" },
        expected: [`${home}/env-sessions`],
      },
      {
        name: "launch --session-dir keeps configured agentDir history",
        config: { agentDir: "~/agent", launchArgs: "--session-dir /launch" },
        environment: { HOME: home },
        expected: ["/launch", `${home}/agent-history`],
      },
      {
        name: "launch --session-dir keeps environment session history instead of configured profile",
        config: { agentDir: "~/agent", launchArgs: "--session-dir /launch" },
        environment: { HOME: home, PI_CODING_AGENT_SESSION_DIR: "/explicit" },
        expected: ["/launch", "/explicit"],
      },
      {
        name: "launch --system-prompt value shaped like --session-dir does not consume the real option",
        config: {
          launchArgs: '--system-prompt "--session-dir" --session-dir /actual',
        },
        environment: { HOME: home },
        expected: ["/actual"],
      },
      {
        name: "launch --session-dir supports quoted and equals forms",
        config: { launchArgs: '--session-dir="/launch sessions"' },
        environment: { HOME: home },
        expected: ["/launch sessions"],
      },
      {
        name: "repeated launch --session-dir uses the last value",
        config: { launchArgs: "--session-dir /old --session-dir /new" },
        environment: { HOME: home },
        expected: ["/new"],
      },
      {
        name: "launch --session-dir expands `~` against instance home",
        config: { launchArgs: "--session-dir ~/launch" },
        environment: { HOME: home },
        expected: [`${home}/launch`],
      },
      {
        name: "launch --session-dir takes priority over launch --agent-dir",
        config: { launchArgs: "--session-dir /launch --agent-dir /profile" },
        environment: { HOME: home },
        expected: ["/launch"],
      },
      {
        name: "launch --session-dir keeps config.sessionDir and configured agentDir history together",
        config: {
          launchArgs: "--session-dir /launch",
          sessionDir: "/configured",
          agentDir: "~/agent",
        },
        environment: { HOME: home },
        expected: ["/launch", "/configured", `${home}/agent-history`],
      },
      {
        name: "launch --agent-dir expands profile settings `~` against instance home",
        config: { launchArgs: "--agent-dir ~/profile" },
        environment: { HOME: home },
        expected: [`${home}/profile-history`],
      },
      {
        name: "launch --agent-dir expands profile settings `~` against a second instance home",
        config: { launchArgs: "--agent-dir ~/profile" },
        environment: { HOME: homeB },
        expected: [`${homeB}/profile-history`],
      },
      {
        name: "repeated launch --agent-dir uses the last value",
        config: { launchArgs: "--agent-dir /old --agent-dir /new" },
        environment: { HOME: home },
        expected: ["/new/sessions"],
      },
      {
        name: "launch --agent-dir keeps configured agentDir history",
        config: { agentDir: "~/agent", launchArgs: `--agent-dir ${launchProfile}` },
        environment: { HOME: home },
        expected: [`${launchProfile}/sessions`, `${home}/agent-history`],
      },
      {
        name: "environment session directory overrides launch --agent-dir profile settings",
        config: { launchArgs: "--agent-dir ~/profile" },
        environment: { HOME: home, PI_CODING_AGENT_SESSION_DIR: "~/env-sessions" },
        expected: [`${home}/env-sessions`],
      },
      {
        name: "config.sessionDir is history only and keeps the real default launch root",
        config: { sessionDir: "/history" },
        environment: { HOME: home },
        expected: [defaultRoot, "/history"],
      },
      {
        name: "config.sessionDir is history only and keeps the environment launch root",
        config: { sessionDir: "/history" },
        environment: { HOME: home, PI_CODING_AGENT_SESSION_DIR: "~/env-sessions" },
        expected: [`${home}/env-sessions`, "/history"],
      },
      {
        name: "config.sessionDir expands `~` and dedupes with the actual launch root",
        config: { sessionDir: "~/history" },
        environment: { HOME: home },
        expected: [defaultRoot, `${home}/history`],
      },
      {
        name: "config.sessionDir relative history is skipped",
        config: { sessionDir: "relative-history" },
        environment: { HOME: home },
        expected: [defaultRoot],
      },
      {
        name: "config.sessionDir dedupes with the default root",
        config: { sessionDir: defaultRoot },
        environment: { HOME: home },
        expected: [defaultRoot],
      },
      {
        name: "config.sessionDir dedupes with the environment root",
        config: { sessionDir: "/env" },
        environment: { HOME: home, PI_CODING_AGENT_SESSION_DIR: "/env" },
        expected: ["/env"],
      },
      {
        name: "model service history is added alongside actual and configured history",
        config: { sessionDir: "/history" },
        environment: { HOME: home },
        modelServiceAgentDir: modelService,
        expected: [defaultRoot, "/history", `${modelService}/sessions`],
      },
      {
        name: "invalid --agent-dir= never falls back to the default root",
        config: { launchArgs: "--agent-dir=" },
        environment: { HOME: home },
        expected: [],
      },
      {
        name: "missing --agent-dir never falls back to the default root",
        config: { launchArgs: "--agent-dir" },
        environment: { HOME: home },
        expected: [],
      },
      {
        name: "ambiguous --agent-dir never falls back to the default root",
        config: { launchArgs: '--system-prompt "--agent-dir" --agent-dir /actual' },
        environment: { HOME: home },
        expected: [],
      },
      {
        name: "other invalid launch arguments never fall back to the default root",
        config: { launchArgs: "--session-dir /ignored --mode rpc" },
        environment: { HOME: home },
        expected: [],
      },
      {
        name: "invalid --agent-dir= keeps only explicit configured agentDir history",
        config: { agentDir: "~/agent", launchArgs: "--agent-dir=" },
        environment: { HOME: home },
        expected: [`${home}/agent-history`],
      },
      {
        name: "invalid --agent-dir= keeps only explicit config.sessionDir history",
        config: { launchArgs: "--agent-dir=", sessionDir: "/history" },
        environment: { HOME: home },
        expected: ["/history"],
      },
      {
        name: "relative launch --session-dir is not resolved or defaulted",
        config: { launchArgs: "--session-dir relative" },
        environment: { HOME: home },
        expected: [],
      },
      {
        name: "relative launch --session-dir keeps only configured agentDir history",
        config: { agentDir: "~/agent", launchArgs: "--session-dir relative" },
        environment: { HOME: home },
        expected: [`${home}/agent-history`],
      },
      {
        name: "relative launch --agent-dir is not resolved or defaulted",
        config: { launchArgs: "--agent-dir relative" },
        environment: { HOME: home },
        expected: [],
      },
      {
        name: "relative launch --agent-dir keeps only configured agentDir history",
        config: { agentDir: "~/agent", launchArgs: "--agent-dir relative" },
        environment: { HOME: home },
        expected: [`${home}/agent-history`],
      },
      {
        name: "relative profile settings sessionDir does not fall back to agent sessions",
        config: { launchArgs: "--agent-dir ~/profile-relative" },
        environment: { HOME: home },
        expected: [],
      },
      {
        name: "relative environment session directory is not resolved or defaulted",
        environment: { HOME: home, PI_CODING_AGENT_SESSION_DIR: "relative-sessions" },
        expected: [],
      },
      {
        name: "relative environment session directory is overridden by absolute launch --session-dir",
        config: { launchArgs: "--session-dir /abs" },
        environment: { HOME: home, PI_CODING_AGENT_SESSION_DIR: "relative-sessions" },
        expected: ["/abs"],
      },
      {
        name: "relative environment agent directory is not resolved or defaulted",
        environment: { HOME: home, PI_CODING_AGENT_DIR: "relative-agent" },
        expected: [],
      },
      {
        name: "relative environment agent directory is overridden by absolute launch --agent-dir",
        config: { launchArgs: `--agent-dir ${overrideProfile}` },
        environment: { HOME: home, PI_CODING_AGENT_DIR: "relative-agent" },
        expected: [`${overrideProfile}/sessions`],
      },
      {
        name: "relative config agentDir is not resolved or defaulted",
        config: { agentDir: "relative-agent" },
        environment: { HOME: home },
        expected: [],
      },
      {
        name: "relative config agentDir is overridden by absolute launch --agent-dir",
        config: { agentDir: "relative-agent", launchArgs: `--agent-dir ${overrideProfile}` },
        environment: { HOME: home },
        expected: [`${overrideProfile}/sessions`],
      },
      {
        name: "relative profile settings under config agentDir does not fall back to agent sessions",
        config: { agentDir: "~/agent-rel-settings" },
        environment: { HOME: home },
        expected: [],
      },
      {
        name: "relative profile settings under config agentDir is overridden by absolute launch --session-dir",
        config: { agentDir: "~/agent-rel-settings", launchArgs: "--session-dir /abs" },
        environment: { HOME: home },
        expected: ["/abs"],
      },
      {
        name: "relative profile settings under config agentDir is overridden by absolute environment session directory",
        config: { agentDir: "~/agent-rel-settings" },
        environment: { HOME: home, PI_CODING_AGENT_SESSION_DIR: "/env-abs" },
        expected: ["/env-abs"],
      },
      {
        name: "relative profile settings under environment agentDir does not fall back to agent sessions",
        environment: { HOME: home, PI_CODING_AGENT_DIR: "~/agent-rel-settings" },
        expected: [],
      },
    ];

    for (const row of rows) {
      if (piUsageReader.kind !== "transcripts") throw new Error("Expected transcript usage");
      const directories = yield* piUsageReader.directories(
        {
          instanceId: ProviderInstanceId.make("pi_usage"),
          configured: true,
          config: row.config === undefined ? undefined : decodeSettings(row.config),
          environment: row.environment,
          ...(row.modelServiceAgentDir === undefined
            ? {}
            : { modelServiceAgentDir: row.modelServiceAgentDir }),
        },
        { awaitRefresh: true },
      );
      expect({ name: row.name, directories: directories.map((entry) => entry.dir) }).toEqual({
        name: row.name,
        directories: [...row.expected],
      });
    }
  }).pipe(
    Effect.provide(Layer.mergeAll(Path.layer, NodeFileSystem.layer)),
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provideService(HostProcess.HomeDirectory, "/host"),
  ),
);
