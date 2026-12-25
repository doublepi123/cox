// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - Native fixture drives the omp CLI over raw RPC with a loopback model server.
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import type { PiRpcConnection, PiRpcRecord } from "@t3tools/provider-pi/server";
import { it } from "vite-plus/test";
import { OMP_EXTENSION_SOURCE, OMP_T3_MCP_EXTENSION_FILENAME } from "./extension.ts";
import {
  OMP_CONTROL_CHALLENGE_ENV,
  createOmpExtensionControl,
  type OmpExtensionControlAction,
} from "./extensionControl.ts";
import { ompRecord } from "./framing.ts";
import {
  assertExpectedOmpVersion,
  nativeOmpLauncher,
  ompNativeEnvironment,
  probeOmpVersion,
  startOmpRpc,
  type OmpRpcProcess,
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
          "bash,read,write,eval",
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

const assistantText = (message: PiRpcRecord) => {
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) => {
      const value = ompRecord(block);
      return value.type === "text" && typeof value.text === "string" ? [value.text] : [];
    })
    .join("");
};

it.skipIf(!nativeOmpLauncher)(
  "bridges private extension controls for memory and assistant branch edits",
  async () => {
    const launcher = nativeOmpLauncher;
    assert(launcher);
    const home = await mkdtemp(join(tmpdir(), "omp-native-control-"));
    let replies = 0;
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
        replies += 1;
        const chunk = (delta: object, finish: string | null) =>
          `data: ${JSON.stringify({
            id: `fixture-${replies}`,
            object: "chat.completion.chunk",
            created: 1,
            model: "fixture",
            choices: [{ index: 0, delta, finish_reason: finish }],
          })}\n\n`;
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(chunk({ role: "assistant", content: "NATIVE_ORIGINAL_REPLY" }, null));
        response.write(chunk({}, "stop"));
        response.end("data: [DONE]\n\n");
      });
    });
    const listening = Promise.withResolvers<void>();
    server.listen(0, "127.0.0.1", () => listening.resolve());
    await listening.promise;
    const control = createOmpExtensionControl();
    const challenge = control.env[OMP_CONTROL_CHALLENGE_ENV];
    assert(typeof challenge === "string" && challenge.length > 0);
    let running: OmpRpcProcess | undefined;
    const pending = new Map<
      string,
      {
        readonly resolve: (record: PiRpcRecord) => void;
        readonly reject: (error: Error) => void;
        readonly timer: NodeJS.Timeout;
      }
    >();
    let buffer = "";
    let serial = 0;
    let observedInternal = 0;
    const sentFrames: Array<PiRpcRecord> = [];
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
          memory: { backend: "local" },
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
        ...ompNativeEnvironment(home, agent),
        ...control.env,
      };
      const version = await probeOmpVersion(launcher, environment);
      assertExpectedOmpVersion(version);
      const omp = startOmpRpc(
        launcher,
        [
          "--mode",
          "rpc",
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
          "read,write",
          "--extension",
          join(extensions, OMP_T3_MCP_EXTENSION_FILENAME),
        ],
        { cwd: workspace, env: environment },
      );
      running = omp;
      const write = (record: PiRpcRecord) => {
        const stdin = omp.child.stdin;
        assert(stdin, "OMP stdin must be writable");
        sentFrames.push(record);
        stdin.write(`${JSON.stringify(record)}\n`);
      };
      const send: PiRpcConnection["send"] = (record) => Effect.sync(() => write(record));
      const call = (record: PiRpcRecord, timeoutMs = 30_000) => {
        serial += 1;
        const id = `control-fixture-${serial}`;
        const { promise, resolve, reject } = Promise.withResolvers<PiRpcRecord>();
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`OMP RPC ${String(record.type)} timed out`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        write({ ...record, id });
        return promise;
      };
      omp.child.stdout?.on("data", (chunk: Buffer) => {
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
          const record = ompRecord(parsed);
          if (record.type === "extension_ui_request" && control.observe(record)) {
            observedInternal += 1;
            continue;
          }
          if (record.type === "response" && typeof record.id === "string") {
            const waiter = pending.get(record.id);
            if (waiter === undefined) continue;
            pending.delete(record.id);
            clearTimeout(waiter.timer);
            if (record.success === false)
              waiter.reject(new Error(String(record.error ?? "OMP RPC failed")));
            else waiter.resolve(record);
          }
        }
      });
      const rpcData = async (record: PiRpcRecord) => {
        const response = await call(record);
        return ompRecord(response.data);
      };

      const initialState = await rpcData({ type: "get_state" });
      assert.equal(initialState.isSettled, true);
      omp.prompt("NATIVE_CONTROL_PROMPT");
      await omp.waitForAgentEnd(30_000);
      const currentState = await rpcData({ type: "get_state" });
      const sessionFile = currentState.sessionFile;
      assert(typeof sessionFile === "string" && sessionFile.length > 0);
      const initialListing = await rpcData({ type: "get_entries" });
      const initialEntries = Array.isArray(initialListing.entries)
        ? initialListing.entries.map(ompRecord)
        : [];
      const originalAssistant = initialEntries.findLast(
        (entry) => entry.type === "message" && ompRecord(entry.message).role === "assistant",
      );
      assert(originalAssistant && typeof originalAssistant.id === "string");
      const originalEntryId = originalAssistant.id;
      const originalLeaf = initialListing.leafId;
      assert(typeof originalLeaf === "string" && originalLeaf.length > 0);
      assert.equal(originalLeaf, originalEntryId);
      const originalMessage = ompRecord(originalAssistant.message);
      assert.equal(assistantText(originalMessage), "NATIVE_ORIGINAL_REPLY");
      const beforeEditTranscript = await readFile(sessionFile, "utf8");
      const requestControl = (action: OmpExtensionControlAction) =>
        Effect.runPromise(control.request(send, sessionFile, action));

      const memoryStatus = ompRecord(await requestControl({ type: "memoryStatus" }));
      assert.equal(memoryStatus.backend, "local");
      assert.equal(memoryStatus.active, true);
      assert.equal(memoryStatus.writable, true);
      assert.equal(memoryStatus.searchable, false);
      assert.equal("database" in memoryStatus, false);
      assert.equal("lastMemory" in memoryStatus, false);

      const privateQuery = "NATIVE_PRIVATE_MEMORY_QUERY";
      const searchError = await Effect.runPromise(
        control
          .request(send, sessionFile, { type: "memorySearch", query: privateQuery })
          .pipe(Effect.asVoid, Effect.flip),
      );
      assert.equal(searchError._tag, "PiRpcError");
      if (searchError._tag === "PiRpcError") {
        assert.equal(searchError.errorCode, "memory_unavailable");
      }

      const privateMemory = "NATIVE_PRIVATE_MEMORY_CONTENT";
      const memorySave = ompRecord(
        await requestControl({ type: "memorySave", content: privateMemory }),
      );
      assert.equal(memorySave.backend, "local");
      assert.equal(memorySave.stored, 1);
      assert.equal(typeof memorySave.message, "string");

      const editAction = {
        type: "edit" as const,
        entryId: originalEntryId,
        text: "NATIVE_EDITED_REPLY",
        expectedLeafId: originalLeaf,
      };
      const unchanged = ompRecord(
        await requestControl({ ...editAction, text: "NATIVE_ORIGINAL_REPLY" }),
      );
      assert.equal(unchanged.leafId, originalLeaf);
      assert.equal(await readFile(sessionFile, "utf8"), beforeEditTranscript);

      const edited = ompRecord(await requestControl(editAction));
      assert(typeof edited.leafId === "string" && edited.leafId.length > 0);
      const editedLeafId = edited.leafId;
      assert.notEqual(editedLeafId, originalLeaf);
      const afterEditTranscript = await readFile(sessionFile, "utf8");
      assert(afterEditTranscript.startsWith(beforeEditTranscript));
      assert(afterEditTranscript.length > beforeEditTranscript.length);

      const afterEditListing = await rpcData({ type: "get_entries" });
      assert.equal(afterEditListing.leafId, originalLeaf);
      const afterEditEntries = Array.isArray(afterEditListing.entries)
        ? afterEditListing.entries.map(ompRecord)
        : [];
      const editedEntry = afterEditEntries.find((entry) => entry.id === editedLeafId);
      assert(editedEntry, "Edited assistant entry must be appended");
      assert.equal(editedEntry.type, "message");
      assert.equal(editedEntry.parentId, originalAssistant.parentId);
      const editedMessage = ompRecord(editedEntry.message);
      assert.equal(editedMessage.role, "assistant");
      assert.equal(editedMessage.stopReason, "stop");
      assert.deepEqual(editedMessage.content, [{ type: "text", text: "NATIVE_EDITED_REPLY" }]);
      const editedUsage = ompRecord(editedMessage.usage);
      assert.equal(editedUsage.input, 0);
      assert.equal(editedUsage.output, 0);
      assert.equal(editedUsage.cacheRead, 0);
      assert.equal(editedUsage.cacheWrite, 0);
      const originalAfterEdit = afterEditEntries.find((entry) => entry.id === originalEntryId);
      assert(originalAfterEdit);
      assert.equal(assistantText(ompRecord(originalAfterEdit.message)), "NATIVE_ORIGINAL_REPLY");

      const stale = await Effect.runPromise(
        control
          .request(send, sessionFile, {
            ...editAction,
            text: "NATIVE_STALE_EDIT",
            expectedLeafId: "stale-leaf",
          })
          .pipe(Effect.asVoid, Effect.flip),
      );
      assert.equal(stale._tag, "PiRpcError");
      if (stale._tag === "PiRpcError") assert.equal(stale.errorCode, "stale_leaf");

      const navigation = await call({ type: "navigate_tree", entryId: editedLeafId });
      assert.equal(navigation.success, true);
      const navigated = await rpcData({ type: "get_entries" });
      assert.equal(navigated.leafId, editedLeafId);

      control.reset();
      const afterReset = ompRecord(await requestControl({ type: "memoryStatus" }));
      assert.equal(afterReset.backend, "local");

      const finalTranscript = await readFile(sessionFile, "utf8");
      assert(!finalTranscript.includes(challenge), "challenge must not enter the transcript");
      assert(!finalTranscript.includes("cox-omp-control"));
      assert(!finalTranscript.includes(privateMemory));
      assert(!finalTranscript.includes(privateQuery));
      assert(finalTranscript.includes("NATIVE_EDITED_REPLY"));
      assert(observedInternal >= 2);
      assert(sentFrames.some((record) => record.type === "extension_ui_response"));
    } finally {
      for (const waiter of pending.values()) clearTimeout(waiter.timer);
      pending.clear();
      await running?.stop();
      server.closeAllConnections();
      const closed = Promise.withResolvers<void>();
      server.close(() => closed.resolve());
      await closed.promise;
      await rm(home, { recursive: true, force: true, maxRetries: 10 });
    }
  },
);
