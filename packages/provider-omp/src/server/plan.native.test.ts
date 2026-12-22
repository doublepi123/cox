// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - Native fixture drives the omp CLI over raw RPC.
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vite-plus/test";
import { supportsOmpPlanMode } from "./compatibility.ts";
import { buildOmpLaunch } from "./extension.ts";
import {
  nativeOmpLauncher,
  ompNativeEnvironment,
  probeOmpVersion,
  startOmpRpc,
  type OmpRpcProcess,
} from "./ompNativeTestkit.ts";

let nextRequestId = 0;

async function rpcRequest(
  child: NonNullable<OmpRpcProcess["child"]>,
  request: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const id = `cox-plan-${nextRequestId}`;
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

it.skipIf(!nativeOmpLauncher)(
  "enables and disables native plan mode through RPC",
  async (context) => {
    const launcher = nativeOmpLauncher;
    assert(launcher);
    const home = await mkdtemp(join(tmpdir(), "omp-native-plan-"));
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
          modelRoles: { default: "fixture/fixture" },
          retry: { enabled: false, maxRetries: 0 },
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
      const environment = ompNativeEnvironment(home, agent);
      const version = await probeOmpVersion(launcher, environment);
      if (!supportsOmpPlanMode(version)) context.skip(`omp ${version} has no native plan mode`);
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
      });
      running = startOmpRpc(launcher, launch.args, { cwd: workspace, env: launch.env });
      const initial = await rpcRequest(running.child, { type: "get_state" });
      assert.equal(initial.planModeEnabled, false);
      const enabled = await rpcRequest(running.child, { type: "prompt", message: "/plan on" });
      assert.equal(enabled.agentInvoked, false);
      const afterOn = await rpcRequest(running.child, { type: "get_state" });
      assert.equal(afterOn.planModeEnabled, true);
      const disabled = await rpcRequest(running.child, { type: "prompt", message: "/plan off" });
      assert.equal(disabled.agentInvoked, false);
      const afterOff = await rpcRequest(running.child, { type: "get_state" });
      assert.equal(afterOff.planModeEnabled, false);
      for (const enabled of [true, false]) {
        const result = await rpcRequest(running.child, {
          type: "prompt",
          message: enabled ? "/advisor on" : "/advisor off",
        });
        assert.equal(result.agentInvoked, false);
        const state = await rpcRequest(running.child, { type: "get_state" });
        assert.equal(state.advisorEnabled, enabled);
      }
    } finally {
      await running?.stop();
      await rm(home, { recursive: true, force: true, maxRetries: 10 });
    }
  },
);
