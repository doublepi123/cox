// @effect-diagnostics nodeBuiltinImport:off - Native fixture drives the omp CLI over raw RPC with a loopback model server.
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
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

const OMP_MCP_COMMANDS_VERSION = "19.8.2";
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

type FixtureStep = {
  readonly name: string;
  readonly args: object;
};

function writeChatResponse(
  response: ServerResponse,
  stream: boolean | undefined,
  id: string,
  turn: { readonly content?: string; readonly toolCall?: FixtureStep },
  finish: string,
) {
  const delta =
    turn.toolCall !== undefined
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: `call-${id}`,
              type: "function",
              function: {
                name: turn.toolCall.name,
                arguments: JSON.stringify(turn.toolCall.args),
              },
            },
          ],
        }
      : { role: "assistant", content: turn.content ?? "" };
  const body = (object: string, choices: unknown) =>
    JSON.stringify({ id, object, created: 1, model: "fixture", choices });
  if (stream === false) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(body("chat.completion", [{ index: 0, message: delta, finish_reason: finish }]));
    return;
  }
  const chunk = (payload: object, finishReason: string | null) =>
    `data: ${body("chat.completion.chunk", [{ index: 0, delta: payload, finish_reason: finishReason }])}\n\n`;
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.write(chunk(delta, null));
  response.write(chunk({}, finish));
  response.end("data: [DONE]\n\n");
}

async function runGroupedFixture(
  skip: (message: string) => void,
  evalActive: boolean,
): Promise<void> {
  const launcher = nativeOmpLauncher;
  assert(launcher);
  const home = await mkdtemp(join(tmpdir(), "omp-native-grouped-"));
  const requests: Array<{
    readonly messages: ReadonlyArray<{ readonly role: string; readonly content: unknown }>;
    readonly tools?: ReadonlyArray<unknown>;
  }> = [];
  let steps: ReadonlyArray<FixtureStep> = [];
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
      const parsed = JSON.parse(body) as {
        readonly messages: ReadonlyArray<{ readonly role: string; readonly content: unknown }>;
        readonly tools?: ReadonlyArray<unknown>;
        readonly stream?: boolean;
      };
      if (parsed.messages.length === 1 && (parsed.tools?.length ?? 0) === 0) {
        writeChatResponse(
          response,
          parsed.stream,
          "fixture-hint",
          { content: "Cox tools." },
          "stop",
        );
        return;
      }
      requests.push(parsed);
      const step = steps[requests.length - 1];
      const id = `fixture-${requests.length}`;
      if (step === undefined) {
        writeChatResponse(response, parsed.stream, id, { content: "DONE" }, "stop");
      } else {
        writeChatResponse(response, parsed.stream, id, { toolCall: step }, "tool_calls");
      }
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
    if (compareSemverVersions(version, OMP_MCP_COMMANDS_VERSION) < 0) {
      skip(`requires omp ${OMP_MCP_COMMANDS_VERSION} or newer; launcher reported ${version}`);
      return;
    }
    steps = [
      { name: "bash", args: { command: "mcp-cox --help" } },
      evalActive
        ? {
            name: "eval",
            args: {
              language: "js",
              code: 'print(await cox.html_render({ text: "eval-ok" }))',
            },
          }
        : { name: "mcp__cox__html_render", args: { text: "direct-ok" } },
      { name: "bash", args: { command: "mcp-cox alpha one --text native-ok" } },
      { name: "bash", args: { command: "mcp-cox alpha_one --text alt-ok" } },
      { name: "bash", args: { command: "mcp-cox optional_echo --text root-ok" } },
    ];
    running = startOmpRpc(
      launcher,
      [
        "--mode",
        "rpc-ui",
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
        evalActive ? "bash,read,write,eval" : "bash,read,write",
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
    const topLevelTools = new Map<string, string>();
    for (const tool of requests[0]?.tools ?? []) {
      if (typeof tool !== "object" || tool === null || !("function" in tool)) continue;
      const fn = tool.function;
      if (typeof fn !== "object" || fn === null || !("name" in fn) || typeof fn.name !== "string") {
        continue;
      }
      const description =
        "description" in fn && typeof fn.description === "string" ? fn.description : "";
      topLevelTools.set(fn.name, description);
    }
    if (evalActive) {
      assert(
        topLevelTools.get("eval")?.includes("help://eval/cox"),
        "Eval tool description must advertise help://eval/cox",
      );
      for (const name of DIRECT_TOOL_NAMES) {
        assert(
          !topLevelTools.has("mcp__cox__" + name),
          name + " must be reachable through the eval namespace instead of the top-level tool list",
        );
      }
    } else {
      for (const name of DIRECT_TOOL_NAMES) {
        assert(topLevelTools.has("mcp__cox__" + name), name + " must be a direct tool");
      }
    }
    for (const name of DISCOVERABLE_TOOL_NAMES) {
      assert(!topLevelTools.has("mcp__cox__" + name), name + " must stay grouped in mcp-cox");
    }
    const results = JSON.stringify(
      requests.at(-1)?.messages.filter((message) => message.role === "tool") ?? [],
    );
    assert(results.includes("MCP server cox: 13 tools as subcommands"), results);
    assert(results.includes("alpha:"), results);
    assert(
      results.includes(evalActive ? "ECHO:html_render:eval-ok" : "ECHO:html_render:direct-ok"),
      results,
    );
    assert(results.includes("ECHO:alpha_one:native-ok"), results);
    assert(results.includes("ECHO:alpha_one:alt-ok"), results);
    assert(results.includes("ECHO:optional_echo:root-ok"), results);
  } finally {
    await running?.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true, maxRetries: 10 });
  }
}

it.skipIf(!nativeOmpLauncher)(
  "keeps html_render direct while grouping other Cox tools through omp's mcp-cox command above the default discoverable threshold",
  async (context) => {
    await runGroupedFixture((message) => context.skip(message), false);
  },
);

it.skipIf(!nativeOmpLauncher)(
  "routes over-threshold Cox tools through the eval namespace while eval is active in rpc-ui",
  async (context) => {
    await runGroupedFixture((message) => context.skip(message), true);
  },
);
