import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type OrchestrationV2ThreadShell,
  ProviderInstanceId,
  ThreadId,
  type DesktopComputerRequest,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { McpSchema, McpServer } from "effect/ai";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";
import * as DesktopComputerLink from "../../../computer/DesktopComputerLink.ts";
import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpSessionRegistry from "../../McpSessionRegistry.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import { applyScreenshotMaxWidth } from "./screenshotPolicy.ts";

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
const sentWaiters = new Set<() => void>();
const deliver = (message: unknown) => {
  for (const listener of listeners) listener(message);
};
const isRequest = (message: unknown): message is DesktopComputerRequest =>
  typeof message === "object" &&
  message !== null &&
  "type" in message &&
  message.type === "cox:computer-request";
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
const image = {
  mimeType: "image/png",
  data: png.toString("base64"),
  width: 2,
  height: 1,
  frameId: "f1",
};
const widePng =
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAYAAAB/qH1jAAAAHklEQVR4AWNkYJD7b8PAwGDDwMBgw8DAwMJQwYACADqoAk/WdTMXAAAAAElFTkSuQmCC";
const wideImage = {
  mimeType: "image/png",
  data: widePng,
  width: 4,
  height: 2,
  frameId: "f-wide",
};
const channel: DesktopComputerLink.DesktopComputerChannel = {
  send: (message) => {
    sent.push(message);
    for (const waiter of sentWaiters) waiter();
    const request = message as DesktopComputerRequest;
    if (request.type !== "cox:computer-request") return true;
    const windowId = "windowId" in request.action ? request.action.windowId : undefined;
    if (windowId === "offline") return false;
    if (windowId === "stopped") {
      queueMicrotask(() => {
        deliver({
          type: "cox:computer-reply",
          id: request.id,
          ok: false,
          error: { code: "stopped", message: "The user stopped computer control." },
        });
      });
      return true;
    }
    if (
      windowId === "silent" ||
      (request.action.kind === "browserLink" &&
        ((request.action.operation.operation === "verify" &&
          request.action.operation.text === "silent") ||
          (request.action.operation.operation === "click" &&
            request.action.operation.ref === "silent") ||
          (request.action.operation.operation === "upload_artifact" &&
            request.action.operation.ref === "silent")))
    )
      return true;
    queueMicrotask(() => {
      deliver(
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
                result:
                  windowId === "wide"
                    ? { frameId: "f-wide", width: 4, height: 2 }
                    : { frameId: "f1", width: 2, height: 1 },
                image:
                  request.action.kind === "zoom"
                    ? { ...(windowId === "wide" ? wideImage : image), frameId: null }
                    : windowId === "wide"
                      ? wideImage
                      : image,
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
                  ...(request.action.screenshot
                    ? { image: request.action.windowId === "wide" ? wideImage : image }
                    : {}),
                }
              : request.action.kind === "uiTree"
                ? {
                    type: "cox:computer-reply",
                    id: request.id,
                    ok: true,
                    result: [
                      {
                        ref: "e1",
                        role: "AXWindow",
                        title: "Form",
                        children: [{ ref: "e2", role: "AXButton", title: "Save" }],
                      },
                    ],
                  }
                : request.action.kind === "browserLink"
                  ? (() => {
                      const operation = request.action.operation;
                      if (operation.operation === "screenshot")
                        return {
                          type: "cox:computer-reply" as const,
                          id: request.id,
                          ok: true as const,
                          result: {
                            pngBase64: png.toString("base64"),
                            width: 2,
                            height: 1,
                          },
                        };
                      if (operation.operation === "upload_artifact")
                        return operation.ref === "fail"
                          ? {
                              type: "cox:computer-reply" as const,
                              id: request.id,
                              ok: false as const,
                              error: {
                                code: "declined" as const,
                                message: "The user declined the artifact upload.",
                              },
                            }
                          : {
                              type: "cox:computer-reply" as const,
                              id: request.id,
                              ok: true as const,
                              result: { inserted: true, attachment: "attachment-1" },
                            };
                      if (operation.operation === "verify_artifact") {
                        const verification = {
                          basis: "independent DOM read",
                          contentIsUntrusted: true,
                        };
                        if (operation.text === "Arbitrary")
                          return {
                            type: "cox:computer-reply" as const,
                            id: request.id,
                            ok: true as const,
                            result: { verified: true },
                          };
                        if (operation.text === "Mismatch")
                          return {
                            type: "cox:computer-reply" as const,
                            id: request.id,
                            ok: true as const,
                            result: {
                              ...verification,
                              text: "unrelated marker",
                              verified: true,
                              matches: 1,
                            },
                          };
                        return {
                          type: "cox:computer-reply" as const,
                          id: request.id,
                          ok: true as const,
                          result:
                            operation.text === "Ready"
                              ? {
                                  ...verification,
                                  verified: true,
                                  matches: 1,
                                  role: "status",
                                  text: "Ready",
                                }
                              : { ...verification, verified: false, matches: 0 },
                        };
                      }
                      return {
                        type: "cox:computer-reply" as const,
                        id: request.id,
                        ok: true as const,
                        result: "typed",
                      };
                    })()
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

const providerIds = ["omo", "omp", "codex", "dsh"] as const;
type ProviderId = (typeof providerIds)[number];
const providerThreadId = (provider: ProviderId) => ThreadId.make(`computer-${provider}-thread`);
const providerShell = (provider: ProviderId): OrchestrationV2ThreadShell => {
  const id = providerThreadId(provider);
  const instanceId = ProviderInstanceId.make(provider);
  return {
    ...McpToolAccessTestkit.liveThreadShell(id),
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "fixture" },
  };
};
const providerScope = (provider: ProviderId): McpInvocationContext.McpInvocationScope => ({
  ...invocation,
  requestNamespace: `computer-${provider}-session`,
  thread: {
    threadId: providerThreadId(provider),
    providerSessionId: `computer-${provider}-session`,
    providerInstanceId: ProviderInstanceId.make(provider),
  },
});
const layerWithThreads = (shells: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>) =>
  McpHttpServer.layerComputerToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(DesktopComputerLink.layerChannel(channel, 1_000)),
    Layer.provide(
      Layer.succeed(ThreadManagementService.ThreadManagementService, {
        getThreadShell: (id: ThreadId) => Effect.succeed(shells.get(id) ?? null),
      } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
    ),
  );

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

const waitForRequest = (from: number) =>
  Effect.callback<DesktopComputerRequest>((resume) => {
    const check = () => {
      const request = sent.slice(from).find(isRequest);
      if (request === undefined) return;
      sentWaiters.delete(check);
      resume(Effect.succeed(request));
    };
    sentWaiters.add(check);
    check();
    return Effect.sync(() => {
      sentWaiters.delete(check);
    });
  });

const enabled = (name: string) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const entry = server.tools.find(({ tool }) => tool.name === name);
    expect(entry).toBeDefined();
    const visible = Context.getOrUndefined(entry!.annotations, McpSchema.EnabledWhen);
    return visible === undefined || visible({ protocolVersion: "2025-06-18", capabilities: {} });
  });

it.effect("requires explicit window selection intent before forwarding foreground requests", () =>
  Effect.gen(function* () {
    enableComputer();
    const before = sent.length;
    const input = { window_id: "42", reason: "unfocused" };
    expect(yield* call("computer_foreground", input).pipe(Effect.flip)).toMatchObject({
      _tag: "InvalidParams",
    });
    expect(sent).toHaveLength(before);
    const selected = yield* call("computer_foreground", {
      window_id: "42",
      reason: "User requested this window",
      intent: "user_requested_window_selection",
    });
    expect(selected.isError).not.toBe(true);
    expect(sent.at(-1)).toMatchObject({
      action: { kind: "foreground", windowId: "42", reason: "User requested this window" },
    });
  }).pipe(Effect.provide(layerTest)),
);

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

it.effect("suppresses unchanged screenshot repeats and reuses zoom for requested crops", () =>
  Effect.gen(function* () {
    for (const listener of listeners)
      listener({
        type: "cox:computer-availability",
        enabled: true,
        ready: true,
        missing: [],
        formFill: true,
        zoom: true,
      });
    const first = yield* call("computer_screenshot", { window_id: "42" });
    expect(first.isError).not.toBe(true);
    expect(first.content.map((part) => part.type)).toEqual(["text", "image"]);
    const firstMetadata =
      typeof first.structuredContent === "object" && first.structuredContent !== null
        ? first.structuredContent
        : {};
    const sha256 = "sha256" in firstMetadata ? firstMetadata.sha256 : undefined;
    expect(sha256).toMatch(/^[a-f0-9]{64}$/u);
    const repeated = yield* call("computer_screenshot", {
      window_id: "42",
      if_sha256: sha256,
    });
    expect(repeated.isError).not.toBe(true);
    expect(repeated.content.map((part) => part.type)).toEqual(["text"]);
    expect(repeated.structuredContent).toMatchObject({
      frameId: "f1",
      width: 2,
      height: 1,
      sha256,
      unchanged: true,
    });
    expect(repeated.structuredContent).not.toHaveProperty("screenshot");
    const changed = yield* call("computer_screenshot", {
      window_id: "42",
      if_sha256: "0".repeat(64),
    });
    expect(changed.content.map((part) => part.type)).toEqual(["text", "image"]);
    const stateful = yield* call("computer_screenshot", {
      window_id: "stateful-window",
      suppress_unchanged: true,
    });
    expect(stateful.content.map((part) => part.type)).toEqual(["text", "image"]);
    const suppressed = yield* call("computer_screenshot", {
      window_id: "stateful-window",
      suppress_unchanged: true,
    });
    expect(suppressed.content.map((part) => part.type)).toEqual(["text"]);
    expect(suppressed.structuredContent).toMatchObject({ unchanged: true });
    const region = { x: 0, y: 0, width: 2, height: 1 };
    const crop = yield* call("computer_screenshot", { window_id: "42", region });
    expect(crop.isError).not.toBe(true);
    expect(crop.content.map((part) => part.type)).toEqual(["text", "image"]);
    expect(crop.structuredContent).toMatchObject({ frameId: null, width: 2, height: 1 });
    expect(sent.at(-1)).toMatchObject({
      action: { kind: "zoom", windowId: "42", region },
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("scales screenshots to max_width and keeps the original coordinate space", () =>
  Effect.gen(function* () {
    enableComputer();
    const shot = yield* call("computer_screenshot", { window_id: "wide", max_width: 2 });
    expect(shot.isError).not.toBe(true);
    expect(shot.content.map((part) => part.type)).toEqual(["text", "image"]);
    expect(shot.structuredContent).toMatchObject({
      frameId: null,
      width: 4,
      height: 2,
      screenshot: { mimeType: "image/png", width: 2, height: 1 },
    });
    const metadata =
      typeof shot.structuredContent === "object" && shot.structuredContent !== null
        ? shot.structuredContent
        : {};
    const sha256 = "sha256" in metadata ? metadata.sha256 : undefined;
    expect(sha256).toMatch(/^[a-f0-9]{64}$/u);
    const repeated = yield* call("computer_screenshot", {
      window_id: "wide",
      max_width: 2,
      if_sha256: sha256,
    });
    expect(repeated.content.map((part) => part.type)).toEqual(["text"]);
    expect(repeated.structuredContent).toMatchObject({
      frameId: null,
      width: 4,
      height: 2,
      sha256,
      unchanged: true,
    });
    expect(repeated.structuredContent).not.toHaveProperty("screenshot");
    const rescaled = yield* call("computer_screenshot", {
      window_id: "wide",
      max_width: 3,
      if_sha256: sha256,
    });
    expect(rescaled.content.map((part) => part.type)).toEqual(["text", "image"]);
    expect(rescaled.structuredContent).toMatchObject({
      frameId: null,
      width: 4,
      height: 2,
      screenshot: { mimeType: "image/png", width: 3, height: 2 },
    });
    const unscaled = yield* call("computer_screenshot", { window_id: "wide", max_width: 8 });
    expect(unscaled.content.map((part) => part.type)).toEqual(["text", "image"]);
    expect(unscaled.structuredContent).toMatchObject({
      frameId: "f-wide",
      width: 4,
      height: 2,
      screenshot: { mimeType: "image/png", width: 4, height: 2 },
    });
    const before = sent.length;
    expect((yield* call("computer_screenshot", { window_id: "wide", max_width: 0 })).isError).toBe(
      true,
    );
    expect(sent).toHaveLength(before);
    const form = yield* call("computer_fill_form", {
      window_id: "wide",
      fields,
      screenshot: true,
      max_width: 2,
    });
    expect(form.isError).not.toBe(true);
    expect(form.structuredContent).toMatchObject({
      result: { status: "completed", completed: 1, remaining: 0 },
      frameId: null,
      width: 4,
      height: 2,
      screenshot: { mimeType: "image/png", width: 2, height: 1 },
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("numbers requested UI targets and keeps UI query limits narrow", () =>
  Effect.gen(function* () {
    enableComputer();
    const numbered = yield* call("computer_ui_tree", {
      window_id: "42",
      role: "AXButton",
      limit: 5,
      number_refs: true,
    });
    expect(numbered.isError).not.toBe(true);
    expect(numbered.structuredContent).toMatchObject({
      result: [
        {
          ref: "e1",
          number: 1,
          children: [{ ref: "e2", number: 2 }],
        },
      ],
    });
    expect(sent.at(-1)).toMatchObject({
      action: { kind: "uiTree", windowId: "42", role: "AXButton", limit: 5 },
    });
    const before = sent.length;
    for (const limit of [0, 201, 1.5]) {
      const exit = yield* Effect.exit(call("computer_ui_tree", { window_id: "42", limit }));
      const reason = Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined;
      expect(
        reason !== undefined && Cause.isFailReason(reason) ? reason.error : undefined,
      ).toMatchObject({ _tag: "InvalidParams" });
    }
    expect(sent).toHaveLength(before);
  }).pipe(Effect.provide(layerTest)),
);

it("bounds screenshot PNG decoding against oversized or inconsistent captures", () => {
  const base = {
    mimeType: "image/png" as const,
    data: widePng,
    width: 4,
    height: 2,
    frameId: "f-png",
  };
  const withHeader = (width: number, height: number) => {
    const bytes = Buffer.from(widePng, "base64");
    bytes.writeUInt32BE(width, 16);
    bytes.writeUInt32BE(height, 20);
    return { ...base, data: bytes.toString("base64"), width, height };
  };
  expect(applyScreenshotMaxWidth(withHeader(1_000_000, 1_000_000), 2)).toBeUndefined();
  expect(applyScreenshotMaxWidth(withHeader(16_384, 16_384), 2)).toBeUndefined();
  expect(applyScreenshotMaxWidth(withHeader(2, 1), 1)).toBeUndefined();
  const oversized = "A".repeat(Math.ceil((20 * 1024 * 1024) / 3) * 4 + 4);
  expect(applyScreenshotMaxWidth({ ...base, data: oversized }, 2)).toBeUndefined();
  expect(applyScreenshotMaxWidth(base, 2)).toMatchObject({ width: 2, height: 1 });
});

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
            Layer.succeed(McpSessionRegistry.McpSessionRegistry, {
              resolve: (token: string) =>
                Effect.succeed(
                  token === "computer-provider" && invocation.thread
                    ? { ...invocation, thread: invocation.thread, client: undefined }
                    : undefined,
                ),
            } as unknown as McpSessionRegistry.McpSessionRegistry["Service"]),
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
        for (const [name, hint] of [
          ["computer_element", "row-selected result confirms only that row"],
          ["computer_press", "prefer visible folder rows"],
        ] as const) {
          expect(
            yield* request("tools/call", { name: "cox_tool_search", arguments: { query: name } }),
          ).toMatchObject({
            result: {
              structuredContent: {
                tools: expect.arrayContaining([
                  expect.objectContaining({ name, description: expect.stringContaining(hint) }),
                ]),
              },
            },
          });
        }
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

it.effect("accepts ten form fields and avoids capturing a preview that is not wanted", () =>
  Effect.gen(function* () {
    enableComputer();
    const tenFields = Array.from({ length: 10 }, (_, index) => ({
      ...fields[0]!,
      title: `Field ${index + 1}`,
    }));
    const filled = yield* call("computer_fill_form", { window_id: "42", fields: tenFields });
    expect(filled.isError).not.toBe(true);
    expect(filled.structuredContent).toMatchObject({
      result: { completed: 10, remaining: 0, status: "completed" },
    });
    expect(sent.at(-1)).toMatchObject({
      action: { kind: "fillForm", windowId: "42", fields: tenFields },
    });

    const preview = yield* call("computer_fill_form", { window_id: "preview", fields });
    expect(preview.content.map((part) => part.type)).toEqual(["text"]);
    expect((sent.at(-1) as DesktopComputerRequest).action).not.toHaveProperty("screenshot");
    const wanted = yield* call("computer_fill_form", {
      window_id: "preview",
      fields,
      screenshot: true,
    });
    expect(wanted.content.map((part) => part.type)).toEqual(["text", "image"]);
    const wantedMetadata =
      typeof wanted.structuredContent === "object" && wanted.structuredContent !== null
        ? wanted.structuredContent
        : {};
    const sha256 = "sha256" in wantedMetadata ? wantedMetadata.sha256 : undefined;
    expect(sha256).toMatch(/^[a-f0-9]{64}$/u);
    const suppressed = yield* call("computer_fill_form", {
      window_id: "preview",
      fields,
      screenshot: true,
      if_sha256: sha256,
    });
    expect(suppressed.content.map((part) => part.type)).toEqual(["text"]);
    expect(suppressed.structuredContent).toMatchObject({ unchanged: true, frameId: "f1" });
    expect(suppressed.structuredContent).not.toHaveProperty("screenshot");

    const skipped = yield* call("computer_fill_form", {
      window_id: "no-preview",
      fields,
      screenshot: true,
      include_image: false,
    });
    expect(skipped.content.map((part) => part.type)).toEqual(["text"]);
    expect(skipped.structuredContent).not.toHaveProperty("screenshot");
    expect((sent.at(-1) as DesktopComputerRequest).action).not.toHaveProperty("screenshot");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("does not send invalid or external form calls to desktop", () =>
  Effect.gen(function* () {
    enableComputer();
    const count = sent.length;
    const invalid = [
      [],
      Array.from({ length: 11 }, () => fields[0]!),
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

it.effect("saves linked Chrome screenshots privately without exposing bytes to the model", () =>
  Effect.gen(function* () {
    enableComputer();
    for (const listener of listeners)
      listener({
        type: "cox:computer-availability",
        enabled: true,
        ready: true,
        missing: [],
        browserLink: true,
      });
    const before = sent.length;
    const output = yield* call("computer_linked_browser", {
      action: { operation: "screenshot" },
    });
    expect(output.isError).not.toBe(true);
    const metadata = output.structuredContent;
    if (
      typeof metadata !== "object" ||
      metadata === null ||
      !("artifactId" in metadata) ||
      typeof metadata.artifactId !== "string"
    )
      return yield* Effect.die("Expected saved browser screenshot metadata");
    expect(JSON.stringify(output.structuredContent)).not.toContain(png.toString("base64"));
    expect(sent.slice(before)).toContainEqual(
      expect.objectContaining({
        action: { kind: "browserLink", operation: { operation: "screenshot" } },
      }),
    );
    const preview = yield* call("computer_screenshot_artifact", {
      action: "get",
      artifact_id: metadata.artifactId,
      include_image: true,
    });
    expect(preview.isError).not.toBe(true);
    expect(preview.content.map((part) => part.type)).toContain("image");
    const otherThread = {
      ...invocation,
      thread: { ...invocation.thread!, threadId: ThreadId.make("other-browser-thread") },
    };
    const denied = yield* call(
      "computer_screenshot_artifact",
      { action: "get", artifact_id: metadata.artifactId },
      otherThread,
    );
    expect(denied.isError).toBe(true);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("records artifact uploads once and verifies them with an independent DOM read", () =>
  Effect.gen(function* () {
    enableComputer();
    for (const listener of listeners)
      listener({
        type: "cox:computer-availability",
        enabled: true,
        ready: true,
        missing: [],
        browserLink: true,
      });
    const capture = yield* call("computer_screenshot", { window_id: "42", save: true });
    const metadata = capture.structuredContent;
    if (
      typeof metadata !== "object" ||
      metadata === null ||
      !("artifactId" in metadata) ||
      typeof metadata.artifactId !== "string"
    )
      return yield* Effect.die("Expected saved artifact");
    const artifactId = metadata.artifactId;
    const destination = { document: "guide-doc", target: "figure-1" };
    const operation = {
      operation: "upload_artifact",
      ref: "f1",
      artifactId,
      ...destination,
    } as const;
    const before = sent.length;
    const uploaded = yield* call("computer_linked_browser", { action: operation });
    expect(uploaded.isError).not.toBe(true);
    expect(uploaded.structuredContent).toMatchObject({
      result: { inserted: true, attachment: "attachment-1" },
    });
    const requests = sent.slice(before).filter(isRequest);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      action: {
        kind: "browserLink",
        operation,
        pngBase64: png.toString("base64"),
      },
    });
    const action = requests[0]?.action;
    if (action?.kind === "browserLink") expect(action.operation).not.toHaveProperty("pngBase64");
    expect(
      (yield* call("computer_screenshot_artifact", {
        action: "get",
        artifact_id: artifactId,
      })).structuredContent,
    ).toMatchObject({
      artifact: {
        checkpoint: {
          state: "inserted",
          attachment: "attachment-1",
          ...destination,
        },
      },
    });

    const afterUpload = sent.length;
    const duplicate = yield* call("computer_linked_browser", { action: operation });
    expect(duplicate.isError).not.toBe(true);
    expect(duplicate.structuredContent).toMatchObject({
      result: { inserted: true, attachment: "attachment-1", alreadyRecorded: true },
    });
    expect(sent).toHaveLength(afterUpload);
    const conflict = yield* call("computer_linked_browser", {
      action: { ...operation, target: "figure-2" },
    });
    expect(conflict.isError).toBe(true);
    expect(sent).toHaveLength(afterUpload);

    const wrong = yield* call("computer_linked_browser", {
      action: {
        operation: "verify_artifact",
        artifactId,
        ...destination,
        text: "Wrong",
      },
    });
    expect(wrong.isError).not.toBe(true);
    expect(wrong.structuredContent).toMatchObject({ result: { verified: false } });
    expect(
      (yield* call("computer_screenshot_artifact", {
        action: "get",
        artifact_id: artifactId,
      })).structuredContent,
    ).toMatchObject({ artifact: { checkpoint: { state: "inserted" } } });

    for (const text of ["Arbitrary", "Mismatch"]) {
      const unconfirmed = yield* call("computer_linked_browser", {
        action: {
          operation: "verify_artifact",
          artifactId,
          ...destination,
          text,
          ref: "f1",
        },
      });
      expect(unconfirmed.isError).toBe(true);
    }
    expect(
      (yield* call("computer_screenshot_artifact", {
        action: "get",
        artifact_id: artifactId,
      })).structuredContent,
    ).toMatchObject({ artifact: { checkpoint: { state: "inserted" } } });

    const verified = yield* call("computer_linked_browser", {
      action: {
        operation: "verify_artifact",
        artifactId,
        ...destination,
        text: "Ready",
        ref: "f1",
      },
    });
    expect(verified.isError).not.toBe(true);
    expect(verified.structuredContent).toMatchObject({
      result: { verified: true, role: "status" },
    });
    const recorded = yield* call("computer_screenshot_artifact", {
      action: "get",
      artifact_id: artifactId,
    });
    expect(recorded.structuredContent).toMatchObject({
      artifact: {
        checkpoint: {
          state: "verified",
          attachment: "attachment-1",
          verification: expect.stringContaining("role:status"),
        },
      },
    });

    const deniedBefore = sent.length;
    const denied = yield* call(
      "computer_linked_browser",
      {
        action: {
          operation: "verify_artifact",
          artifactId,
          ...destination,
          text: "Ready",
        },
      },
      {
        ...invocation,
        thread: { ...invocation.thread!, threadId: ThreadId.make("other-browser-verify") },
      },
    );
    expect(denied.isError).toBe(true);
    expect(sent).toHaveLength(deniedBefore);

    const secondCapture = yield* call("computer_screenshot", {
      window_id: "42",
      save: true,
    });
    const secondMetadata = secondCapture.structuredContent;
    if (
      typeof secondMetadata !== "object" ||
      secondMetadata === null ||
      !("artifactId" in secondMetadata) ||
      typeof secondMetadata.artifactId !== "string"
    )
      return yield* Effect.die("Expected second saved artifact");
    const uncertainBefore = sent.length;
    const failed = yield* call("computer_linked_browser", {
      action: {
        operation: "upload_artifact",
        ref: "fail",
        artifactId: secondMetadata.artifactId,
        document: "guide-doc",
        target: "figure-3",
      },
    });
    expect(failed.isError).toBe(true);
    const retry = yield* call("computer_linked_browser", {
      action: {
        operation: "upload_artifact",
        ref: "fail",
        artifactId: secondMetadata.artifactId,
        document: "guide-doc",
        target: "figure-3",
      },
    });
    expect(retry.isError).toBe(true);
    expect(sent.slice(uncertainBefore).filter(isRequest)).toHaveLength(1);
    expect(
      (yield* call("computer_screenshot_artifact", {
        action: "get",
        artifact_id: secondMetadata.artifactId,
      })).structuredContent,
    ).toMatchObject({ artifact: { checkpoint: { state: "inserting" } } });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("classifies linked Chrome timeouts for artifact uploads as uncertain writes", () =>
  Effect.gen(function* () {
    enableComputer();
    for (const listener of listeners)
      listener({
        type: "cox:computer-availability",
        enabled: true,
        ready: true,
        missing: [],
        browserLink: true,
      });
    const capture = yield* call("computer_screenshot", { window_id: "42", save: true });
    const metadata = capture.structuredContent;
    if (
      typeof metadata !== "object" ||
      metadata === null ||
      !("artifactId" in metadata) ||
      typeof metadata.artifactId !== "string"
    )
      return yield* Effect.die("Expected saved artifact");
    for (const listener of listeners)
      listener({
        type: "cox:computer-availability",
        enabled: true,
        ready: true,
        missing: [],
        browserLink: true,
      });
    const silentBefore = sent.length;
    const waiting = yield* Effect.forkChild(waitForRequest(silentBefore));
    yield* Effect.yieldNow;
    const pending = yield* Effect.forkChild(
      call("computer_linked_browser", {
        action: {
          operation: "upload_artifact",
          ref: "silent",
          artifactId: metadata.artifactId,
          document: "guide-doc",
          target: "figure-4",
        },
      }),
    );
    const request = yield* Fiber.join(waiting);
    yield* Effect.yieldNow;
    yield* Effect.yieldNow;
    yield* TestClock.adjust("1001 millis");
    const result = yield* Fiber.join(pending);
    expect(result.isError).toBe(true);
    const part = result.content.find((entry) => entry.type === "text");
    const failure = JSON.parse(part?.type === "text" ? part.text : "{}");
    expect(failure).toMatchObject({ _tag: "DesktopComputerToolFailure", code: "timeout" });
    expect(failure.message).toContain("page may have changed");
    expect(failure.recovery).toContain("do not reinsert");
    expect(sent.slice(silentBefore)).toContainEqual({
      type: "cox:computer-cancel",
      id: request.id,
      threadId,
    });
    expect(
      (yield* call("computer_screenshot_artifact", {
        action: "get",
        artifact_id: metadata.artifactId,
      })).structuredContent,
    ).toMatchObject({ artifact: { checkpoint: { state: "inserting" } } });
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

it.effect("times out silent computer writes with cancel IPC and ignores a stale late reply", () =>
  Effect.gen(function* () {
    enableComputer();
    const before = sent.length;
    const pending = yield* Effect.forkChild(
      call("computer_type", { window_id: "silent", text: "slow write" }),
    );
    yield* Effect.yieldNow;
    yield* Effect.yieldNow;
    const request = sent.slice(before).find(isRequest);
    expect(request).toBeDefined();
    yield* TestClock.adjust("1001 millis");
    const result = yield* Fiber.join(pending);
    expect(result.isError).toBe(true);
    const part = result.content.find((entry) => entry.type === "text");
    const failure = JSON.parse(part?.type === "text" ? part.text : "{}");
    expect(failure).toMatchObject({ _tag: "DesktopComputerToolFailure", code: "timeout" });
    expect(failure.message).toContain("may have taken effect");
    expect(failure.recovery).toContain("do not repeat");
    const cancels = sent
      .slice(before)
      .filter(
        (message) =>
          typeof message === "object" &&
          message !== null &&
          "type" in message &&
          message.type === "cox:computer-cancel" &&
          "id" in message &&
          message.id === request!.id,
      );
    expect(cancels).toEqual([{ type: "cox:computer-cancel", id: request!.id, threadId }]);
    deliver({ type: "cox:computer-reply", id: request!.id, ok: true, result: "late" });
    const after = yield* call("computer_type", { window_id: "42", text: "after timeout" });
    expect(after.isError).not.toBe(true);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("sends cancel IPC when an in-flight request is interrupted", () =>
  Effect.gen(function* () {
    enableComputer();
    const before = sent.length;
    const pending = yield* Effect.forkChild(
      call("computer_type", { window_id: "silent", text: "interrupted write" }),
    );
    yield* Effect.yieldNow;
    yield* Effect.yieldNow;
    const request = sent.slice(before).find(isRequest);
    expect(request).toBeDefined();
    yield* Fiber.interrupt(pending);
    expect(
      sent
        .slice(before)
        .filter(
          (message) =>
            typeof message === "object" &&
            message !== null &&
            "type" in message &&
            message.type === "cox:computer-cancel",
        ),
    ).toEqual([{ type: "cox:computer-cancel", id: request!.id, threadId }]);
    deliver({ type: "cox:computer-reply", id: request!.id, ok: true, result: "late" });
    const next = yield* call("computer_type", { window_id: "42", text: "after interrupt" });
    expect(next.isError).not.toBe(true);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("times out linked Chrome writes distinctly and cancels them", () =>
  Effect.gen(function* () {
    for (const listener of listeners)
      listener({
        type: "cox:computer-availability",
        enabled: true,
        ready: true,
        missing: [],
        browserLink: true,
      });
    expect(yield* enabled("computer_linked_browser")).toBe(true);
    const before = sent.length;
    const pending = yield* Effect.forkChild(
      call("computer_linked_browser", { action: { operation: "click", ref: "silent" } }),
    );
    yield* Effect.yieldNow;
    yield* Effect.yieldNow;
    const request = sent.slice(before).find(isRequest);
    expect(request).toBeDefined();
    yield* TestClock.adjust("1001 millis");
    const result = yield* Fiber.join(pending);
    expect(result.isError).toBe(true);
    const part = result.content.find((entry) => entry.type === "text");
    const failure = JSON.parse(part?.type === "text" ? part.text : "{}");
    expect(failure).toMatchObject({ _tag: "DesktopComputerToolFailure", code: "timeout" });
    expect(failure.message).toContain("page may have changed");
    expect(failure.recovery).toContain("do not repeat");
    expect(sent.slice(before)).toContainEqual({
      type: "cox:computer-cancel",
      id: request!.id,
      threadId,
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("requires enabled computer control for linked Chrome visibility and invocation", () =>
  Effect.gen(function* () {
    const input = { action: { operation: "verify", text: "Ready" } };
    for (const listener of listeners)
      listener({
        type: "cox:computer-availability",
        enabled: false,
        ready: false,
        missing: [],
        browserLink: true,
      });
    expect(yield* enabled("computer_linked_browser")).toBe(false);
    const before = sent.length;
    expect(yield* call("computer_linked_browser", input).pipe(Effect.flip)).toMatchObject({
      _tag: "InvalidParams",
    });
    expect(sent).toHaveLength(before);
    for (const listener of listeners)
      listener({
        type: "cox:computer-availability",
        enabled: true,
        ready: true,
        missing: [],
        browserLink: false,
      });
    expect(yield* enabled("computer_linked_browser")).toBe(false);
    expect(yield* call("computer_linked_browser", input).pipe(Effect.flip)).toMatchObject({
      _tag: "InvalidParams",
    });
    expect(sent).toHaveLength(before);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("routes private screenshot images and artifacts for every provider instance", () =>
  Effect.gen(function* () {
    const shells = new Map<ThreadId, OrchestrationV2ThreadShell>(
      providerIds.map((provider) => [providerThreadId(provider), providerShell(provider)] as const),
    );
    yield* Effect.gen(function* () {
      enableComputer();
      const savedArtifacts: Array<{
        readonly provider: ProviderId;
        readonly artifactId: string;
        readonly screenshotPath: string;
      }> = [];
      for (const [index, provider] of providerIds.entries()) {
        const scope = providerScope(provider);
        const thread = scope.thread;
        if (thread === undefined) return yield* Effect.die("Expected provider thread scope");
        const before = sent.length;
        const shot = yield* call("computer_screenshot", { window_id: "42" }, scope);
        expect(shot.isError).not.toBe(true);
        expect(shot.content.map((part) => part.type)).toEqual(["text", "image"]);
        const imagePart = shot.content.find((part) => part.type === "image");
        if (imagePart?.type !== "image") return yield* Effect.die("Expected screenshot image");
        expect(imagePart.mimeType).toBe("image/png");
        expect(Buffer.from(imagePart.data)).toEqual(png);
        expect(shot.structuredContent).toMatchObject({
          frameId: "f1",
          width: 2,
          height: 1,
          screenshot: { mimeType: "image/png", width: 2, height: 1 },
        });
        const requests = sent.slice(before).filter(isRequest);
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({
          threadId: thread.threadId,
          threadTitle: thread.threadId,
          environmentId: invocation.environmentId,
          agent: provider,
          action: { kind: "screenshot", windowId: "42" },
        });

        const captures: Array<{ readonly artifactId: string; readonly screenshotPath: string }> =
          [];
        for (let capture = 0; capture < 2; capture += 1) {
          const saveBefore = sent.length;
          const saved = yield* call(
            "computer_screenshot",
            { window_id: "42", save: true, include_image: false },
            scope,
          );
          expect(saved.isError).not.toBe(true);
          expect(saved.content.map((part) => part.type)).toEqual(["text"]);
          const metadata = saved.structuredContent;
          if (
            typeof metadata !== "object" ||
            metadata === null ||
            !("artifactId" in metadata) ||
            typeof metadata.artifactId !== "string" ||
            !("screenshotPath" in metadata) ||
            typeof metadata.screenshotPath !== "string"
          )
            return yield* Effect.die("Expected saved screenshot artifact");
          expect(sent.slice(saveBefore).filter(isRequest)).toHaveLength(1);
          captures.push({
            artifactId: metadata.artifactId,
            screenshotPath: metadata.screenshotPath,
          });
        }
        expect(captures[0]!.artifactId).not.toBe(captures[1]!.artifactId);
        expect(captures[0]!.screenshotPath).not.toBe(captures[1]!.screenshotPath);
        savedArtifacts.push(...captures.map((capture) => ({ provider, ...capture })));

        const listed = yield* call("computer_screenshot_artifact", { action: "list" }, scope);
        expect(listed.isError).not.toBe(true);
        const listing = listed.structuredContent;
        if (
          typeof listing !== "object" ||
          listing === null ||
          !("artifacts" in listing) ||
          !Array.isArray(listing.artifacts)
        )
          return yield* Effect.die("Expected listed artifacts");
        const listedArtifacts: ReadonlyArray<unknown> = listing.artifacts;
        const listedIds: Array<string> = [];
        for (const entry of listedArtifacts) {
          if (
            typeof entry === "object" &&
            entry !== null &&
            "artifactId" in entry &&
            typeof entry.artifactId === "string"
          )
            listedIds.push(entry.artifactId);
        }
        expect(new Set(listedIds).size).toBe(listedIds.length);
        expect(listedIds).toEqual(
          expect.arrayContaining(captures.map((capture) => capture.artifactId)),
        );

        const preview = yield* call(
          "computer_screenshot_artifact",
          { action: "get", artifact_id: captures[0]!.artifactId, include_image: true },
          scope,
        );
        expect(preview.isError).not.toBe(true);
        expect(preview.content.map((part) => part.type)).toEqual(["text", "image"]);
        const previewImage = preview.content.find((part) => part.type === "image");
        if (previewImage?.type !== "image")
          return yield* Effect.die("Expected artifact image preview");
        expect(previewImage.mimeType).toBe("image/png");
        expect(Buffer.from(previewImage.data)).toEqual(png);

        const otherProvider = providerIds[(index + 1) % providerIds.length]!;
        const otherScope = providerScope(otherProvider);
        const otherGet = yield* call(
          "computer_screenshot_artifact",
          { action: "get", artifact_id: captures[0]!.artifactId },
          otherScope,
        );
        expect(otherGet.isError).toBe(true);
        expect(otherGet.structuredContent).not.toHaveProperty("artifact");
        const otherList = yield* call(
          "computer_screenshot_artifact",
          { action: "list" },
          otherScope,
        );
        expect(otherList.isError).not.toBe(true);
        const otherListing = otherList.structuredContent;
        if (
          typeof otherListing === "object" &&
          otherListing !== null &&
          "artifacts" in otherListing &&
          Array.isArray(otherListing.artifacts)
        ) {
          const otherArtifacts: ReadonlyArray<unknown> = otherListing.artifacts;
          expect(
            otherArtifacts.some(
              (entry) =>
                typeof entry === "object" &&
                entry !== null &&
                "artifactId" in entry &&
                entry.artifactId === captures[0]!.artifactId,
            ),
          ).toBe(false);
        }

        const otherEnvironment = {
          ...scope,
          environmentId: EnvironmentId.make(`computer-${provider}-other-environment`),
        };
        const environmentGet = yield* call(
          "computer_screenshot_artifact",
          { action: "get", artifact_id: captures[0]!.artifactId },
          otherEnvironment,
        );
        expect(environmentGet.isError).toBe(true);
        expect(environmentGet.structuredContent).not.toHaveProperty("artifact");

        const external = {
          ...scope,
          client: { sessionId: "external", label: "MCP", access: "full-access" as const },
        };
        expect(
          yield* call(
            "computer_screenshot_artifact",
            { action: "get", artifact_id: captures[0]!.artifactId },
            external,
          ).pipe(Effect.flip),
        ).toMatchObject({ _tag: "InvalidParams" });
        const outsideBefore = sent.length;
        const deniedSave = yield* call(
          "computer_screenshot",
          { window_id: "42", save: true },
          external,
        );
        expect(deniedSave.isError).toBe(true);
        expect(JSON.stringify(deniedSave.content)).toContain("internal Cox threads");
        expect(sent).toHaveLength(outsideBefore);

        const readOnly = {
          ...scope,
          client: { sessionId: "read-only", label: "MCP", access: "read-only" as const },
        };
        const deniedWrite = yield* call(
          "computer_type",
          { window_id: "42", text: "denied" },
          readOnly,
        );
        expect(deniedWrite.isError).toBe(true);
        expect(JSON.stringify(deniedWrite.content)).toContain("capability_denied");
        expect(sent).toHaveLength(outsideBefore);
      }
      expect(savedArtifacts).toHaveLength(providerIds.length * 2);
      expect(new Set(savedArtifacts.map((entry) => entry.provider))).toEqual(new Set(providerIds));
      expect(new Set(savedArtifacts.map((entry) => entry.artifactId)).size).toBe(
        savedArtifacts.length,
      );
      expect(new Set(savedArtifacts.map((entry) => entry.screenshotPath)).size).toBe(
        savedArtifacts.length,
      );
    }).pipe(Effect.provide(layerWithThreads(shells).pipe(Layer.provideMerge(layerState))));
  }),
);

it.effect(
  "keeps stopped thread writes and stopped or disconnected desktops on no alternate route",
  () =>
    Effect.gen(function* () {
      const shells = new Map<ThreadId, OrchestrationV2ThreadShell>();
      for (const provider of providerIds)
        shells.set(providerThreadId(provider), {
          ...providerShell(provider),
          activeRunId: null,
        });
      yield* Effect.gen(function* () {
        for (const listener of listeners)
          listener({
            type: "cox:computer-availability",
            enabled: true,
            ready: true,
            missing: [],
            formFill: true,
            browserLink: true,
          });
        for (const provider of providerIds) {
          const scope = providerScope(provider);
          const before = sent.length;
          const typed = yield* call("computer_type", { window_id: "42", text: "no" }, scope);
          expect(typed.isError).toBe(true);
          expect(JSON.stringify(typed.content)).toContain("parent_not_active");
          const filled = yield* call("computer_fill_form", { window_id: "42", fields }, scope);
          expect(filled.isError).toBe(true);
          expect(JSON.stringify(filled.content)).toContain("active thread run");
          const linked = yield* call(
            "computer_linked_browser",
            { action: { operation: "verify", text: "Ready" } },
            scope,
          );
          expect(linked.isError).toBe(true);
          expect(JSON.stringify(linked.content)).toContain("parent_not_active");
          const checkpoint = yield* call(
            "computer_screenshot_artifact",
            {
              action: "begin",
              artifact_id: "a2079118-2827-4a08-9444-f77894220e22",
              document: "guide",
              target: "figure-1",
            },
            scope,
          );
          expect(checkpoint.isError).toBe(true);
          expect(JSON.stringify(checkpoint.content)).toContain("active thread run");
          expect(sent).toHaveLength(before);
        }

        for (const [index, provider] of providerIds.entries()) {
          const otherProvider = providerIds[(index + 1) % providerIds.length]!;
          const mismatched = {
            ...providerShell(otherProvider),
            id: providerThreadId(provider),
          };
          shells.set(providerThreadId(provider), mismatched);
          const scope = providerScope(provider);
          const before = sent.length;
          const denied = yield* call("computer_type", { window_id: "42", text: "no" }, scope);
          expect(denied.isError).toBe(true);
          expect(JSON.stringify(denied.content)).toContain("parent_not_active");
          expect(sent).toHaveLength(before);
        }

        for (const provider of providerIds)
          shells.set(providerThreadId(provider), providerShell(provider));

        for (const provider of providerIds) {
          const scope = providerScope(provider);
          const offlineBefore = sent.length;
          const offline = yield* call(
            "computer_type",
            { window_id: "offline", text: "no route" },
            scope,
          );
          expect(offline.isError).toBe(true);
          expect(JSON.stringify(offline.content)).toContain("unavailable");
          const offlineRequests = sent.slice(offlineBefore).filter(isRequest);
          expect(offlineRequests).toHaveLength(1);
          expect(offlineRequests[0]).toMatchObject({
            threadId: providerThreadId(provider),
            agent: provider,
            action: { kind: "type", windowId: "offline" },
          });
          expect(
            sent
              .slice(offlineBefore)
              .filter(
                (message) =>
                  typeof message === "object" &&
                  message !== null &&
                  "type" in message &&
                  message.type === "cox:computer-cancel" &&
                  "id" in message &&
                  message.id === offlineRequests[0]!.id,
              ),
          ).toEqual([]);

          const stoppedBefore = sent.length;
          const stopped = yield* call(
            "computer_type",
            { window_id: "stopped", text: "no retry" },
            scope,
          );
          expect(stopped.isError).toBe(true);
          expect(JSON.stringify(stopped.content)).toContain("stopped");
          expect(sent.slice(stoppedBefore).filter(isRequest)).toHaveLength(1);

          const directBefore = sent.length;
          const direct = yield* call("computer_type", { window_id: "42", text: "direct" }, scope);
          expect(direct.isError).not.toBe(true);
          const directRequests = sent.slice(directBefore).filter(isRequest);
          expect(directRequests).toHaveLength(1);
          expect(directRequests[0]).toMatchObject({
            threadId: providerThreadId(provider),
            agent: provider,
          });
        }
      }).pipe(Effect.provide(layerWithThreads(shells).pipe(Layer.provideMerge(layerState))));
    }),
);

it.effect(
  "classifies unsent requests without cancel IPC and leaves successful dispatches uncancelled",
  () =>
    Effect.gen(function* () {
      enableComputer();
      const before = sent.length;
      const offline = yield* call("computer_type", { window_id: "offline", text: "not sent" });
      expect(offline.isError).toBe(true);
      const part = offline.content.find((entry) => entry.type === "text");
      const failure = JSON.parse(part?.type === "text" ? part.text : "{}");
      expect(failure).toMatchObject({ _tag: "DesktopComputerToolFailure", code: "unavailable" });
      expect(failure.message).toContain("not sent");
      expect(
        sent
          .slice(before)
          .filter(
            (message) =>
              typeof message === "object" &&
              message !== null &&
              "type" in message &&
              message.type === "cox:computer-cancel",
          ),
      ).toEqual([]);
      const delivered = yield* call("computer_type", { window_id: "42", text: "sent" });
      expect(delivered.isError).not.toBe(true);
      const request = sent.slice(before).filter(isRequest).at(-1);
      expect(request).toBeDefined();
      expect(sent.slice(before)).not.toContainEqual({
        type: "cox:computer-cancel",
        id: request!.id,
        threadId,
      });
    }).pipe(Effect.provide(layerTest)),
);
