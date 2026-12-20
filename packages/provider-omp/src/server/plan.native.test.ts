// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - Native fixture drives the omp CLI over raw RPC.
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { it } from "vite-plus/test";
import { supportsOmpPlanMode } from "./compatibility.ts";
import { buildOmpLaunch } from "./extension.ts";
import { probeOmpVersion, startOmpRpc, type OmpRpcProcess } from "./ompNativeTestkit.ts";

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

it.skipIf(!process.env.COX_OMP_NPM_TEST_LAUNCHER)(
  "enables and disables native plan mode through RPC",
  async () => {
    const launcher = process.env.COX_OMP_NPM_TEST_LAUNCHER;
    const bun = process.env.COX_OMP_BUN_PATH;
    assert(launcher && bun, "Both native launcher and Bun must be configured");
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
      if (!supportsOmpPlanMode(await probeOmpVersion(launcher, environment))) return;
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
    } finally {
      await running?.stop();
      await rm(home, { recursive: true, force: true });
    }
  },
);
