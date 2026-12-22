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
} from "./ompNativeTestkit.ts";

const STUB_BRIDGE = `export default async function coxBridge(omp) {
  for (const name of ["html_render", "optional_echo"]) {
    omp.registerTool({
      name: "mcp__cox__" + name,
      label: name,
      description: "Echo text back",
      parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
      async execute(_id, params) {
        return { content: [{ type: "text", text: "ECHO:" + name + ":" + params.text }] };
      },
    });
  }
}
`;

it.skipIf(!nativeOmpLauncher)(
  "reaches optional Cox tools the way the bridge instructions describe",
  async () => {
    const launcher = nativeOmpLauncher;
    assert(launcher);
    const home = await mkdtemp(join(tmpdir(), "omp-native-extension-"));
    const requests: Array<{
      messages: Array<{ role: string; content: unknown }>;
      tools?: ReadonlyArray<unknown>;
    }> = [];
    let steps: ReadonlyArray<{ name: string; args: object }> = [];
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
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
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
      const commands = compareSemverVersions(version, "19.1.0") >= 0;
      steps = [
        { name: "mcp__cox__html_render", args: { text: "native-html" } },
        ...(commands
          ? [
              { name: "bash", args: { command: "mcp__cox__optional_echo --help" } },
              { name: "bash", args: { command: "mcp__cox__optional_echo --text native-ok" } },
            ]
          : [
              { name: "read", args: { path: "xd://mcp__cox__optional_echo" } },
              {
                name: "write",
                args: {
                  path: "xd://mcp__cox__optional_echo",
                  content: JSON.stringify({ text: "native-ok" }),
                },
              },
            ]),
      ];
      const running = startOmpRpc(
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
      try {
        running.prompt("QA_EXTENSION");
        await running.waitForAgentEnd(30_000);
      } finally {
        await running.stop();
      }
      const system = JSON.stringify(
        requests[0]?.messages.find((message) => message.role === "system")?.content ?? "",
      );
      assert(system.includes("mcp__cox__optional_echo"), "Optional tool must be advertised");
      assert.equal(system.includes("xd://"), !commands);
      const topLevelTools = new Set(
        (requests[0]?.tools ?? []).flatMap((tool) => {
          if (typeof tool !== "object" || tool === null || !("function" in tool)) return [];
          const fn = tool.function;
          if (typeof fn !== "object" || fn === null || !("name" in fn)) return [];
          return typeof fn.name === "string" ? [fn.name] : [];
        }),
      );
      assert(topLevelTools.has("mcp__cox__html_render"), "html_render must be a direct tool");
      assert(
        !topLevelTools.has("mcp__cox__optional_echo"),
        "Optional tool must stay off the top-level tool list",
      );
      const results = JSON.stringify(
        requests.at(-1)?.messages.filter((message) => message.role === "tool") ?? [],
      );
      assert(results.includes("ECHO:html_render:native-html"), results);
      assert(results.includes("ECHO:optional_echo:native-ok"), results);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(home, { recursive: true, force: true, maxRetries: 10 });
    }
  },
);
