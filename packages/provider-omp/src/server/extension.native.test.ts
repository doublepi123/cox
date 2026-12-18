// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - Native fixture drives the omp CLI over raw RPC with a loopback model server.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { it } from "vite-plus/test";
import { OMP_EXTENSION_SOURCE, OMP_T3_MCP_EXTENSION_FILENAME } from "./extension.ts";

const STUB_BRIDGE = `export default async function coxBridge(omp) {
  omp.registerTool({
    name: "mcp__cox__optional_echo",
    label: "optional_echo",
    description: "Echo text back",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    async execute(_id, params) {
      return { content: [{ type: "text", text: "ECHO:" + params.text }] };
    },
  });
}
`;

it.skipIf(!process.env.COX_OMP_NPM_TEST_LAUNCHER)(
  "reaches optional Cox tools the way the bridge instructions describe",
  async () => {
    const launcher = process.env.COX_OMP_NPM_TEST_LAUNCHER;
    const bun = process.env.COX_OMP_BUN_PATH;
    assert(launcher && bun, "Both native launcher and Bun must be configured");
    const home = await mkdtemp(join(tmpdir(), "omp-native-extension-"));
    const requests: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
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
      const version = await new Promise<string>((resolve, reject) => {
        const probe = spawn(launcher, ["--version"], { env: environment });
        let output = "";
        probe.stdout.on("data", (chunk: Buffer) => {
          output += chunk.toString();
        });
        probe.on("error", reject);
        probe.on("close", () => resolve(/\d+\.\d+\.\d+/.exec(output)?.[0] ?? ""));
      });
      assert(version.length > 0, "omp --version must print a version");
      const commands = compareSemverVersions(version, "19.1.0") >= 0;
      steps = commands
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
          ];
      const child = spawn(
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
        { cwd: workspace, env: environment, stdio: ["pipe", "pipe", "pipe"] },
      );
      try {
        await new Promise<void>((resolve, reject) => {
          let output = "";
          const timer = setTimeout(() => reject(new Error("omp did not end the turn")), 60_000);
          child.stdout.on("data", (chunk: Buffer) => {
            output += chunk.toString();
            if (output.includes('"type":"agent_end"')) {
              clearTimeout(timer);
              resolve();
            }
          });
          child.on("exit", (code) => {
            clearTimeout(timer);
            reject(new Error(`omp exited with ${code}`));
          });
          child.stdin.write(`${JSON.stringify({ type: "prompt", message: "QA_EXTENSION" })}\n`);
        });
      } finally {
        child.kill();
      }
      const system = JSON.stringify(
        requests[0]?.messages.find((message) => message.role === "system")?.content ?? "",
      );
      assert(system.includes("mcp__cox__optional_echo"), "Optional tool must be advertised");
      assert.equal(system.includes("xd://"), !commands);
      const result = JSON.stringify(requests.at(-1)?.messages.at(-1)?.content ?? "");
      assert(result.includes("ECHO:native-ok"), result);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(home, { recursive: true, force: true });
    }
  },
  120_000,
);
