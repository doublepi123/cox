import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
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
import * as DesktopComputerLink from "../../../computer/DesktopComputerLink.ts";
import * as ServerConfig from "../../../config.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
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
            : request.action.kind === "screenshot"
              ? {
                  type: "cox:computer-reply",
                  id: request.id,
                  ok: true,
                  result: { frameId: "f1", width: 2, height: 1 },
                  image,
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

const layerTest = McpHttpServer.layerComputerToolkit.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(DesktopComputerLink.layerChannel(channel, 1_000)),
  Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "cox-computer-mcp-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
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
      expect(path.dirname(path.dirname(savedPath))).toBe(config.stateDir);
      expect(path.basename(savedPath)).toBe("screenshot.png");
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
