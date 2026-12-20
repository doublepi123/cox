// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - Native fixture drives the omp CLI over raw RPC with a loopback model server.
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { it } from "vite-plus/test";
import { OmpSettings } from "../settings.ts";
import { buildOmpLaunch } from "./extension.ts";
import { materializeOmpConfigOverlay } from "./overlay.ts";
import { startOmpRpc, type OmpRpcProcess } from "./ompNativeTestkit.ts";

const decodeSettings = Schema.decodeSync(OmpSettings);

let nextRequestId = 0;

async function rpcRequest(
  child: NonNullable<OmpRpcProcess["child"]>,
  request: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const id = `cox-overlay-${nextRequestId}`;
  nextRequestId += 1;
  const line = `${JSON.stringify({ id, ...request })}\n`;
  return new Promise((resolve, reject) => {
    let buffer = "";
    const cleanup = () => {
      child.stdout?.off("data", onData);
      child.off("close", onClose);
      child.off("error", onError);
    };
    const onClose = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      reject(
        new Error(
          `omp exited before answering ${String(request.type)} (code ${code}, signal ${signal})`,
        ),
      );
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString();
      while (buffer.includes("\n")) {
        const end = buffer.indexOf("\n");
        const raw = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (!raw.startsWith("{")) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          continue;
        }
        if (typeof parsed !== "object" || parsed === null) continue;
        const record = parsed as Record<string, unknown>;
        if (record.id !== id) continue;
        cleanup();
        if (record.success === false) {
          reject(new Error(String(record.error ?? "omp RPC request failed")));
          return;
        }
        resolve(
          typeof record.data === "object" && record.data !== null
            ? (record.data as Record<string, unknown>)
            : record,
        );
        return;
      }
    };
    child.once("close", onClose);
    child.once("error", onError);
    child.stdout?.on("data", onData);
    child.stdin?.write(line);
  });
}

it.skipIf(!process.env.COX_OMP_NPM_TEST_LAUNCHER)(
  "loads the Cox config overlay above the agent config.yml",
  async () => {
    const launcher = process.env.COX_OMP_NPM_TEST_LAUNCHER;
    const bun = process.env.COX_OMP_BUN_PATH;
    assert(launcher && bun, "Both native launcher and Bun must be configured");
    const home = await mkdtemp(join(tmpdir(), "omp-native-overlay-"));
    let running: OmpRpcProcess | undefined;
    try {
      const agent = join(home, "agent");
      const workspace = join(home, "workspace");
      const instanceDirectory = join(home, "instance");
      await Promise.all(
        [agent, workspace, instanceDirectory].map((directory) =>
          mkdir(directory, { recursive: true }),
        ),
      );
      const overlayPath = await Effect.runPromise(
        Effect.gen(function* () {
          const path = yield* Path.Path;
          return yield* materializeOmpConfigOverlay(
            decodeSettings({
              roleModels: { default: "fixture/fixture" },
              advisorEnabled: true,
              compactionEnabled: false,
            }),
            instanceDirectory,
            path,
          );
        }).pipe(Effect.provide(NodeServices.layer)),
      );
      assert(overlayPath, "overlay path must be materialized");
      await writeFile(
        join(agent, "config.yml"),
        JSON.stringify({
          modelRoles: { default: "fixture/missing" },
          retry: { enabled: false, maxRetries: 0 },
          advisor: { enabled: false },
          compaction: { enabled: true },
        }),
      );
      await writeFile(
        join(agent, "models.yml"),
        JSON.stringify({
          providers: {
            fixture: {
              baseUrl: "http://127.0.0.1:9/v1",
              api: "openai-completions",
              apiKey: "offline-fixture",
              models: [
                {
                  id: "fixture",
                  name: "Fixture",
                  contextWindow: 32000,
                  maxTokens: 1024,
                  reasoning: false,
                },
              ],
            },
          },
        }),
      );
      const environment = {
        HOME: home,
        USERPROFILE: home,
        TMPDIR: home,
        PATH: `${dirname(bun)}${delimiter}${process.env.PATH ?? ""}`,
        PI_CODING_AGENT_DIR: agent,
        XDG_CONFIG_HOME: home,
        XDG_DATA_HOME: home,
        XDG_CACHE_HOME: join(home, "cache"),
        CI: "1",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: join(home, "gitconfig"),
      };
      const launch = buildOmpLaunch({
        launchArgs: [
          "--no-skills",
          "--no-rules",
          "--no-context-files",
          "--no-title",
          "--no-lsp",
          "--no-pty",
          "--no-judge",
          "--no-spotlight",
          "--no-prewalk",
        ],
        environment,
        mcpSession: undefined,
        extensionPath: undefined,
        ephemeral: true,
        shortLived: true,
        disableExtensions: true,
        configOverlayPath: overlayPath,
      });
      assert.deepEqual(launch.args.slice(-2), ["--config", overlayPath]);
      running = startOmpRpc(launcher, launch.args, { cwd: workspace, env: launch.env });
      const state = await rpcRequest(running.child, { type: "get_state" });
      assert.equal(
        (state.model as { readonly id?: unknown } | undefined)?.id,
        "fixture",
        "overlay modelRoles.default must override the base config role",
      );
      if ("advisorEnabled" in state) assert.equal(state.advisorEnabled, true);
      assert.equal(state.autoCompactionEnabled, false);
    } finally {
      await running?.stop();
      await rm(home, { recursive: true, force: true });
    }
  },
);

