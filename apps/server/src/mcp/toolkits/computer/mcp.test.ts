import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type DesktopComputerRequest,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { McpSchema, McpServer } from "effect/ai";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";
import * as DesktopComputerLink from "../../../computer/DesktopComputerLink.ts";
import * as ServerConfig from "../../../config.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpSessionRegistry from "../../McpSessionRegistry.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";

const threadId = ThreadId.make("computer-mcp-thread");
const invocation: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("computer-mcp-environment"),
  requestNamespace: "computer-mcp-session",
  thread: {
    threadId,
    providerSessionId: "computer-mcp-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 1,
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "computer-mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "computer-mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const listeners = new Set<(message: unknown) => void>();
const sent: Array<unknown> = [];
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
const image = {
  mimeType: "image/png",
  data: png.toString("base64"),
  width: 2,
  height: 1,
  frameId: "f1",
};
const channel: DesktopComputerLink.DesktopComputerChannel = {
  send: (message) => {
    sent.push(message);
    const request = message as DesktopComputerRequest;
    if (request.type !== "cox:computer-request") return true;
    queueMicrotask(() => {
      for (const listener of listeners)
        listener(
          "windowId" in request.action && request.action.windowId === "gone"
            ? {
                type: "cox:computer-reply",
                id: request.id,
                ok: false,
                error: {
                  code: "not-found",
                  message: "window 'gone' was not found; it may be closed",
                  recovery: "Call computer_windows for current window ids.",
                },
              }
            : request.action.kind === "screenshot" || request.action.kind === "zoom"
              ? {
                  type: "cox:computer-reply",
                  id: request.id,
                  ok: true,
                  result: { frameId: "f1", width: 2, height: 1 },
                  image: request.action.kind === "zoom" ? { ...image, frameId: null } : image,
                }
              : request.action.kind === "fillForm"
                ? {
                    type: "cox:computer-reply",
                    id: request.id,
                    ok: true,
                    result:
                      request.action.windowId === "blocked"
                        ? {
                            window: { id: "blocked" },
                            completed: 0,
                            remaining: request.action.fields.length,
                            status: "blocked",
                            failure: { code: "not-found", message: "The AX field was not found." },
                          }
                        : {
                            window: { id: request.action.windowId },
                            completed: request.action.fields.length,
                            remaining: 0,
                            status: "completed",
                          },
                    ...(request.action.screenshot ? { image } : {}),
                  }
                : { type: "cox:computer-reply", id: request.id, ok: true, result: "typed" },
        );
    });
    return true;
  },
  subscribe: (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

const layerComputerTest = McpHttpServer.layerComputerToolkit.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(DesktopComputerLink.layerChannel(channel, 1_000)),
  Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
);
const layerState = ServerConfig.layerTest(process.cwd(), { prefix: "cox-computer-mcp-" }).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const layerTest = layerComputerTest.pipe(Layer.provideMerge(layerState));

const call = (
  name: string,
  args: Record<string, unknown>,
  scope: McpInvocationContext.McpInvocationScope = invocation,
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
  });

const enabled = (name: string) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const entry = server.tools.find(({ tool }) => tool.name === name);
    expect(entry).toBeDefined();
    const visible = Context.getOrUndefined(entry!.annotations, McpSchema.EnabledWhen);
    return visible === undefined || visible({ protocolVersion: "2025-06-18", capabilities: {} });
  });

