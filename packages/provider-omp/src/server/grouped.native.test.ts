// @effect-diagnostics nodeBuiltinImport:off - Native fixture drives the omp CLI over raw RPC with a loopback model server.
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { it } from "vite-plus/test";
import { OMP_EXTENSION_SOURCE, OMP_T3_MCP_EXTENSION_FILENAME } from "./extension.ts";
import {
  nativeOmpLauncher,
  ompNativeEnvironment,
  probeOmpVersion,
  startOmpRpc,
  type OmpRpcProcess,
} from "./ompNativeTestkit.ts";

const DIRECT_TOOL_NAMES = [
  "orchestrator_capabilities",
  "task_status",
  "delegate_task",
  "html_render",
];
const DISCOVERABLE_TOOL_NAMES = [
  "alpha_one",
  "alpha_two",
  "alpha_three",
  "beta_one",
  "beta_two",
  "beta_three",
  "gamma_one",
  "gamma_two",
  "gamma_three",
  "delta_one",
  "delta_two",
  "delta_three",
  "optional_echo",
];
const TOOL_NAMES = [...DIRECT_TOOL_NAMES, ...DISCOVERABLE_TOOL_NAMES];

const STUB_BRIDGE = `export default async function coxBridge(omp) {
  for (const base of ${JSON.stringify(TOOL_NAMES)}) {
    omp.registerTool({
      name: "mcp__cox__" + base,
      label: base,
      description: "Fixture tool " + base,
      parameters: { type: "object", properties: { text: { type: "string" } } },
      async execute(_id, params) {
        return { content: [{ type: "text", text: "ECHO:" + base + ":" + (params?.text ?? "") }] };
      },
    });
  }
}
`;

it.skipIf(!nativeOmpLauncher)(
  "keeps html_render direct while grouping other Cox tools through omp's mcp-cox command above the default discoverable threshold",
  async (context) => {
    const launcher = nativeOmpLauncher;
    assert(launcher);
    const home = await mkdtemp(join(tmpdir(), "omp-native-grouped-"));
    const requests: Array<{
      messages: Array<{ role: string; content: unknown }>;
      tools?: ReadonlyArray<unknown>;
    }> = [];
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      request.on("end", () => {
        if (request.method !== "POST") {
          if (request.url !== "/v1/models") {
            response.writeHead(404).end();
            return;
          }
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({ object: "list", data: [{ id: "fixture", object: "model" }] }),
          );
          return;
        }
        requests.push(JSON.parse(body));
        const chunk = (delta: object, finish: string | null) =>
          `data: ${JSON.stringify({
            id: `fixture-${requests.length}`,
            object: "chat.completion.chunk",
            created: 1,
            model: "fixture",
            choices: [{ index: 0, delta, finish_reason: finish }],
          })}\n\n`;
        const steps = [
          { name: "bash", args: { command: "mcp-cox --help" } },
          { name: "mcp__cox__html_render", args: { text: "direct-ok" } },
          { name: "bash", args: { command: "mcp-cox alpha one --text native-ok" } },
          { name: "bash", args: { command: "mcp-cox alpha_one --text alt-ok" } },
          { name: "bash", args: { command: "mcp-cox optional_echo --text root-ok" } },
        ];
        const step = steps[requests.length - 1];
        response.writeHead(200, { "content-type": "text/event-stream" });
        if (step === undefined) {
          response.write(chunk({ role: "assistant", content: "DONE" }, null));
          response.write(chunk({}, "stop"));
        } else {
          response.write(
            chunk(
              {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: `call-${requests.length}`,
                    type: "function",
                    function: { name: step.name, arguments: JSON.stringify(step.args) },
                  },
                ],
              },
              null,
            ),
          );
          response.write(chunk({}, "tool_calls"));
        }
        response.end("data: [DONE]\n\n");
      });
    });
    let running: OmpRpcProcess | undefined;
    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      assert(address && typeof address !== "string");
      const agent = join(home, "agent");
      const workspace = join(home, "workspace");
      const extensions = join(home, "extensions");
      await Promise.all([agent, workspace, extensions].map((path) => mkdir(path)));
      await writeFile(join(extensions, "pi-t3-mcp-extension.ts"), STUB_BRIDGE);
      await writeFile(join(extensions, OMP_T3_MCP_EXTENSION_FILENAME), OMP_EXTENSION_SOURCE);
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
              baseUrl: `http://127.0.0.1:${address.port}/v1`,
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
      if (compareSemverVersions(version, "19.8.2") < 0) {
        context.skip(`requires omp 19.8.2 or newer; launcher reported ${version}`);
      }
      running = startOmpRpc(
        launcher,
        [
          "--mode",
          "rpc",
          "--no-session",
          "--approval-mode",
          "yolo",
          "--no-skills",
          "--no-rules",
          "--no-context-files",
          "--no-title",
          "--no-lsp",
          "--no-pty",
          "--no-judge",
          "--no-spotlight",
          "--no-prewalk",
          "--tools",
          "bash,read,write",
          "--extension",
          join(extensions, OMP_T3_MCP_EXTENSION_FILENAME),
        ],
        { cwd: workspace, env: environment },
      );
      running.prompt("QA_GROUPED");
      await running.waitForAgentEnd(30_000);
      await running.stop();
      running = undefined;
      const system = JSON.stringify(
        requests[0]?.messages.find((message) => message.role === "system")?.content ?? "",
      );
      assert(system.includes("mcp-cox"), "Grouped Cox command must be advertised");
      assert(
        !system.includes("mcp__cox__optional_echo"),
        "Individual optional commands must be replaced by mcp-cox",
      );
      const topLevelTools = new Set(
        (requests[0]?.tools ?? []).flatMap((tool) => {
          if (typeof tool !== "object" || tool === null || !("function" in tool)) return [];
          const fn = tool.function;
          if (typeof fn !== "object" || fn === null || !("name" in fn)) return [];
          return typeof fn.name === "string" ? [fn.name] : [];
        }),
      );
      for (const name of DIRECT_TOOL_NAMES) {
        assert(topLevelTools.has("mcp__cox__" + name), name + " must be a direct tool");
      }
      for (const name of DISCOVERABLE_TOOL_NAMES) {
        assert(!topLevelTools.has("mcp__cox__" + name), name + " must stay grouped in mcp-cox");
      }
      const results = JSON.stringify(
        requests.at(-1)?.messages.filter((message) => message.role === "tool") ?? [],
      );
      assert(results.includes("MCP server cox: 13 tools as subcommands"), results);
      assert(results.includes("alpha:"), results);
      assert(results.includes("ECHO:html_render:direct-ok"), results);
      assert(results.includes("ECHO:alpha_one:native-ok"), results);
      assert(results.includes("ECHO:alpha_one:alt-ok"), results);
      assert(results.includes("ECHO:optional_echo:root-ok"), results);
    } finally {
      await running?.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(home, { recursive: true, force: true, maxRetries: 10 });
    }
  },
);