it.skipIf(!process.env.COX_OMP_NPM_TEST_LAUNCHER)(
  "resolves a bound-style agent smol role and lets the project config override it",
  async () => {
    const launcher = process.env.COX_OMP_NPM_TEST_LAUNCHER;
    const bun = process.env.COX_OMP_BUN_PATH;
    assert(launcher && bun, "Both native launcher and Bun must be configured");
    const home = await mkdtemp(join(tmpdir(), "omp-native-smol-"));
    let running: OmpRpcProcess | undefined;
    try {
      const agent = join(home, "agent");
      const workspace = join(home, "workspace");
      await Promise.all(
        [agent, workspace].map((directory) => mkdir(directory, { recursive: true })),
      );
      await writeFile(
        join(agent, "config.yml"),
        JSON.stringify({
          modelRoles: {
            default: "cox/cox-ms-default",
            smol: "cox/cox-ms-bound",
          },
          coxModelServiceAutoRoles: {
            smol: "cox/cox-ms-bound",
          },
          retry: { enabled: false, maxRetries: 0 },
        }),
      );
      await writeFile(
        join(agent, "models.yml"),
        JSON.stringify({
          providers: {
            cox: {
              baseUrl: "http://127.0.0.1:9/v1",
              api: "openai-completions",
              apiKey: "offline-fixture",
              models: [
                {
                  id: "cox-ms-default",
                  name: "Default Slow",
                  contextWindow: 32000,
                  maxTokens: 1024,
                  reasoning: false,
                },
                {
                  id: "cox-ms-bound",
                  name: "Bound Fast",
                  contextWindow: 32000,
                  maxTokens: 1024,
                  reasoning: false,
                },
                {
                  id: "cox-ms-project",
                  name: "Project Fast",
                  contextWindow: 32000,
                  maxTokens: 1024,
                  reasoning: false,
                },
              ],
            },
          },
        }),
      );
      const environment = {
        HOME: home,
        USERPROFILE: home,
        TMPDIR: home,
        PATH: `${dirname(bun)}${delimiter}${process.env.PATH ?? ""}`,
        PI_CODING_AGENT_DIR: agent,
        XDG_CONFIG_HOME: home,
        XDG_DATA_HOME: home,
        XDG_CACHE_HOME: join(home, "cache"),
        CI: "1",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: join(home, "gitconfig"),
      };
      const resolveSmol = async () => {
        const launch = buildOmpLaunch({
          launchArgs: [
            "--no-skills",
            "--no-rules",
            "--no-context-files",
            "--no-title",
            "--no-lsp",
            "--no-pty",
            "--no-judge",
            "--no-spotlight",
            "--no-prewalk",
            "--model",
            "@smol",
          ],
          environment,
          mcpSession: undefined,
          extensionPath: undefined,
          ephemeral: true,
          shortLived: true,
          disableExtensions: true,
        });
        running = startOmpRpc(launcher, launch.args, { cwd: workspace, env: launch.env });
        const state = await rpcRequest(running.child, { type: "get_state" });
        const model = state.model as
          | { readonly id?: unknown; readonly provider?: unknown }
          | undefined;
        assert.equal(model?.provider, "cox");
        const id = model?.id;
        await running.stop();
        running = undefined;
        return id;
      };
      assert.equal(
        await resolveSmol(),
        "cox-ms-bound",
        "bound agent config modelRoles.smol must resolve for the smol role",
      );
      await mkdir(join(workspace, ".omp"), { recursive: true });
      await writeFile(
        join(workspace, ".omp", "config.yml"),
        JSON.stringify({ modelRoles: { smol: "cox/cox-ms-project" } }),
      );
      assert.equal(
        await resolveSmol(),
        "cox-ms-project",
        "project .omp/config.yml must override the agent smol role",
      );
    } finally {
      await running?.stop();
      await rm(home, { recursive: true, force: true });
    }
  },
);