it.effect("serves computer tools over MCP only while the desktop enables them", () =>
  Effect.gen(function* () {
    for (const listener of listeners)
      listener({ type: "cox:computer-availability", enabled: false, ready: false, missing: [] });
    expect(yield* enabled("computer_type")).toBe(false);
    expect(yield* enabled("computer_fill_form")).toBe(false);
    for (const listener of listeners)
      listener({ type: "cox:computer-availability", enabled: true, ready: true, missing: [] });
    expect(yield* enabled("computer_type")).toBe(true);
    expect(yield* enabled("computer_screenshot")).toBe(true);
    expect(yield* enabled("computer_fill_form")).toBe(false);
    enableComputer();
    expect(yield* enabled("computer_fill_form")).toBe(true);
    const typed = yield* Effect.forkChild(
      call("computer_type", { window_id: "42", text: "cox line" }),
    );
    const typedResult = yield* Fiber.join(typed);
    expect(typedResult.isError).not.toBe(true);
    expect(JSON.stringify(typedResult.content)).toContain("typed");
    expect(sent).toContainEqual(
      expect.objectContaining({
        type: "cox:computer-request",
        threadId,
        agent: "codex",
        action: { kind: "type", windowId: "42", text: "cox line" },
      }),
    );
    const shot = yield* call("computer_screenshot", { window_id: "42" });
    expect(shot.isError).not.toBe(true);
    expect(shot.content.map((part) => part.type)).toEqual(["text", "image"]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("advertises and routes window crops only to a compatible local desktop", () =>
  Effect.gen(function* () {
    enableComputer();
    expect(yield* enabled("computer_zoom")).toBe(false);
    const cropped = { window_id: "42", region: { x: 0, y: 0, width: 2, height: 1 } };
    expect(yield* call("computer_zoom", cropped).pipe(Effect.flip)).toMatchObject({
      _tag: "InvalidParams",
    });
    for (const listener of listeners)
      listener({
        type: "cox:computer-availability",
        enabled: true,
        ready: true,
        missing: [],
        zoom: true,
      });
    expect(yield* enabled("computer_zoom")).toBe(true);
    const result = yield* call("computer_zoom", cropped);
    expect(result.isError).toBe(false);
    expect(result.content.map((part) => part.type)).toEqual(["text", "image"]);
    expect(result.structuredContent).not.toHaveProperty("frameId");
    expect(sent.at(-1)).toMatchObject({
      action: { kind: "zoom", windowId: "42", region: cropped.region },
    });
    const count = sent.length;
    expect(
      (yield* call("computer_zoom", { ...cropped, region: { ...cropped.region, x: -1 } })).isError,
    ).toBe(true);
    expect(sent).toHaveLength(count);
  }).pipe(Effect.provide(layerTest)),
);

const enableComputer = () => {
  for (const listener of listeners)
    listener({
      type: "cox:computer-availability",
      enabled: true,
      ready: true,
      missing: [],
      formFill: true,
    });
};
const fields = [{ title: "Order reference", role: "AXTextField", value: "" }];

it.effect(
  "makes Cox status directly discoverable in deferred sessions without exposing input",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const transport = McpHttpServer.layerMcpTransport(
          Layer.mergeAll(McpHttpServer.layerComputerToolkit, McpHttpServer.layerDeferredProxy),
        ).pipe(
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
          Layer.provide(DesktopComputerLink.layerChannel(channel, 1_000)),
          Layer.provide(
            Layer.mock(McpSessionRegistry.McpSessionRegistry)({
              resolve: (token) =>
                Effect.succeed(
                  token === "computer-provider" && invocation.thread
                    ? { ...invocation, thread: invocation.thread, client: undefined }
                    : undefined,
                ),
            }),
          ),
          Layer.provide(layerState),
        );
        yield* HttpRouter.serve(transport, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.build,
        );
        const http = yield* HttpClient.HttpClient;
        const headers = {
          accept: "application/json, text/event-stream",
          authorization: "Bearer computer-provider",
          "cox-tool-exposure": "deferred-proxy",
        };
        const body = (method: string, params: Record<string, unknown>) =>
          HttpBody.text(
            JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
            "application/json",
          );
        const initialized = yield* http.post("/mcp", {
          headers,
          body: body("initialize", client.initializePayload),
        });
        const request = (method: string, params: Record<string, unknown> = {}) =>
          http
            .post("/mcp", {
              headers: {
                ...headers,
                "mcp-session-id": initialized.headers["mcp-session-id"]!,
                "mcp-protocol-version": "2025-06-18",
              },
              body: body(method, params),
            })
            .pipe(Effect.flatMap((response) => response.json));
        expect(JSON.stringify(yield* request("tools/list"))).not.toContain(
          '"name":"computer_status"',
        );
        enableComputer();
        const advertised = yield* request("tools/list");
        expect(advertised).toMatchObject({
          result: {
            tools: expect.arrayContaining([
              expect.objectContaining({
                name: "computer_status",
                description: expect.stringContaining("Use this Cox controller by default"),
              }),
            ]),
          },
        });
        expect(JSON.stringify(advertised)).not.toContain('"name":"computer_type"');
        expect(
          yield* request("tools/call", { name: "computer_status", arguments: {} }),
        ).toHaveProperty("result");
        expect(sent.at(-1)).toMatchObject({ threadId, action: { kind: "status" } });
        expect(
          yield* request("tools/call", {
            name: "cox_tool_search",
            arguments: { query: "computer_type" },
          }),
        ).toMatchObject({
          result: {
            structuredContent: {
              tools: expect.arrayContaining([expect.objectContaining({ name: "computer_type" })]),
            },
          },
        });
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "fills exact fields as one internal thread action without embedding images by default",
  () =>
    Effect.gen(function* () {
      enableComputer();
      const output = yield* call("computer_fill_form", { window_id: "42", fields });
      expect(output.isError).not.toBe(true);
      expect(output.structuredContent).toMatchObject({
        result: { completed: 1, remaining: 0, status: "completed" },
      });
      expect(output.content.map((part) => part.type)).toEqual(["text"]);
      expect(sent.at(-1)).toMatchObject({
        threadId,
        action: { kind: "fillForm", windowId: "42", fields },
      });
      expect((sent.at(-1) as DesktopComputerRequest).action).not.toHaveProperty("screenshot");

      const preview = yield* call("computer_fill_form", {
        window_id: "42",
        fields,
        screenshot: true,
      });
      expect(preview.content.map((part) => part.type)).toEqual(["text", "image"]);
      expect(preview.structuredContent).toMatchObject({
        screenshot: { mimeType: "image/png", width: 2, height: 1 },
      });
      expect(preview.structuredContent).not.toHaveProperty("screenshot.data");

      const blocked = yield* call("computer_fill_form", { window_id: "blocked", fields });
      expect(blocked.structuredContent).toMatchObject({
        result: { status: "blocked", completed: 0, remaining: 1, failure: { code: "not-found" } },
      });
    }).pipe(Effect.provide(layerTest)),
);

it.effect("does not send invalid or external form calls to desktop", () =>
  Effect.gen(function* () {
    enableComputer();
    const count = sent.length;
    const invalid = [
      [],
      Array.from({ length: 7 }, () => fields[0]!),
      [{ ...fields[0], title: "" }],
      [{ ...fields[0], title: "a".repeat(161) }],
      [{ ...fields[0], role: "a".repeat(81) }],
      [{ ...fields[0], value: "a".repeat(2049) }],
    ];
    for (const invalidFields of invalid)
      expect(
        (yield* call("computer_fill_form", { window_id: "42", fields: invalidFields })).isError,
      ).toBe(true);
    for (const scope of [
      { ...invocation, thread: undefined },
      {
        ...invocation,
        client: { sessionId: "external", label: "MCP", access: "full-access" as const },
      },
    ])
      expect(
        yield* call("computer_fill_form", { window_id: "42", fields }, scope).pipe(Effect.flip),
      ).toMatchObject({ _tag: "InvalidParams" });
    expect(sent).toHaveLength(count);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("exposes bounded workflows only when supported, and rejects out-of-scope calls", () =>
  Effect.gen(function* () {
    enableComputer();
    expect(yield* enabled("computer_workflow")).toBe(false);
    expect(yield* enabled("computer_workflow_status")).toBe(false);
    for (const listener of listeners)
      listener({
        type: "cox:computer-availability",
        enabled: true,
        ready: true,
        missing: [],
        workflow: true,
      });
    expect(yield* enabled("computer_workflow")).toBe(true);
    expect(yield* enabled("computer_workflow_status")).toBe(false);
    for (const listener of listeners)
      listener({
        type: "cox:computer-availability",
        enabled: true,
        ready: false,
        missing: [],
        formFill: true,
        workflow: true,
        workflowResume: true,
      });
    expect(yield* enabled("computer_workflow")).toBe(true);
    expect(yield* enabled("computer_workflow_status")).toBe(true);
    const identity = { app: "Fixture", title: "Form", pid: 10, processStart: 123 };
    const steps = [{ kind: "assert", expected: { title: "Ready", role: "AXStaticText" } }];
    const input = { window_id: "42", identity, steps };
    const before = sent.length;
    expect((yield* call("computer_workflow", input)).isError).not.toBe(true);
    expect(sent[before]).toMatchObject({
      action: { kind: "workflow", windowId: "42", identity, steps },
    });
    const resumeToken = "a2079118-2827-4a08-9444-f77894220e22";
    expect((yield* call("computer_workflow_status", {})).isError).not.toBe(true);
    expect(sent[before + 1]).toMatchObject({
      threadId,
      action: { kind: "workflowStatus" },
    });
    expect(
      (yield* call("computer_workflow", {
        ...input,
        resume_token: resumeToken,
        delivery: "background",
      })).isError,
    ).not.toBe(true);
    expect(sent[before + 2]).toMatchObject({
      action: {
        kind: "workflow",
        windowId: "42",
        identity,
        steps,
        resumeToken,
        delivery: "background",
      },
    });
    const after = sent.length;
    for (const invalid of [
      { ...input, identity: { ...identity, processStart: 0 } },
      { ...input, steps: Array.from({ length: 9 }, () => steps[0]) },
      { ...input, steps: [{ kind: "press", keys: ["enter"] }] },
      { ...input, resume_token: "not-a-receipt" },
      { ...input, steps: [{ kind: "wait", expected: steps[0]!.expected, timeout_ms: 5001 }] },
    ])
      expect(yield* call("computer_workflow", invalid).pipe(Effect.flip)).toMatchObject({
        _tag: "InvalidParams",
      });
    expect(
      yield* call("computer_workflow", input, {
        ...invocation,
        client: { sessionId: "external", label: "MCP", access: "full-access" as const },
      }).pipe(Effect.flip),
    ).toMatchObject({ _tag: "InvalidParams" });
    expect(
      yield* call(
        "computer_workflow_status",
        {},
        {
          ...invocation,
          client: { sessionId: "external", label: "MCP", access: "full-access" as const },
        },
      ).pipe(Effect.flip),
    ).toMatchObject({ _tag: "InvalidParams" });
    expect(sent).toHaveLength(after);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("routes linked Chrome only to the internal caller's desktop thread", () =>
  Effect.gen(function* () {
    enableComputer();
    expect(yield* enabled("computer_linked_browser")).toBe(false);
    for (const listener of listeners)
      listener({
        type: "cox:computer-availability",
        enabled: true,
        ready: false,
        missing: ["accessibility"],
        browserLink: true,
      });
    expect(yield* enabled("computer_linked_browser")).toBe(true);
    const input = { action: { operation: "verify", role: "img", text: "Diagram inserted" } };
    const before = sent.length;
    expect((yield* call("computer_linked_browser", input)).isError).not.toBe(true);
    expect(sent[before]).toMatchObject({
      threadId,
      action: { kind: "browserLink", operation: input.action },
    });
    const after = sent.length;
    for (const outside of [
      { ...invocation, thread: undefined },
      {
        ...invocation,
        client: { sessionId: "external", label: "MCP", access: "full-access" as const },
      },
    ])
      expect(
        yield* call("computer_linked_browser", input, outside).pipe(Effect.flip),
      ).toMatchObject({
        _tag: "InvalidParams",
      });
    for (const invalid of [{ operation: "eval" }, { operation: "upload", filepath: "/secret" }])
      expect(
        yield* call("computer_linked_browser", { action: invalid }).pipe(Effect.flip),
      ).toMatchObject({ _tag: "InvalidParams" });
    expect(sent).toHaveLength(after);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("saves only on request to a private path and can omit the embedded image", () =>
  Effect.gen(function* () {
    enableComputer();
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const saved = [];
    for (const [tool, options] of [
      ["computer_screenshot", { save: true, include_image: false }],
      ["computer_fill_form", { save: true, fields }],
    ] as const) {
      const output = yield* call(tool, { window_id: "42", ...options });
      expect(output.content.map((part) => part.type)).toEqual(["text"]);
      expect(output.structuredContent).not.toHaveProperty("saveError");
      const metadata = output.structuredContent;
      const savedPath =
        typeof metadata === "object" && metadata !== null && "screenshotPath" in metadata
          ? metadata.screenshotPath
          : undefined;
      expect(typeof savedPath).toBe("string");
      if (typeof savedPath !== "string") return;
      expect(path.relative(config.stateDir, savedPath).split(path.sep)).toEqual([
        "computer-screenshots",
        expect.any(String),
        expect.any(String),
        expect.any(String),
      ]);
      expect(output.structuredContent).toHaveProperty(
        "artifactId",
        path.basename(path.dirname(savedPath)),
      );
      expect(output.structuredContent).toHaveProperty(
        "sha256",
        expect.stringMatching(/^[a-f0-9]{64}$/),
      );
      expect(path.basename(savedPath)).toBe(
        `cox-screenshot-${path.basename(path.dirname(savedPath))}.png`,
      );
      expect(Buffer.from(yield* fs.readFile(savedPath))).toEqual(png);
      if (process.platform !== "win32") {
        expect((yield* fs.stat(savedPath)).mode & 0o777).toBe(0o600);
        expect((yield* fs.stat(path.dirname(savedPath))).mode & 0o777).toBe(0o700);
      }
      saved.push(savedPath);
    }
    expect(saved[0]).not.toBe(saved[1]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("does not claim a saved screenshot if the PNG was replaced", () =>
  Effect.gen(function* () {
    enableComputer();
    const fs = yield* FileSystem.FileSystem;
    const output = yield* call("computer_screenshot", { window_id: "42", save: true });
    const metadata = output.structuredContent;
    if (
      typeof metadata !== "object" ||
      metadata === null ||
      !("artifactId" in metadata) ||
      typeof metadata.artifactId !== "string" ||
      !("screenshotPath" in metadata) ||
      typeof metadata.screenshotPath !== "string"
    )
      return yield* Effect.die("Expected saved screenshot content metadata");
    yield* fs.writeFile(metadata.screenshotPath, Buffer.concat([png, Buffer.from("changed")]));
    const attempt = yield* call("computer_screenshot_artifact", {
      action: "begin",
      artifact_id: metadata.artifactId,
      document: "guide",
      target: "image",
    });
    expect(attempt.isError).toBe(true);
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "recovers a lost document reply with two screenshot artifacts without duplicate insertion",
  () =>
    Effect.gen(function* () {
      const attach = new Map<string, Array<{ key: string; ref: string }>>();
      const doc = {
        insert(target: string, key: string) {
          const attachments = attach.get(target) ?? [];
          const ref = `attachment-${attachments.length + 1}`;
          attachments.push({ key, ref });
          attach.set(target, attachments);
          return ref;
        },
        read(target: string, key: string) {
          return attach.get(target)?.find((attachment) => attachment.key === key)?.ref;
        },
      };
      const destination = { document: "fixture-doc-1", target: "figure-1" };
      const capture = Effect.gen(function* () {
        const result = yield* call("computer_screenshot", { window_id: "42", save: true });
        const metadata = result.structuredContent;
        if (
          typeof metadata !== "object" ||
          metadata === null ||
          !("artifactId" in metadata) ||
          typeof metadata.artifactId !== "string"
        )
          return yield* Effect.die("Expected saved artifact");
        return metadata.artifactId;
      });
      const checkpoint = (action: string, artifactId: string, args: Record<string, unknown> = {}) =>
        call("computer_screenshot_artifact", { action, artifact_id: artifactId, ...args });
      const operationKey = (id: string) => `cox-screenshot-${id}`;
      const firstId = yield* Effect.gen(function* () {
        enableComputer();
        const first = yield* capture;
        const claims = yield* Effect.all(
          [checkpoint("begin", first, destination), checkpoint("begin", first, destination)],
          { concurrency: "unbounded" },
        );
        expect(
          claims
            .map((claim) => JSON.stringify(claim.structuredContent).includes('"mayInsert":true'))
            .sort(),
        ).toEqual([false, true]);
        doc.insert(destination.target, operationKey(first));
        return first;
      }).pipe(Effect.provide(layerComputerTest));
      yield* Effect.gen(function* () {
        const recovered = yield* checkpoint("begin", firstId, destination);
        expect(recovered.structuredContent).toMatchObject({
          mayInsert: false,
          artifact: { checkpoint: { state: "inserting" } },
        });
        const first = doc.read(destination.target, operationKey(firstId));
        expect(first).toBe("attachment-1");
        yield* checkpoint("inserted", firstId, { ...destination, attachment: first });
        const verified = yield* checkpoint("verified", firstId, {
          ...destination,
          attachment: first,
          verification: "document-read-1",
        });
        expect(verified.structuredContent).toMatchObject({
          artifact: {
            checkpoint: { state: "verified", attachment: first, verification: "document-read-1" },
          },
        });
        const preview = yield* checkpoint("get", firstId, { include_image: true });
        expect(preview.content.map((part) => part.type)).toEqual(["text", "image"]);
        expect(preview.structuredContent).not.toHaveProperty("screenshot.data");
        expect(attach.get(destination.target)).toHaveLength(1);

        enableComputer();
        const secondId = yield* capture;
        expect(secondId).not.toBe(firstId);
        const secondDestination = { ...destination, target: "figure-2" };
        expect(
          (yield* checkpoint("begin", secondId, secondDestination)).structuredContent,
        ).toMatchObject({ mayInsert: true });
        const second = doc.insert(secondDestination.target, operationKey(secondId));
        expect(doc.read(secondDestination.target, operationKey(secondId))).toBe(second);
        expect(
          (yield* checkpoint("verified", secondId, {
            ...secondDestination,
            attachment: second,
            verification: "document-read-2",
          })).structuredContent,
        ).toMatchObject({ artifact: { checkpoint: { state: "verified" } } });
        expect(
          (yield* call("computer_screenshot_artifact", { action: "list" })).structuredContent,
        ).toMatchObject({
          artifacts: expect.arrayContaining([
            expect.objectContaining({ artifactId: secondId }),
            expect.objectContaining({ artifactId: firstId }),
          ]),
        });
        expect(attach.get(secondDestination.target)).toHaveLength(1);

        const otherThread = {
          ...invocation,
          thread: { ...invocation.thread!, threadId: ThreadId.make("other") },
        };
        const otherEnvironment = { ...invocation, environmentId: EnvironmentId.make("other") };
        for (const scope of [otherThread, otherEnvironment]) {
          const get = yield* call(
            "computer_screenshot_artifact",
            { action: "get", artifact_id: firstId },
            scope,
          );
          expect(get.isError).toBe(true);
          expect(get.structuredContent).not.toHaveProperty("artifact");
          expect(
            (yield* call("computer_screenshot_artifact", { action: "list" }, scope))
              .structuredContent,
          ).toMatchObject({ artifacts: [] });
        }
        const outside = {
          ...invocation,
          client: { sessionId: "outside", label: "MCP", access: "full-access" as const },
        };
        expect(
          yield* call(
            "computer_screenshot_artifact",
            { action: "get", artifact_id: firstId },
            outside,
          ).pipe(Effect.flip),
        ).toMatchObject({ _tag: "InvalidParams" });
        expect((yield* checkpoint("begin", firstId, secondDestination)).isError).toBe(true);
        const traversal = yield* checkpoint("get", "../../private.txt");
        expect(traversal.isError).toBe(true);
      }).pipe(Effect.provide(layerComputerTest));
    }).pipe(Effect.provide(layerState)),
);

it.effect("marks computer failures as tool errors with their structured failure", () =>
  Effect.gen(function* () {
    for (const listener of listeners)
      listener({ type: "cox:computer-availability", enabled: true, ready: true, missing: [] });
    const pressed = yield* call("computer_press", {
      window_id: "gone",
      keys: ["cmd", "w"],
      delivery: "foreground",
    });
    expect(sent).toContainEqual(
      expect.objectContaining({
        action: { kind: "press", windowId: "gone", keys: ["cmd", "w"], delivery: "foreground" },
      }),
    );
    expect(pressed.isError).toBe(true);
    const pressedText = pressed.content.find((part) => part.type === "text");
    expect(JSON.parse(pressedText?.type === "text" ? pressedText.text : "{}")).toMatchObject({
      _tag: "DesktopComputerToolFailure",
      code: "not-found",
      recovery: "Call computer_windows for current window ids.",
    });
    const shot = yield* call("computer_screenshot", { window_id: "gone" });
    expect(shot.isError).toBe(true);
    const shotText = shot.content.find((part) => part.type === "text");
    expect(JSON.parse(shotText?.type === "text" ? shotText.text : "{}")).toEqual({
      _tag: "DesktopComputerToolFailure",
      code: "not-found",
      message: "window 'gone' was not found; it may be closed",
      recovery: "Call computer_windows for current window ids.",
    });
    expect(shot.structuredContent).toMatchObject({ error: { code: "not-found" } });
  }).pipe(Effect.provide(layerTest)),
);
